import { NextResponse } from "next/server";
import { isScopeError, requireScope } from "@/lib/apiScope";
import { checkRateLimit } from "@/lib/rateLimit";
import { isStonePilotOwner } from "@/lib/stoneBanking";
import {
  getStoneReconciliation,
  latestStoneReconciliationDate,
  readStoneReconciliationConfig,
  StoneReconciliationError,
  validStoneReconciliationDate,
} from "@/lib/stoneReconciliation";

export const runtime = "nodejs";
export const maxDuration = 60;

const noStore = { "Cache-Control": "private, no-store" };

function error(code: string, status: number) {
  return NextResponse.json({ code }, { status, headers: noStore });
}

export async function GET(request: Request) {
  const ownerUid = process.env.STONE_PILOT_OWNER_UID?.trim();
  if (!ownerUid) return error("not_available", 404);

  let scope;
  try {
    scope = await requireScope(request);
  } catch {
    return error("session_error", 500);
  }
  if (isScopeError(scope)) return error("session_error", scope.status);
  if (!isStonePilotOwner(scope, ownerUid)) return error("not_available", 404);

  const config = readStoneReconciliationConfig();
  if (!config) return error("not_configured", 503);
  const latestDate = latestStoneReconciliationDate();
  const date = new URL(request.url).searchParams.get("date");
  if (date === null) return NextResponse.json({ latestDate }, { headers: noStore });
  if (!validStoneReconciliationDate(date) || date > latestDate) return error("invalid_date", 400);

  const limit = checkRateLimit(`stone-reconciliation:${scope.uid}`, { windowMs: 60_000, max: 10 });
  if (limit.limited) {
    return NextResponse.json({ code: "rate_limited" }, {
      status: 429,
      headers: { ...noStore, "Retry-After": String(limit.retryAfterSec) },
    });
  }

  try {
    const report = await getStoneReconciliation(config, date);
    return NextResponse.json(report, { headers: noStore });
  } catch (cause) {
    if (cause instanceof StoneReconciliationError) {
      if (cause.code === "report_missing") return error(cause.code, 404);
      return error(cause.code, 502);
    }
    return error("stone_unavailable", 502);
  }
}
