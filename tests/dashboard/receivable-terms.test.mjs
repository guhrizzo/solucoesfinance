import { test } from "node:test";
import assert from "node:assert/strict";
import { computeReceivingTerms } from "../../lib/receivableTerms.ts";

const at = (date) => Date.parse(`${date}T12:00:00Z`);
const row = (created, due, received, amount, extra = {}) => ({
  createdAt: at(created), dueDate: due, receivedAt: received, amount, status: received ? "recebido" : "atrasado", ...extra,
});

test("prazo médio ponderado pelo valor, atraso e pontualidade", () => {
  const t = computeReceivingTerms([
    row("2026-10-01", "2026-10-11", "2026-10-11", 100, { partyName: "Ana" }),   // 10 dias, em dia
    row("2026-10-01", "2026-10-11", "2026-10-31", 300, { partyName: "Bia" }),   // 30 dias, 20 de atraso
  ], "2026-11-01");
  assert.deepEqual([t.count, t.avgReceiveDays, t.avgContractedDays, t.avgDelayDays, t.onTimePct], [2, 25, 10, 15, 50]);
  assert.deepEqual(t.clients.map((c) => c.name), ["Bia", "Ana"]);
});

test("recebimento adiantado fica negativo e atrasadas em aberto entram à parte", () => {
  const t = computeReceivingTerms([
    row("2026-10-01", "2026-10-20", "2026-10-15", 100),
    row("2026-10-01", "2026-10-10", undefined, 50),
    row("2026-10-01", "2026-10-20", undefined, 70, { status: "pendente" }),
  ], "2026-10-20");
  assert.equal(t.avgDelayDays, -5);
  assert.deepEqual(t.overdue, { count: 1, amount: 50, avgDaysLate: 10 });
});

test("sem recebidas devolve zeros", () => {
  const t = computeReceivingTerms([], "2026-10-20");
  assert.deepEqual([t.count, t.avgReceiveDays, t.onTimePct, t.clients.length], [0, 0, 0, 0]);
});
