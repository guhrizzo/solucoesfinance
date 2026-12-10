import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
  getStoneReconciliation,
  latestStoneReconciliationDate,
  parseStoneReconciliation,
  readStoneReconciliationConfig,
} from "../../lib/stoneReconciliation.ts";

const date = "2026-11-25";
const config = { stoneCode: "123456789", apiKey: "test-only-key" };
const xml = `<?xml version="1.0" encoding="utf-8"?>
<Conciliation>
  <Header><StoneCode>123456789</StoneCode><LayoutVersion>2.2</LayoutVersion><ReferenceDate>20261125</ReferenceDate></Header>
  <FinancialTransactions>
    <Transaction><Events><Captures>1</Captures></Events><AcquirerTransactionKey>000123456789012345678</AcquirerTransactionKey><CapturedAmount>100.005000</CapturedAmount><CardNumber>123456******7890</CardNumber></Transaction>
    <Transaction><Events><Captures>1</Captures></Events><AcquirerTransactionKey>0002</AcquirerTransactionKey><CapturedAmount>100.005000</CapturedAmount></Transaction>
    <Transaction><Events><Captures>0</Captures><Cancellations>1</Cancellations><Chargebacks>2</Chargebacks></Events><AcquirerTransactionKey>0003</AcquirerTransactionKey><CapturedAmount>999.000000</CapturedAmount></Transaction>
  </FinancialTransactions>
  <FinancialEvents><Event><EventId>1</EventId></Event></FinancialEvents>
  <FinancialTransactionsAccounts><Transaction><AcquirerTransactionKey>0005</AcquirerTransactionKey></Transaction></FinancialTransactionsAccounts>
  <FinancialEventAccounts><Event><EventId>2</EventId></Event></FinancialEventAccounts>
  <Payments><Payment><Id>0004</Id><TotalAmount>44.25</TotalAmount><FavoredBankAccount><BankAccountNumber>123456</BankAccountNumber></FavoredBankAccount></Payment></Payments>
</Conciliation>`;

test("lê XML da Stone, separa capturas e repasses e remove dados de cartão e conta", () => {
  const data = parseStoneReconciliation(xml, date, config.stoneCode);
  assert.deepEqual(data, {
    date,
    layout: "2.2",
    captures: { count: 2, totalCents: 20001, rows: [
      { id: "000123456789012345678", amountCents: 10001 },
      { id: "0002", amountCents: 10001 },
    ] },
    payments: { count: 1, totalCents: 4425, rows: [{ id: "0004", amountCents: 4425 }] },
    events: { cancellations: 1, chargebacks: 2, financial: 1, settledTransactions: 1, settledEvents: 1 },
  });
});

test("valida a data e a loja e aceita arquivo sem movimentações", () => {
  assert.throws(() => parseStoneReconciliation(xml, "2026-11-24", config.stoneCode), { code: "invalid_report" });
  assert.throws(() => parseStoneReconciliation(xml, date, "000123456"), { code: "invalid_report" });
  const empty = xml.replace(/<FinancialTransactions>[\s\S]*?<\/FinancialTransactions>/, "<FinancialTransactions/>")
    .replace(/<Payments>[\s\S]*?<\/Payments>/, "<Payments/>");
  assert.deepEqual(parseStoneReconciliation(empty, date, config.stoneCode).captures, { count: 0, totalCents: 0, rows: [] });
  assert.deepEqual(parseStoneReconciliation(empty, date, config.stoneCode).payments, { count: 0, totalCents: 0, rows: [] });
});

test("consulta o endpoint v2 com credencial de lojista e lê um corpo gzip", async () => {
  const report = await getStoneReconciliation(config, date, async (url, options) => {
    assert.equal(String(url), "https://conciliation.stone.com.br/v2/merchant/123456789/conciliation-file/20261125");
    const headers = new Headers(options.headers);
    assert.equal(headers.get("Authorization"), "Basic " + Buffer.from("test-only-key:").toString("base64"));
    assert.equal(headers.get("x-user-type"), "client");
    assert.equal(headers.get("Accept"), "application/xml");
    assert.equal(headers.get("Accept-Encoding"), "gzip");
    assert.equal(headers.get("X-Accept-Redirect"), "false");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    return new Response(gzipSync(xml));
  });
  assert.equal(report.payments.totalCents, 4425);
});

test("classifica arquivo indisponível, falha de autorização e XML inválido", async () => {
  for (const [status, code] of [[204, "report_missing"], [404, "report_missing"], [401, "stone_auth"], [403, "stone_auth"], [429, "stone_unavailable"]]) {
    await assert.rejects(getStoneReconciliation(config, date, async () => new Response(null, { status })), { code });
  }
  const unsafeXml = '<!DOCTYPE Conciliation [<!ENTITY test "valor">]>' + xml;
  assert.throws(() => parseStoneReconciliation(unsafeXml, date, config.stoneCode), { code: "invalid_report" });
  assert.throws(() => parseStoneReconciliation(xml.replace("</Payment>", ""), date, config.stoneCode), { code: "invalid_report" });
  assert.throws(() => parseStoneReconciliation(xml.replace("44.25", "abc"), date, config.stoneCode), { code: "invalid_report" });
  await assert.rejects(getStoneReconciliation(config, "2026-02-31", () => assert.fail("data inválida foi consultada")), { code: "invalid_date" });
});

test("limita a prévia sem truncar os totais do arquivo diário", () => {
  const items = Array.from({ length: 51 }, (_, i) => `<Payment><Id>${i}</Id><TotalAmount>-0.01</TotalAmount></Payment>`).join("");
  const report = parseStoneReconciliation(xml.replace(/<Payments>[\s\S]*?<\/Payments>/, `<Payments>${items}</Payments>`), date, config.stoneCode);
  assert.equal(report.payments.rows.length, 50);
  assert.equal(report.payments.count, 51);
  assert.equal(report.payments.totalCents, -51);
});

test("usa o horário de São Paulo para o D-1 e lê apenas credenciais de conciliação", () => {
  assert.equal(latestStoneReconciliationDate(new Date("2026-11-27T07:59:00Z")), "2026-11-25");
  assert.equal(latestStoneReconciliationDate(new Date("2026-11-27T08:00:00Z")), "2026-11-26");
  assert.equal(readStoneReconciliationConfig({ STONE_CLIENT_ID: "banking" }), null);
  assert.equal(readStoneReconciliationConfig({ STONE_RECONCILIATION_STONE_CODE: "../merchant", STONE_RECONCILIATION_API_KEY: "my-portal-key" }), null);
  assert.deepEqual(readStoneReconciliationConfig({ STONE_RECONCILIATION_STONE_CODE: " 000123456 ", STONE_RECONCILIATION_API_KEY: " my-portal-key " }), {
    stoneCode: "000123456", apiKey: "my-portal-key",
  });
});
