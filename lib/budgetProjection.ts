import { budgetForCenterMonth } from "@/lib/costCenterSync";
import { isFinancingMovement, isInvestmentMovement, isSameOwnerTransfer } from "@/lib/cashflowCategories";
import { CAT_TO_CASHFLOW } from "@/lib/billTaxSync";
import { addDays, cashBalance, type DashTx } from "@/lib/dashboardInsights";

export const budgetGroups = ["centers", "bills", "taxes"] as const;
export type BudgetGroup = typeof budgetGroups[number];
type Amounts = Record<BudgetGroup, number>;
type Item = { key: string; label: string; group: BudgetGroup; amount: number; baseline?: boolean };
type Obligation = { id: string; amount: number; amountPaid?: number; dueDate: string; status: string };
type Bill = Obligation & { title: string; category?: string; recurrence?: string };
export type ProjectionTax = Obligation & { name: string; type: string; frequency?: string };
export type ProjectionExpense = { id: string; center: string; date: string; amount: number; status: string };
type Transaction = DashTx & {
  category: string; description: string;
  sourceBillId?: string; sourceTaxId?: string; settledTaxId?: string; sourceExpenseId?: string; costCenterId?: string;
};
type Center = { id: string; name: string; budget?: number; budgetsByMonth?: Record<string, number> };
export type ProjectionSources = {
  today: string; txs: Transaction[]; bills: Bill[]; taxes: ProjectionTax[]; centers: Center[]; expenses: ProjectionExpense[];
};
export type ProjectionOverrides = Record<string, Record<string, number>>;
export type BudgetProjectionOptions = ProjectionSources & {
  horizon: 3 | 6 | 12; historyMonths: 3 | 6; growth: number; adjustment: number;
  overrides?: ProjectionOverrides; incomeBase?: number;
};
export type ProjectionMonth = {
  month: string; income: number; groups: Amounts; budget: number; result: number; balance: number; items: Item[];
};

const round = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100;
const asAmount = (amount: number) => Number.isFinite(amount) ? Math.max(0, round(amount)) : 0;
const sum = (values: number[]) => round(values.reduce((total, amount) => total + amount, 0));
const blank = (): Amounts => ({ centers: 0, bills: 0, taxes: 0 });
const normalize = (value = "") => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim().replace(/\s+/g, " ");
const monthsBetween = (month: string, offset: number) => {
  const [year, monthNumber] = month.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, monthNumber - 1 + offset, 1));
  return shifted.toISOString().slice(0, 7);
};
const monthOf = (date: string) => date.slice(0, 7);
const onMonth = <T extends Obligation>(items: T[], month: string) => items.filter((item) => monthOf(item.dueDate) === month);
const active = (item: Obligation) => !["cancelado", "cancelada", "estornado", "estornada"].includes(normalize(item.status));
const isFixedBill = (category: string) => ["aluguel", "folha de pagamento"].includes(normalize(category));
const cadence = (frequency?: string) => ({ mensal: 1, trimestral: 3, semestral: 6, anual: 12 }[normalize(frequency)] ?? 0);
const billCategory = (bill: Bill) => bill.category ? CAT_TO_CASHFLOW[bill.category] ?? bill.category : "";
const billKey = (bill: Bill) => `bill:${normalize(bill.title) || bill.id}:${normalize(billCategory(bill))}`;
const taxKey = (tax: ProjectionTax) => `tax:${normalize(tax.type)}:${normalize(tax.name) || tax.id}`;
const openAmount = (item: Obligation) => ["pago", "paid", "quitado"].includes(normalize(item.status)) ? 0 : asAmount(item.amount - (item.amountPaid ?? 0));

function addItem(items: Map<string, Item>, key: string, label: string, group: BudgetGroup, amount: number) {
  const existing = items.get(key);
  items.set(key, { key, label, group, amount: round((existing?.amount ?? 0) + asAmount(amount)) });
}

