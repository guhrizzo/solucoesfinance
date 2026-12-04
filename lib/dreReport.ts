import { isFinancingMovement, isInvestmentMovement, isSameOwnerTransfer } from "@/lib/cashflowCategories";

export type ReportPeriod = "mes" | "ano";
export type DreComparison = "none" | "previous" | "lastYear" | "custom";

export type ReportTransaction = {
  type: "entrada" | "saida";
  amount: number;
  date: string;
  category: string;
  description: string;
};

export function filterReportTransactions<T extends ReportTransaction>(
  transactions: T[],
  refDate: Date,
  period: ReportPeriod,
  searchQuery: string,
): T[] {
  const year = refDate.getFullYear();
  const month = refDate.getMonth();
  const query = searchQuery.toLowerCase();
  return transactions.filter((tx) => {
    if (query && !tx.description.toLowerCase().includes(query) && !tx.category.toLowerCase().includes(query)) {
      return false;
    }
    const txDate = new Date(tx.date + "T12:00:00");
    return txDate.getFullYear() === year && (period === "ano" || txDate.getMonth() === month);
  });
}

export function dreComparisonDate(date: Date, period: ReportPeriod, comparison: DreComparison, customMonth = ""): Date | null {
  if (comparison === "none") return null;
  const year = date.getFullYear();
  const month = date.getMonth();
  if (period === "ano") return new Date(year - 1, 0, 1);
  if (comparison === "custom") {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(customMonth)) return null;
    const selected = new Date(`${customMonth}-01T00:00:00`);
    return selected.getFullYear() === year && selected.getMonth() === month ? null : selected;
  }
  return comparison === "lastYear" ? new Date(year - 1, month, 1) : new Date(year, month - 1, 1);
}

export function dreVariation(current: number, previous: number) {
  const currentCents = Math.round(current * 100);
  const previousCents = Math.round(previous * 100);
  const amount = (currentCents - previousCents) / 100;
  const base = Math.abs(previousCents) / 100;
  const ratio = amount === 0 ? 0 : base === 0 ? null : amount / base;
  return { amount, ratio };
}

export function calculateDre(filteredTxs: ReportTransaction[], noCategory: string) {
  const bucket = { receita: new Map<string, number>(), impostos: new Map<string, number>(), cmv: new Map<string, number>(), despesas: new Map<string, number>() };
  const add = (m: Map<string, number>, name: string, v: number) => m.set(name, (m.get(name) ?? 0) + v);

  filteredTxs.forEach(tx => {
    // Transferência entre contas do mesmo titular não é resultado — fica fora do DRE.
    if (isSameOwnerTransfer(tx.category)) return;
    // Aplicação / resgate / investimento é dinheiro do titular mudando de
    // lugar, não resultado — também fica fora do DRE.
    if (isInvestmentMovement(tx.category, tx.description)) return;
    // Dívida, capital dos sócios e venda de imobilizado não são resultado
    // operacional — fora do DRE.
    if (isFinancingMovement(tx.category, tx.description)) return;
    const catLower = tx.category.toLowerCase();
    const name = tx.category || noCategory;
    if (tx.type === "entrada") {
      add(bucket.receita, name, tx.amount);
    } else if (catLower.includes("imposto") || catLower.includes("taxa") || catLower.includes("tributo")) {
      add(bucket.impostos, name, tx.amount);
    } else if (catLower.includes("fornecedor") || catLower.includes("produto") || catLower.includes("mercadoria") || catLower.includes("compra")) {
      add(bucket.cmv, name, tx.amount);
    } else {
      add(bucket.despesas, name, tx.amount);
    }
  });

  const toRows = (m: Map<string, number>) => [...m.entries()].map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total);
  const sum = (m: Map<string, number>) => [...m.values()].reduce((s, v) => s + v, 0);

  const receita = sum(bucket.receita);
  const impostos = sum(bucket.impostos);
  const cmv = sum(bucket.cmv);
  const despesas = sum(bucket.despesas);
  // Impostos ficam por último, depois do LAIR (Lucro Antes do Imposto de
  // Renda) — assim dá pra analisar o resultado operacional sem os tributos.
  const lucroBruto = receita - cmv;
  const lair = lucroBruto - despesas;
  const lucroLiquido = lair - impostos;
  const margemLiquida = receita > 0 ? (lucroLiquido / receita) * 100 : 0;

  return {
    receita, cmv, lucroBruto, despesas, lair, impostos, lucroLiquido, margemLiquida,
    receitaCats: toRows(bucket.receita),
    impostosCats: toRows(bucket.impostos),
    cmvCats: toRows(bucket.cmv),
    despesasCats: toRows(bucket.despesas),
  };
}

export type DreData = ReturnType<typeof calculateDre>;
