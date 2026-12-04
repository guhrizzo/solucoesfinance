import { test } from "node:test";
import assert from "node:assert/strict";
import { SAME_OWNER_TRANSFER_CATEGORY } from "../../lib/cashflowCategories.ts";
import { calculateDre, dreComparisonDate, dreVariation, filterReportTransactions } from "../../lib/dreReport.ts";

test("mensal e anual usam períodos equivalentes, inclusive na virada do ano", () => {
  const january = new Date(2026, 0, 1);
  assert.deepEqual(dreComparisonDate(january, "mes", "previous"), new Date(2025, 11, 1));
  assert.deepEqual(dreComparisonDate(january, "mes", "lastYear"), new Date(2025, 0, 1));
  assert.deepEqual(dreComparisonDate(january, "ano", "previous"), new Date(2025, 0, 1));
  assert.equal(dreComparisonDate(january, "mes", "none"), null);
});

test("compara com o mês escolhido e rejeita o mesmo mês ou um valor inválido", () => {
  const october = new Date(2026, 9, 1);
  assert.deepEqual(dreComparisonDate(october, "mes", "custom", "2026-07"), new Date(2026, 6, 1));
  assert.deepEqual(dreComparisonDate(october, "mes", "custom", "2025-11"), new Date(2025, 10, 1));
  assert.equal(dreComparisonDate(october, "mes", "custom", "2026-10"), null);
  assert.equal(dreComparisonDate(october, "mes", "custom", "2026-13"), null);
  assert.equal(dreComparisonDate(october, "mes", "custom"), null);
  assert.deepEqual(dreComparisonDate(october, "ano", "custom", "2026-07"), new Date(2025, 0, 1));
});

test("aplica o mesmo filtro e classificação contábil nos dois períodos", () => {
  const tx = (date, amount, type = "entrada", category = "Vendas") => ({
    date, amount, type, category, description: "Loja",
  });
  const transactions = [
    tx("2026-01-15", 100), tx("2026-01-15", 40, "saida", "Fornecedor"),
    tx("2026-01-15", 20, "saida", "Aluguel"), tx("2026-01-15", 5, "saida", "Impostos"),
    tx("2026-01-15", 900, "entrada", SAME_OWNER_TRANSFER_CATEGORY),
    tx("2025-12-15", 80), tx("2025-12-15", 50, "saida", "Mercadorias"),
    { ...tx("2025-12-15", 500), description: "Filial" },
  ];
  const current = new Date(2026, 0, 1);
  const previous = dreComparisonDate(current, "mes", "previous");
  const currentDre = calculateDre(filterReportTransactions(transactions, current, "mes", "LOJA"), "Sem categoria");
  const previousDre = calculateDre(filterReportTransactions(transactions, previous, "mes", "LOJA"), "Sem categoria");
  assert.deepEqual([currentDre.receita, currentDre.cmv, currentDre.lucroLiquido], [100, 40, 35]);
  assert.deepEqual([previousDre.receita, previousDre.cmv, previousDre.lucroLiquido], [80, 50, 30]);
  assert.deepEqual(currentDre.cmvCats, [{ name: "Fornecedor", total: 40 }]);
});

test("variação preserva a direção, inclusive em custos, prejuízo e base zero", () => {
  assert.deepEqual(dreVariation(17400, 16300), { amount: 1100, ratio: 1100 / 16300 });
  assert.deepEqual(dreVariation(-11410, -10220), { amount: -1190, ratio: -1190 / 10220 });
  assert.deepEqual(dreVariation(-50, -100), { amount: 50, ratio: 0.5 });
  assert.deepEqual(dreVariation(0, 0), { amount: 0, ratio: 0 });
  assert.deepEqual(dreVariation(50, 0), { amount: 50, ratio: null });
  assert.deepEqual(dreVariation(0.3, 0.1 + 0.2), { amount: 0, ratio: 0 });
});
