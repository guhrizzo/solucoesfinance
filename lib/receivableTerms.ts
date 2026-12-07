// Prazo médio de recebimento (PMR) das contas a receber.
// Só cobranças já recebidas (com data de recebimento) entram nas médias; as atrasadas em aberto
// entram à parte, pois ainda não têm prazo "fechado".

export type TermsInput = {
  dueDate: string;        // "YYYY-MM-DD"
  createdAt: number;      // ms
  receivedAt?: string;    // "YYYY-MM-DD"
  status: string;         // status já calculado (recebido / atrasado / ...)
  amount: number;
  partyName?: string;
};

export type ClientTerms = { name: string; count: number; avgReceiveDays: number; avgDelayDays: number };
export type ReceivingTerms = {
  count: number;                 // cobranças recebidas consideradas
  avgReceiveDays: number;        // emissão → recebimento (ponderado pelo valor)
  avgContractedDays: number;     // emissão → vencimento (ponderado pelo valor)
  avgDelayDays: number;          // vencimento → recebimento; negativo = adiantado
  onTimePct: number;             // % recebido até o vencimento (0–100)
  overdue: { count: number; amount: number; avgDaysLate: number };
  clients: ClientTerms[];        // mais lentos primeiro
};

const DAY = 86_400_000;
const round1 = (n: number) => Math.round((n + Number.EPSILON) * 10) / 10;
const dayOf = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY;
};
const validDate = (iso?: string): iso is string => !!iso && /^\d{4}-\d{2}-\d{2}/.test(iso);
const createdDay = (ms: number) => Math.floor(ms / DAY);

function weighted(rows: { value: number; weight: number }[]) {
  if (!rows.length) return 0;
  const total = rows.reduce((s, r) => s + r.weight, 0);
  if (total > 0) return rows.reduce((s, r) => s + r.value * r.weight, 0) / total;
  return rows.reduce((s, r) => s + r.value, 0) / rows.length;
}

export function computeReceivingTerms(items: TermsInput[], today: string): ReceivingTerms {
  const received = items
    .filter((r) => r.status === "recebido" && validDate(r.receivedAt) && validDate(r.dueDate) && Number.isFinite(r.createdAt))
    .map((r) => ({
      weight: Math.max(0, r.amount),
      receive: Math.max(0, dayOf(r.receivedAt!) - createdDay(r.createdAt)),
      contracted: Math.max(0, dayOf(r.dueDate) - createdDay(r.createdAt)),
      delay: dayOf(r.receivedAt!) - dayOf(r.dueDate),
      party: (r.partyName ?? "").trim(),
    }));

  const byClient = new Map<string, typeof received>();
  for (const row of received) {
    if (!row.party) continue;
    byClient.set(row.party, [...(byClient.get(row.party) ?? []), row]);
  }
  const clients = [...byClient].map(([name, rows]): ClientTerms => ({
    name, count: rows.length,
    avgReceiveDays: round1(weighted(rows.map((r) => ({ value: r.receive, weight: r.weight })))),
    avgDelayDays: round1(weighted(rows.map((r) => ({ value: r.delay, weight: r.weight })))),
  })).sort((a, b) => b.avgDelayDays - a.avgDelayDays || b.count - a.count);

  const late = items.filter((r) => r.status === "atrasado" && validDate(r.dueDate));
  return {
    count: received.length,
    avgReceiveDays: round1(weighted(received.map((r) => ({ value: r.receive, weight: r.weight })))),
    avgContractedDays: round1(weighted(received.map((r) => ({ value: r.contracted, weight: r.weight })))),
    avgDelayDays: round1(weighted(received.map((r) => ({ value: r.delay, weight: r.weight })))),
    onTimePct: received.length ? Math.round((received.filter((r) => r.delay <= 0).length / received.length) * 100) : 0,
    overdue: {
      count: late.length,
      amount: Math.round(late.reduce((s, r) => s + r.amount, 0) * 100) / 100,
      avgDaysLate: late.length ? round1(late.reduce((s, r) => s + Math.max(0, dayOf(today) - dayOf(r.dueDate)), 0) / late.length) : 0,
    },
    clients,
  };
}
