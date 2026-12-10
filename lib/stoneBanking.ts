import { createPrivateKey, randomUUID, sign } from "node:crypto";
import type { ApiScope } from "./apiScope";

const PAGE_SIZE = 25;
export const STONE_CURSOR_MAX_LENGTH = 2048;
const REALM = "stone_bank";

export type StoneEnvironment = "sandbox" | "production";

type StoneConfig = {
  environment: StoneEnvironment;
  clientId: string;
  privateKey: string;
  accountId: string;
};

type StoneEntry = {
  id: string;
  occurredAt: string;
  description: string | null;
  type: string;
  amountCents: number;
  balanceAfterCents: number;
};

export type StonePilotData = {
  environment: StoneEnvironment;
  balance: { availableCents: number; blockedCents: number; scheduledCents: number };
  statement: { entries: StoneEntry[]; nextCursor: string | null };
};

export class StoneBankingError extends Error {
  readonly status?: number;

  constructor(status?: number) {
    super("Não foi possível consultar a Conta Stone.");
    this.name = "StoneBankingError";
    this.status = status;
  }
}

export function isStonePilotOwner(
  scope: Pick<ApiScope, "uid" | "ownerUid" | "isOwner" | "isSupremeAdmin">,
  pilotOwnerUid: string | undefined,
): boolean {
  return !!pilotOwnerUid && scope.isSupremeAdmin && scope.isOwner &&
    scope.uid === pilotOwnerUid && scope.ownerUid === pilotOwnerUid;
}

export function readStoneConfig(): StoneConfig | null {
  const environment = process.env.STONE_ENVIRONMENT ?? "sandbox";
  const clientId = process.env.STONE_CLIENT_ID?.trim();
  const accountId = process.env.STONE_ACCOUNT_ID?.trim();
  const privateKey = process.env.STONE_PRIVATE_KEY?.trim().replace(/\\n/g, "\n");

  if (environment !== "sandbox" && environment !== "production") return null;
  if (!clientId || !privateKey || !accountId || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(accountId)) return null;

  return { environment, clientId, privateKey, accountId };
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new StoneBankingError();
  return value as Record<string, unknown>;
}

function asCents(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new StoneBankingError();
  return value;
}

function parseEntry(value: unknown): StoneEntry {
  const { id, created_at, type, description, amount, balance_after } = asObject(value);
  if (typeof id !== "string" || !id || typeof type !== "string" || !type ||
      typeof created_at !== "string" || !Number.isFinite(Date.parse(created_at))) {
    throw new StoneBankingError();
  }
  return {
    id,
    occurredAt: created_at,
    type,
    description: typeof description === "string" ? description.trim() || null : null,
    amountCents: asCents(amount),
    balanceAfterCents: asCents(balance_after),
  };
}

export function createStoneBanking(config: StoneConfig, request = fetch) {
  const { environment, clientId, accountId } = config;
  const key = createPrivateKey(config.privateKey);
  const prefix = environment === "sandbox" ? "sandbox-" : "";
  const audience = `https://${prefix}accounts.openbank.stone.com.br/auth/realms/${REALM}`;
  const accountUrl = `https://${prefix}api.openbank.stone.com.br/api/v1/accounts/${encodeURIComponent(accountId)}`;
  let token: { value: string; expiresAt: number } | undefined;
  let pendingToken: Promise<string> | undefined;

  async function json(url: string | URL, options: RequestInit): Promise<unknown> {
    const headers = new Headers(options.headers);
    headers.set("Accept", "application/json");
    headers.set("User-Agent", "NexusFi");
    const response = await request(url, {
      ...options,
      headers,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new StoneBankingError(response.status);
    return response.json();
  }

  async function issueToken(): Promise<string> {
    const iat = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({
      aud: audience, realm: REALM, sub: clientId, clientId, iss: clientId,
      jti: randomUUID(), iat, nbf: iat, exp: iat + 120,
    })).toString("base64url");
    const unsigned = `${header}.${payload}`;
    const signature = sign("RSA-SHA256", Buffer.from(unsigned), key).toString("base64url");
    const result = asObject(await json(`${audience}/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: "client_credentials",
        client_assertion: `${unsigned}.${signature}`,
        client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      }),
    }));
    const { access_token, expires_in } = result;
    if (typeof access_token !== "string" || !access_token) throw new StoneBankingError();
    const lifetime = typeof expires_in === "number" && Number.isFinite(expires_in) ? Math.min(expires_in, 900) : 900;
    token = { value: access_token, expiresAt: Date.now() + Math.max(0, lifetime - 30) * 1000 };
    return access_token;
  }

  async function get(url: URL): Promise<Record<string, unknown>> {
    const accessToken = token && token.expiresAt > Date.now()
      ? token.value
      : await (pendingToken ??= issueToken().finally(() => { pendingToken = undefined; }));

    try {
      return asObject(await json(url, { method: "GET", headers: { Authorization: `Bearer ${accessToken}` } }));
    } catch (error) {
      if (error instanceof StoneBankingError && error.status === 401 && token?.value === accessToken) token = undefined;
      throw error;
    }
  }

  return {
    async getBalance(): Promise<StonePilotData["balance"]> {
      const data = await get(new URL(`${accountUrl}/balance`));
      return {
        availableCents: asCents(data.balance),
        blockedCents: asCents(data.blocked_balance),
        scheduledCents: asCents(data.scheduled_balance),
      };
    },

    async getStatement(after?: string): Promise<StonePilotData["statement"]> {
      const url = new URL(`${accountUrl}/statement`);
      url.searchParams.set("limit", String(PAGE_SIZE));
      if (after) url.searchParams.set("after", after);

      const { data, cursor } = await get(url);
      if (!Array.isArray(data)) throw new StoneBankingError();
      const next = asObject(cursor).after;
      if (next !== null && (typeof next !== "string" || !next || next.length > STONE_CURSOR_MAX_LENGTH || next === after)) {
        throw new StoneBankingError();
      }
      return { entries: data.map(parseEntry), nextCursor: next };
    },
  };
}
