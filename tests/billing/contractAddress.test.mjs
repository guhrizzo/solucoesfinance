// Endereço estruturado + telefone do contrato (o Asaas exige no cliente do
// checkout) e o corpo enviado ao POST /customers. Sem rede.
import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalContractPayload,
  formatEnderecoLinha,
  isValidPhone,
  parseContratanteContato,
} from "@/lib/contract.ts";
import { customerPayload } from "@/lib/asaas.ts";

const ADDR = {
  cep: "01310100",
  logradouro: "  Avenida   Paulista ",
  numero: "1000",
  complemento: "Sala 4",
  bairro: "Bela Vista",
  cidade: "São Paulo",
  uf: "sp",
};

test("parseContratanteContato: saneia, mascara e monta a linha do endereço", () => {
  const r = parseContratanteContato(ADDR, "11912345678");
  assert.equal(r.ok, true);
  assert.equal(r.telefone, "(11) 91234-5678");
  assert.equal(r.enderecoDetalhado.cep, "01310-100");
  assert.equal(r.enderecoDetalhado.uf, "SP");
  assert.equal(r.enderecoDetalhado.logradouro, "Avenida Paulista");
  assert.equal(r.endereco, "Avenida Paulista, 1000, Sala 4 - Bela Vista, São Paulo/SP, CEP 01310-100");
  // Sem complemento não sobra vírgula.
  assert.equal(
    formatEnderecoLinha({ ...r.enderecoDetalhado, complemento: "" }),
    "Avenida Paulista, 1000 - Bela Vista, São Paulo/SP, CEP 01310-100"
  );
});

test("parseContratanteContato: recusa campo obrigatório ausente/inválido", () => {
  const cases = [
    [{ ...ADDR, cep: "0131010" }, "11912345678", "cep"],
    [{ ...ADDR, logradouro: " " }, "11912345678", "logradouro"],
    [{ ...ADDR, numero: "" }, "11912345678", "numero"],
    [{ ...ADDR, bairro: "" }, "11912345678", "bairro"],
    [{ ...ADDR, cidade: "" }, "11912345678", "cidade"],
    [{ ...ADDR, uf: "XX" }, "11912345678", "uf"],
    [ADDR, "1191234567", "ok"], // fixo (10 dígitos) é aceito
    [ADDR, "119123456", "telefone"],
    [ADDR, "11812345678", "telefone"], // 11 dígitos sem o 9
    [null, "11912345678", "cep"],
  ];
  for (const [addr, tel, field] of cases) {
    const r = parseContratanteContato(addr, tel);
    if (field === "ok") assert.equal(r.ok, true);
    else assert.deepEqual(r, { ok: false, field });
  }
  assert.equal(isValidPhone("(01) 91234-5678"), false); // DDD inválido
});

test("hash canônico ignora endereço estruturado e telefone", () => {
  const base = {
    contractVersion: 3,
    planId: "pro_mensal",
    priceCents: 10000,
    contratante: { razaoSocial: "X", cnpj: "11.222.333/0001-81", regimeTributario: "mei", endereco: "Rua A, 1" },
    signatario: { nome: "Y", cpf: "000.000.000-00", email: "y@x.com" },
    acceptedAt: 1,
  };
  const withExtra = {
    ...base,
    contratante: { ...base.contratante, telefone: "(11) 91234-5678", enderecoDetalhado: { cep: "01310-100" } },
  };
  assert.equal(canonicalContractPayload(withExtra), canonicalContractPayload(base));
});

test("customerPayload: celular → mobilePhone, fixo → phone, endereço do Asaas", () => {
  const body = customerPayload({
    name: "Empresa",
    email: "a@b.com",
    cpfCnpj: "11.222.333/0001-81",
    externalReference: "uid",
    phone: "(11) 91234-5678",
    address: { postalCode: "01310-100", street: "Av. Paulista", number: "1000", complement: "Sala 4", district: "Bela Vista" },
  });
  assert.equal(body.cpfCnpj, "11222333000181");
  assert.equal(body.mobilePhone, "11912345678");
  assert.equal(body.phone, undefined);
  assert.equal(body.postalCode, "01310100");
  assert.equal(body.address, "Av. Paulista");
  assert.equal(body.addressNumber, "1000");
  assert.equal(body.complement, "Sala 4");
  assert.equal(body.province, "Bela Vista");

  const fixo = customerPayload({ name: "E", email: "a@b.com", cpfCnpj: "1", phone: "(11) 3123-4567" });
  assert.equal(fixo.phone, "1131234567");
  assert.equal(fixo.mobilePhone, undefined);
  assert.equal(fixo.postalCode, undefined);
});
