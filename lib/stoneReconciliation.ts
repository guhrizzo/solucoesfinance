import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { dayKey } from "./analytics/dates";

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const PREVIEW_ROWS = 50;
const ZERO = BigInt(0);
const MICROS_PER_CENT = BigInt(10_000);
const HALF_CENT_MICROS = BigInt(5_000);
const SAO_PAULO = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", hourCycle: "h23" });
const decompress = promisify(gunzip);
const parser = new XMLParser({
  parseTagValue: false,
  processEntities: false,
  removeNSPrefix: true,
  maxNestedTags: 30,
});

type Config = { stoneCode: string; apiKey: string };
type XmlObject = Record<string, unknown>;
type ReportGroup = { count: number; totalCents: number; rows: { id: string; amountCents: number }[] };

export type StoneReconciliationReport = {
  date: string;
  layout: "2.2" | "2.4";
  captures: ReportGroup;
  payments: ReportGroup;
  events: {
    cancellations: number;
    chargebacks: number;
    financial: number;
    settledTransactions: number;
    settledEvents: number;
  };
};

type Issue = "invalid_date" | "invalid_report" | "report_missing" | "stone_auth" | "stone_unavailable";

export class StoneReconciliationError extends Error {
  readonly code: Issue;

  constructor(code: Issue) {
    super(code);
    this.name = "StoneReconciliationError";
    this.code = code;
  }
}

export function readStoneReconciliationConfig(env = process.env): Config | null {
  const stoneCode = env.STONE_RECONCILIATION_STONE_CODE?.trim();
  const apiKey = env.STONE_RECONCILIATION_API_KEY?.trim();
  if (!stoneCode || !/^\d{1,9}$/.test(stoneCode) || !apiKey || /[:\s\x00-\x1f\x7f]/.test(apiKey)) return null;
  return { stoneCode, apiKey };
}

export function latestStoneReconciliationDate(now = new Date()): string {
  const today = new Date(dayKey(now) + "T00:00:00Z");
  const daysBack = Number(SAO_PAULO.format(now)) < 5 ? 2 : 1;
  today.setUTCDate(today.getUTCDate() - daysBack);
  return today.toISOString().slice(0, 10);
}

export function validStoneReconciliationDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function object(value: unknown): XmlObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new StoneReconciliationError("invalid_report");
  return value as XmlObject;
}

function records(section: unknown, item: string): XmlObject[] {
  if (section === "" || section === undefined) return [];
  const value = object(section)[item];
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map(object);
}

function count(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== "string" || !/^\d{1,9}$/.test(value)) throw new StoneReconciliationError("invalid_report");
  return Number(value);
}

function amountMicros(value: unknown): bigint {
  const parts = typeof value === "string" ? /^(-?)(\d{1,15})(?:\.(\d{1,6}))?$/.exec(value) : null;
  if (!parts) throw new StoneReconciliationError("invalid_report");
  const [, sign, integer, decimal = ""] = parts;
  return BigInt(sign + integer + decimal.padEnd(6, "0"));
}

function toCents(micros: bigint): number {
  const negative = micros < ZERO;
  const absolute = negative ? -micros : micros;
  const rounded = (absolute + HALF_CENT_MICROS) / MICROS_PER_CENT;
  const cents = Number(negative ? -rounded : rounded);
  if (!Number.isSafeInteger(cents)) throw new StoneReconciliationError("invalid_report");
  return cents;
}

function summarize(records: XmlObject[], idField: string, amountField: string): ReportGroup {
  const rows: ReportGroup["rows"] = [];
  let total = ZERO;
  for (const record of records) {
    const id = record[idField];
    if (typeof id !== "string" || !id || id.length > 64) throw new StoneReconciliationError("invalid_report");
    const micros = amountMicros(record[amountField]);
    total += micros;
    if (rows.length < PREVIEW_ROWS) rows.push({ id, amountCents: toCents(micros) });
  }
  return { count: records.length, totalCents: toCents(total), rows };
}

export function parseStoneReconciliation(xml: string, date: string, stoneCode: string): StoneReconciliationReport {
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml) || XMLValidator.validate(xml) !== true) {
    throw new StoneReconciliationError("invalid_report");
  }

  let report: XmlObject;
  try {
    report = object(parser.parse(xml).Conciliation);
  } catch {
    throw new StoneReconciliationError("invalid_report");
  }

  const header = object(report.Header);
  const layout = header.LayoutVersion;
  const code = header.StoneCode;
  if ((layout !== "2.2" && layout !== "2.4") ||
      header.ReferenceDate !== date.replaceAll("-", "") ||
      typeof code !== "string" || !/^\d{1,9}$/.test(code) || Number(code) !== Number(stoneCode)) {
    throw new StoneReconciliationError("invalid_report");
  }

  const transactions = records(report.FinancialTransactions, "Transaction");
  const payments = records(report.Payments, "Payment");
  const captures: XmlObject[] = [];
  let cancellations = 0;
  let chargebacks = 0;
  for (const transaction of transactions) {
    const events = object(transaction.Events);
    if (count(events.Captures) > 0) captures.push(transaction);
    cancellations += count(events.Cancellations);
    chargebacks += count(events.Chargebacks);
  }
  return {
    date,
    layout,
    captures: summarize(captures, "AcquirerTransactionKey", "CapturedAmount"),
    payments: summarize(payments, "Id", "TotalAmount"),
    events: {
      cancellations,
      chargebacks,
      financial: records(report.FinancialEvents, "Event").length,
      settledTransactions: records(report.FinancialTransactionsAccounts, "Transaction").length,
      settledEvents: records(report.FinancialEventAccounts, "Event").length,
    },
  };
}

async function readReport(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new StoneReconciliationError("invalid_report");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_FILE_BYTES) {
        await reader.cancel();
        throw new StoneReconciliationError("invalid_report");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = Buffer.concat(chunks, bytes);
  // Fetch usually decompresses HTTP gzip. The download can also be a gzip file.
  const xml = body[0] === 0x1f && body[1] === 0x8b
    ? await decompress(body, { maxOutputLength: MAX_FILE_BYTES }).catch(() => {
      throw new StoneReconciliationError("invalid_report");
    })
    : body;
  return xml.toString("utf8");
}

export async function getStoneReconciliation(config: Config, date: string, request = fetch): Promise<StoneReconciliationReport> {
  if (!validStoneReconciliationDate(date)) throw new StoneReconciliationError("invalid_date");
  const url = `https://conciliation.stone.com.br/v2/merchant/${encodeURIComponent(config.stoneCode)}/conciliation-file/${date.replaceAll("-", "")}`;
  const response = await request(url, {
    headers: {
      Authorization: "Basic " + Buffer.from(config.apiKey + ":").toString("base64"),
      "Accept": "application/xml",
      "Accept-Encoding": "gzip",
      "x-user-type": "client",
      "X-Accept-Redirect": "false",
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(50_000),
  });
  if (!response.ok || response.status === 204) {
    await response.body?.cancel();
    if (response.status === 404 || response.status === 204) throw new StoneReconciliationError("report_missing");
    if (response.status === 401 || response.status === 403) throw new StoneReconciliationError("stone_auth");
    throw new StoneReconciliationError("stone_unavailable");
  }
  return parseStoneReconciliation(await readReport(response), date, config.stoneCode);
}