export function buildBudgetProjection(options: BudgetProjectionOptions) {
  const { today, txs, bills, taxes, centers, expenses, horizon, historyMonths, growth, adjustment, overrides = {} } = options;
  const current = monthOf(today);
  const realized = txs.filter((tx) => /^\d{4}-\d{2}-\d{2}/.test(tx.date) && tx.date.slice(0, 10) <= today);
  const centerExpenseIds = new Set(expenses.map(({ id }) => id));
  const currentBills = onMonth(bills, current).filter(active);
  const currentTaxes = onMonth(taxes, current).filter(active);
  const fixedCash = realized.filter((tx) => tx.type === "saida" && monthOf(tx.date) === current && isFixedBill(tx.category)
    && !tx.sourceBillId && !tx.sourceExpenseId && !tx.costCenterId && !tx.sourceTaxId && !tx.settledTaxId
    && !currentBills.some((bill) => normalize(bill.title) === normalize(tx.description) && round(bill.amount) === round(tx.amount)));

  const history = Array.from({ length: historyMonths }, (_, i) => monthsBetween(current, i - historyMonths));
  const firstMonth = realized.reduce((first, tx) => monthOf(tx.date) < first ? monthOf(tx.date) : first, current);
  const observed = history.filter((month) => month >= firstMonth);
  const recurringInflow = (tx: Transaction) => tx.type === "entrada" && !isSameOwnerTransfer(tx.category)
    && !isInvestmentMovement(tx.category, tx.description) && !isFinancingMovement(tx.category, tx.description);
  const historicalIncome = sum(realized.filter((tx) => observed.includes(monthOf(tx.date)) && recurringInflow(tx)).map((tx) => tx.amount));
  const incomeBase = options.incomeBase === undefined ? (observed.length ? round(historicalIncome / observed.length) : 0) : asAmount(options.incomeBase);

  const groupOf = (tx: Transaction): BudgetGroup => tx.sourceTaxId || tx.settledTaxId || normalize(tx.category) === "impostos" ? "taxes"
    : tx.costCenterId || (tx.sourceExpenseId && centerExpenseIds.has(tx.sourceExpenseId)) ? "centers" : "bills";

  // Referência histórica das saídas sem vencimento cadastrado: mediana mensal (robusta a meses atípicos),
  // sem transferências internas, investimentos e financiamentos. Centros de custo têm projeção própria.
  const median = (values: number[]) => {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
  };
  const recurringOutflow = (tx: Transaction) => tx.type === "saida" && !isSameOwnerTransfer(tx.category)
    && !isInvestmentMovement(tx.category, tx.description) && !isFinancingMovement(tx.category, tx.description);
  const baselines = blank();
  for (const group of ["bills", "taxes"] as const) {
    baselines[group] = median(observed.map((month) => sum(realized
      .filter((tx) => monthOf(tx.date) === month && recurringOutflow(tx) && groupOf(tx) === group).map((tx) => tx.amount))));
  }

  const actual = [...history.slice(-3), current].map((month): ProjectionMonth => {
    const rows = realized.filter((tx) => monthOf(tx.date) === month);
    const income = sum(rows.filter((tx) => tx.type === "entrada").map((tx) => tx.amount));
    const groups = blank();
    for (const tx of rows) {
      if (tx.type !== "saida") continue;
      groups[groupOf(tx)] += tx.amount;
    }
    for (const group of budgetGroups) groups[group] = round(groups[group]);
    const budget = sum(Object.values(groups));
    const monthEnd = addDays(`${monthsBetween(month, 1)}-01`, -1);
    return { month, income, groups, budget, result: round(income - budget), balance: cashBalance(txs, today, monthEnd), items: [] };
  });

  const centerHistory = history.slice(-3);
  const centerAverages = new Map(centers.map((center) => [center.id, sum(expenses.filter((expense) => expense.center === center.name && expense.status === "pago"
    && centerHistory.includes(monthOf(expense.date))).map((expense) => expense.amount)) / 3]));
  let balance = cashBalance(txs, today);
  const future = Array.from({ length: horizon }, (_, i): ProjectionMonth => {
    const offset = i + 1;
    const month = monthsBetween(current, offset);
    const adjustmentFactor = (1 + adjustment / 100) ** offset;
    const items = new Map<string, Item>();
    const scheduledBills = onMonth(bills, month);
    const scheduledTaxes = onMonth(taxes, month);
    const billKeys = new Set(scheduledBills.map(billKey));
    const taxKeys = new Set(scheduledTaxes.map(taxKey));

    for (const bill of scheduledBills.filter(active)) addItem(items, billKey(bill), bill.title, "bills", openAmount(bill));
    for (const tax of scheduledTaxes.filter(active)) addItem(items, taxKey(tax), tax.name, "taxes", openAmount(tax));
    for (const bill of currentBills) {
      const interval = cadence(bill.recurrence) || (bill.recurrence !== "numeral" && isFixedBill(billCategory(bill)) ? 1 : 0);
      if (interval && offset % interval === 0 && !billKeys.has(billKey(bill))) {
        addItem(items, billKey(bill), bill.title, "bills", bill.amount * adjustmentFactor);
      }
    }
    for (const tax of currentTaxes) {
      const interval = cadence(tax.frequency) || 1;
      if (offset % interval === 0 && !taxKeys.has(taxKey(tax))) addItem(items, taxKey(tax), tax.name, "taxes", tax.amount * adjustmentFactor);
    }
    for (const tx of fixedCash) {
      const label = tx.description.trim() || tx.category;
      const key = `bill:${normalize(label)}:${normalize(tx.category)}`;
      if (!billKeys.has(key)) addItem(items, key, label, "bills", tx.amount * adjustmentFactor);
    }
    // Complementa com a média histórica o que os vencimentos e recorrências não cobrem.
    for (const group of ["bills", "taxes"] as const) {
      const planned = sum([...items.values()].filter((item) => item.group === group).map((item) => item.amount));
      const gap = round(baselines[group] * adjustmentFactor - planned);
      if (gap > 0) items.set(`${group}:baseline`, { key: `${group}:baseline`, label: "", group, amount: gap, baseline: true });
    }
    for (const center of centers) {
      const ceiling = center.budgetsByMonth?.[month] ?? budgetForCenterMonth(center, current, current);
      const amount = Math.max(ceiling, centerAverages.get(center.id) ?? 0);
      addItem(items, `center:${center.id}`, center.name, "centers", amount);
    }

    const monthlyOverrides = overrides[month] ?? {};
    const planned = [...items.values()].map((item) => ({ ...item, amount: asAmount(monthlyOverrides[item.key] ?? item.amount) }));
    const groups = blank();
    for (const group of budgetGroups) groups[group] = sum(planned.filter((item) => item.group === group).map((item) => item.amount));
    const income = asAmount(monthlyOverrides.income ?? incomeBase * (1 + growth / 100) ** offset);
    const budget = sum(Object.values(groups));
    const result = round(income - budget);
    balance = round(balance + result);
    return { month, income, groups, budget, result, balance, items: planned };
  });

  return {
    actual, future, incomeBase, observedMonths: observed.length,
    totals: { income: sum(future.map((month) => month.income)), budget: sum(future.map((month) => month.budget)), result: sum(future.map((month) => month.result)), balance },
    firstNegative: future.find((month) => month.balance < 0)?.month ?? null,
  };
}
