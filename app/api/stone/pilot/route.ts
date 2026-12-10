import { NextResponse } from "next/server";
import { isScopeError, requireScope } from "@/lib/apiScope";
import { checkRateLimit } from "@/lib/rateLimit";
import {
  createStoneBanking,
  isStonePilotOwner,
  readStoneConfig,
  STONE_CURSOR_MAX_LENGTH,
  type StonePilotData,
} from "@/lib/stoneBanking";

export const runtime = "nodejs";

const rateLimit = { windowMs: 60_000, max: 20 };
const noStore = { "Cache-Control": "private, no-store" };
let stone: ReturnType<typeof createStoneBanking> | undefined;

export async function GET(request: Request) {
  const ownerUid = process.env.STONE_PILOT_OWNER_UID?.trim();
  if (!ownerUid) return NextResponse.json({ code: "not_available" }, { status: 404, headers: noStore });

  let scope;
  try {
    scope = await requireScope(request);
  } catch {
    return NextResponse.json({ code: "session_error" }, { status: 500, headers: noStore });
  }

  if (isScopeError(scope)) {
    return NextResponse.json({ code: "session_error" }, { status: scope.status, headers: noStore });
  }
  if (!isStonePilotOwner(scope, ownerUid)) {
    return NextResponse.json({ code: "not_available" }, { status: 404, headers: noStore });
  }

  const config = readStoneConfig();
  if (!config) return NextResponse.json({ code: "not_configured" }, { status: 503, headers: noStore });

  const after = new URL(request.url).searchParams.get("after");
  if (after !== null && (!after || after.length > STONE_CURSOR_MAX_LENGTH)) {
    return NextResponse.json({ code: "invalid_cursor" }, { status: 400, headers: noStore });
  }

  const limit = checkRateLimit(`stone-pilot:${scope.uid}`, rateLimit);
  if (limit.limited) {
    return NextResponse.json({ code: "rate_limited" }, {
      status: 429,
      headers: { ...noStore, "Retry-After": String(limit.retryAfterSec) },
    });
  }

  try {
    stone ??= createStoneBanking(config);
    const [balance, statement] = await Promise.all([stone.getBalance(), stone.getStatement(after ?? undefined)]);
    const result: StonePilotData = { environment: config.environment, balance, statement };
    return NextResponse.json(result, { headers: noStore });
  } catch {
    return NextResponse.json({ code: "stone_unavailable" }, { status: 502, headers: noStore });
  }
}
