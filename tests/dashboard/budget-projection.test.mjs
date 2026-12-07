import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBudgetProjection } from "../../lib/budgetProjection.ts";

const tx = (date, type, amount, category = "Vendas", extra = {}) => ({ id: `${date}:${type}:${amount}`, date, type, amount, category, description: category, ...extra });
const base = { today: "2026-12-15", horizon: 3, historyMonths: 3, growth: 0, adjustment: 0, txs: [], bills: [], taxes: [], centers: [], expenses: [] };

test("média de meses completos, crescimento composto e saldo partindo do caixa realizado", () => {
  const p = buildBudgetProjection({ ...base, growth: 10, txs: [
    tx("2026-09-02", "entrada", 90), tx("2026-11-02", "entrada", 210),
    tx("2026-12-01", "saida", 80, "Outros gastos"), tx("2026-12-16", "entrada", 999),
  ] });
  assert.equal(p.incomeBase, 100);
  assert.equal(p.actual.at(-1).balance, 220);
  assert.deepEqual(p.future.map(m => [m.month, m.income, m.balance]), [
    ["2027-01", 110, 330], ["2027-02", 121, 451], ["2027-03", 133.1, 584.1],
  ]);
});

test("reajusta recorrentes, respeita vencimentos existentes e não repete parcelas", () => {
  const bill = (id, title, date, amount, extra = {}) => ({ id, title, dueDate: date, amount, status: "pendente", ...extra });
  const p = buildBudgetProjection({ ...base, adjustment: 10,
    bills: [bill("rent0", "Aluguel", "2026-12-05", 100, { recurrence: "mensal" }),
      bill("rent1", "Aluguel", "2027-01-05", 125, { recurrence: "mensal" }),
      bill("installment", "Equipamento", "2027-01-17", 30, { recurrence: "numeral" })],
    taxes: [{ id: "tax", name: "ISS", type: "iss", frequency: "trimestral", dueDate: "2026-12-07", status: "pago", amount: 20 }],
    txs: [tx("2026-12-05", "saida", 100, "Aluguel", { sourceBillId: "rent0" })],
  });
  assert.deepEqual(p.future.map(m => [m.groups.bills, m.groups.taxes, m.balance]), [[155, 0, -255], [121, 0, -376], [133.1, 26.62, -535.72]]);
});

test("centros usam o maior valor entre teto e realizado, e edição pontual não se repete", () => {
  const budget = { id: "cc1", name: "Operações", budgetsByMonth: { "2026-12": 60, "2027-03": 160 } };
  const expenses = [90, 150, 120].map((amount, i) => ({ id: String(i), center: "Operações", status: "pago", date: `2026-${String(9 + i).padStart(2, "0")}-01`, amount }));
  const data = { ...base, centers: [budget], expenses, incomeBase: 200 };
  const p = buildBudgetProjection(data);
  assert.deepEqual(p.future.map(m => m.groups.centers), [120, 120, 160]);
  const projectedItem = p.future[0].items.find(i => i.group === "centers");
  const edited = buildBudgetProjection({ ...data, overrides: { "2027-01": { [projectedItem.key]: 180, income: 0 } } });
  assert.deepEqual(edited.future.map(m => [m.income, m.result, m.balance]), [[0, -180, -180], [200, 80, -100], [200, 40, -60]]);
  assert.equal(edited.firstNegative, "2027-01");
});

test("projeção anual mantém vencimento cancelado fora e desconta baixas antecipadas", () => {
  const rent = { title: "Aluguel", category: "Aluguel", recurrence: "mensal", amount: 100 };
  const p = buildBudgetProjection({ ...base, horizon: 12, historyMonths: 6,
    bills: [
      { ...rent, id: "current", dueDate: "2026-12-05", status: "pago" },
      { ...rent, id: "cancel", dueDate: "2027-01-05", status: "cancelado" },
      { ...rent, id: "partial", dueDate: "2027-02-05", status: "pendente", amountPaid: 40 },
    ],
    txs: [tx("2026-11-01", "entrada", 100), tx("2026-11-12", "entrada", 50, "Transferência mesma titularidade")],
  });
  assert.deepEqual([p.observedMonths, p.incomeBase, p.future.length, p.future.at(-1).month], [1, 100, 12, "2027-12"]);
  assert.deepEqual(p.future.slice(0, 3).map((month) => month.groups.bills), [0, 60, 100]);
});

test("contas e impostos sem vencimento projetam a mediana histórica e respeitam o que já está agendado", () => {
  const p = buildBudgetProjection({ ...base, historyMonths: 3, adjustment: 10, txs: [
    tx("2026-09-10", "saida", 100, "Outros gastos"), tx("2026-10-10", "saida", 5000, "Outros gastos"), tx("2026-11-10", "saida", 120, "Outros gastos"),
    tx("2026-10-12", "saida", 50, "Impostos"), tx("2026-11-12", "saida", 30, "Impostos"),
    tx("2026-10-20", "saida", 900, "Investimentos"), tx("2026-11-02", "entrada", 10),
  ], bills: [{ id: "b", title: "Internet", dueDate: "2027-02-05", amount: 200, status: "pendente" }] });
  assert.deepEqual(p.future.map((m) => [m.groups.bills, m.groups.taxes]), [[132, 33], [200, 36.3], [159.72, 39.93]]);
  assert.deepEqual(p.future[0].items.filter((i) => i.baseline).map((i) => i.key), ["bills:baseline", "taxes:baseline"]);
});
