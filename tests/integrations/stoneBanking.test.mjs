import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import test from "node:test";
import { createStoneBanking, isStonePilotOwner, StoneBankingError } from "../../lib/stoneBanking.ts";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = keys.privateKey.export({ type: "pkcs8", format: "pem" });
const accountId = "76cfe202-3633-4d75-8b89-82535065878e";
const config = { environment: "sandbox", clientId: "nexusfi-test", privateKey, accountId };

test("o piloto exige o dono da conta NexusFi explicitamente autorizado", () => {
  const owner = { uid: "pilot", ownerUid: "pilot", isOwner: true, isSupremeAdmin: true };
  assert.equal(isStonePilotOwner(owner, "pilot"), true);
  assert.equal(isStonePilotOwner(owner, undefined), false);
  assert.equal(isStonePilotOwner(owner, "another-owner"), false);
  assert.equal(isStonePilotOwner({ ...owner, isSupremeAdmin: false }, "pilot"), false);
  assert.equal(isStonePilotOwner({ ...owner, uid: "member", isOwner: false }, "pilot"), false);
});

test("assina o JWT da Stone e compartilha o token entre saldo e extrato", async () => {
  let tokenCalls = 0;
  let statementCalls = 0;
  const client = createStoneBanking(config, async (input, init) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(headers.get("User-Agent"), "NexusFi");
    if (init.method === "POST") {
      tokenCalls++;
      assert.equal(url.href, "https://sandbox-accounts.openbank.stone.com.br/auth/realms/stone_bank/protocol/openid-connect/token");
      assert.equal(init.body.get("grant_type"), "client_credentials");
      assert.equal(init.body.get("client_id"), config.clientId);
      assert.equal(init.body.get("client_assertion_type"), "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
      const [header, payload, signature] = init.body.get("client_assertion").split(".");
      const claims = JSON.parse(Buffer.from(payload, "base64url"));
      assert.deepEqual(JSON.parse(Buffer.from(header, "base64url")), { alg: "RS256", typ: "JWT" });
      assert.equal(verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), keys.publicKey, Buffer.from(signature, "base64url")), true);
      assert.equal(claims.aud, "https://sandbox-accounts.openbank.stone.com.br/auth/realms/stone_bank");
      assert.equal(claims.realm, "stone_bank");
      assert.equal(claims.sub, config.clientId);
      assert.equal(claims.iss, config.clientId);
      assert.equal(claims.clientId, config.clientId);
      assert.ok(claims.nbf <= claims.iat && claims.exp > claims.iat && claims.exp - claims.iat <= 900);
      assert.ok(claims.jti);
      return Response.json({ access_token: "stone-test-token", expires_in: 900 });
    }
    assert.equal(url.origin, "https://sandbox-api.openbank.stone.com.br");
    assert.equal(headers.get("Authorization"), "Bearer stone-test-token");
    if (url.pathname === `/api/v1/accounts/${accountId}/balance`) {
      return Response.json({ balance: 9998, blocked_balance: 123, scheduled_balance: 400 });
    }
    statementCalls++;
    assert.equal(url.pathname, `/api/v1/accounts/${accountId}/statement`);
    assert.equal(url.searchParams.get("limit"), "25");
    assert.equal(url.searchParams.get("after"), statementCalls === 1 ? null : "opaque&cursor=1");
    return Response.json({
      cursor: { after: statementCalls === 1 ? "opaque&cursor=1" : null, before: null, limit: 25 },
      data: statementCalls === 1 ? [{
        id: "entry-1", created_at: "2026-11-23T12:10:00Z", type: "instant_payment",
        amount: -1600, balance_after: 9998, description: "Pagamento Pix", counter_party: { document: "test-private" },
      }] : [],
    });
  });

  const [balance, statement] = await Promise.all([client.getBalance(), client.getStatement()]);
  assert.deepEqual(balance, { availableCents: 9998, blockedCents: 123, scheduledCents: 400 });
  assert.deepEqual(statement, {
    entries: [{ id: "entry-1", occurredAt: "2026-11-23T12:10:00Z", type: "instant_payment", amountCents: -1600, balanceAfterCents: 9998, description: "Pagamento Pix" }],
    nextCursor: "opaque&cursor=1",
  });
  assert.deepEqual(await client.getStatement(statement.nextCursor), { entries: [], nextCursor: null });
  assert.equal(tokenCalls, 1);
});

test("credenciais recusadas não expõem a resposta da Stone e permitem nova tentativa", async () => {
  let attempts = 0;
  const client = createStoneBanking(config, async (_input, init) => {
    if (init.method === "POST") {
      attempts++;
      if (attempts === 1) return Response.json({ error: "sensitive upstream detail" }, { status: 401 });
      return Response.json({ access_token: "token" });
    }
    return Response.json({ balance: 0, blocked_balance: 0, scheduled_balance: 0 });
  });
  await assert.rejects(client.getBalance(), (error) => error instanceof StoneBankingError && error.status === 401 && !error.message.includes("sensitive"));
  assert.deepEqual(await client.getBalance(), { availableCents: 0, blockedCents: 0, scheduledCents: 0 });
  assert.equal(attempts, 2);
});

test("não apresenta valores inválidos como saldo real", async () => {
  const client = createStoneBanking(config, async (_input, init) => init.method === "POST"
    ? Response.json({ access_token: "token" })
    : Response.json({ balance: "100", blocked_balance: 0, scheduled_balance: 0 }));
  await assert.rejects(client.getBalance(), StoneBankingError);
});
