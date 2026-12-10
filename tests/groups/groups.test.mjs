// Grupo econômico: cadastro de CNPJs adicionais, assinatura POR CNPJ, isolamento
// entre empresas e arquivamento. Sem rede: Firestore em memória e login de ninho falso.
import test from "node:test";
import assert from "node:assert/strict";
import { createFakeFirestore } from "../support/fakeFirestore.mjs";
import {
  GroupError,
  MAX_GROUP_COMPANIES,
  archiveCompany,
  createCompany,
  findMainCnpj,
  getGroupOverview,
  isCompanySubscriptionActive,
  resolveCompanyForLogin,
  updateCompany,
} from "@/lib/groups.ts";
import { COMPANY_ID_RE } from "@/lib/activeCompany.ts";

process.env.ASAAS_API_KEY = "";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 8, 15, 0, 0);
const OWNER = "uidTitular0001";
const OTHER = "uidOutraConta2";
const MAIN_CNPJ = "11222333000181";
const CNPJS = ["11444777000161", "00000000000191", "33000167000101"]; // válidos

function makeDeps(db) {
  let n = 0;
  const deleted = [];
  return {
    deleted,
    db,
    now: () => NOW,
    createNestUser: async () => `nest${String(++n).padStart(8, "0")}`,
    deleteNestUser: async (uid) => { deleted.push(uid); },
  };
}

async function seedMain(db) {
  await db.doc(`users/${OWNER}/profile/company`).set({ razaoSocial: "Matriz Ltda", nomeFantasia: "Matriz", cnpj: "11.222.333/0001-81" });
  await db.doc(`users/${OWNER}/profile/billing`).set({
    trialEndsAt: NOW - 30 * DAY, currentPeriodEnd: NOW + 20 * DAY, plan: "pro_mensal",
    subscriptionStatus: "authorized", trialKind: null,
  });
}

async function expectGroupError(promise, code) {
  await assert.rejects(promise, (e) => e instanceof GroupError && e.code === code);
}

test("ids de empresa aceitos pelo servidor são só alfanuméricos (sem path traversal)", () => {
  assert.equal(COMPANY_ID_RE.test("nest00000001"), true);
  for (const bad of ["", "a/b", "../x", "abc", "x".repeat(65), "id com espaço", "id-com-hifen"]) {
    assert.equal(COMPANY_ID_RE.test(bad), false, bad);
  }
});

test("UMA empresa: nasce sem acesso (aguardando pagamento) e a principal segue ativa", async () => {
  const db = createFakeFirestore();
  await seedMain(db);
  const deps = makeDeps(db);

  const r = await createCompany(deps, OWNER, { cnpj: "11.444.777/0001-61", razaoSocial: "Filial Norte Ltda" });
  assert.equal(r.restored, false);
  assert.equal(r.cnpj, CNPJS[0]);

  const ov = await getGroupOverview(db, OWNER, NOW);
  assert.equal(ov.main.cnpj, MAIN_CNPJ);
  assert.equal(ov.main.subscription.isActive, true);
  assert.equal(ov.companies.length, 1);
  const c = ov.companies[0];
  assert.equal(c.companyId, r.companyId);
  assert.equal(c.subscription.isActive, false); // sem teste: só libera após pagar
  assert.equal(c.subscription.plan, null);
  assert.equal(await isCompanySubscriptionActive(db, r.companyId, NOW), false);

  // Vínculo gravado como a regra/servidor esperam.
  const link = (await db.doc(`users/${r.companyId}/profile/groupLink`).get()).data();
  assert.equal(link.groupOwnerUid, OWNER);
  assert.equal(link.status, "active");
  // O contrato/checkout existentes leem profile/company pra preencher o CNPJ.
  const company = (await db.doc(`users/${r.companyId}/profile/company`).get()).data();
  assert.equal(company.cnpj, "11.444.777/0001-61");
});

test("VÁRIAS empresas: cada uma com a própria assinatura; pagar uma não libera as outras", async () => {
  const db = createFakeFirestore();
  await seedMain(db);
  const deps = makeDeps(db);
  const a = await createCompany(deps, OWNER, { cnpj: CNPJS[0], razaoSocial: "Filial A" });
  const b = await createCompany(deps, OWNER, { cnpj: CNPJS[1], razaoSocial: "Filial B" });
  const c = await createCompany(deps, OWNER, { cnpj: CNPJS[2], razaoSocial: "Filial C" });
  assert.equal(new Set([a.companyId, b.companyId, c.companyId]).size, 3);

  // O webhook do Asaas grava o pagamento no ninho da empresa (ownerUid do order_nsu): simula a B.
  await db.doc(`users/${b.companyId}/profile/billing`).set({
    trialEndsAt: NOW, currentPeriodEnd: NOW + 30 * DAY, plan: "basico_mensal", trialKind: null,
    subscriptionStatus: "authorized",
  }, { merge: true });

  let ov = await getGroupOverview(db, OWNER, NOW + DAY);
  const active = Object.fromEntries(ov.companies.map((x) => [x.cnpj, x.subscription.isActive]));
  assert.deepEqual(active, { [CNPJS[0]]: false, [CNPJS[1]]: true, [CNPJS[2]]: false });

  // Vencimento de UMA assinatura restringe só aquele CNPJ.
  ov = await getGroupOverview(db, OWNER, NOW + 40 * DAY);
  assert.equal(ov.companies.find((x) => x.cnpj === CNPJS[1]).subscription.isActive, false);
  // A principal tem a SUA assinatura (período até NOW+20d + 3d de carência): também venceu aos +40d,
  // mas por conta própria — nada aqui depende da outra.
  assert.equal(ov.main.subscription.isActive, false);
  ov = await getGroupOverview(db, OWNER, NOW + 10 * DAY);
  assert.equal(ov.main.subscription.isActive, true);
  assert.equal(ov.companies.find((x) => x.cnpj === CNPJS[0]).subscription.isActive, false);
});

test("assinatura PENDENTE da principal não bloqueia empresas ativas (e vice-versa)", async () => {
  const db = createFakeFirestore();
  await seedMain(db);
  // Principal vencida e sem renovação automática.
  await db.doc(`users/${OWNER}/profile/billing`).set({
    trialEndsAt: NOW - 90 * DAY, currentPeriodEnd: NOW - 5 * DAY, plan: "pro_mensal", trialKind: null,
  });
  const deps = makeDeps(db);
  const a = await createCompany(deps, OWNER, { cnpj: CNPJS[0], razaoSocial: "Filial A" });
  await db.doc(`users/${a.companyId}/profile/billing`).set({
    trialEndsAt: NOW, currentPeriodEnd: NOW + 30 * DAY, plan: "basico_mensal", trialKind: null,
  }, { merge: true });

  const ov = await getGroupOverview(db, OWNER, NOW);
  assert.equal(ov.main.subscription.isActive, false);
  assert.equal(ov.companies[0].subscription.isActive, true);
});

test("CNPJ: inválido, igual ao da principal, repetido, de outro grupo e de conta que já testou", async () => {
  const db = createFakeFirestore();
  await seedMain(db);
  const deps = makeDeps(db);

  await expectGroupError(createCompany(deps, OWNER, { cnpj: "11.444.777/0001-62", razaoSocial: "X Ltda" }), "cnpj_invalid");
  await expectGroupError(createCompany(deps, OWNER, { cnpj: "123", razaoSocial: "X Ltda" }), "cnpj_invalid");
  await expectGroupError(createCompany(deps, OWNER, { cnpj: CNPJS[0], razaoSocial: " " }), "name_required");
  await expectGroupError(createCompany(deps, OWNER, { cnpj: MAIN_CNPJ, razaoSocial: "Matriz" }), "cnpj_is_main");

  await createCompany(deps, OWNER, { cnpj: CNPJS[0], razaoSocial: "Filial A" });
  await expectGroupError(createCompany(deps, OWNER, { cnpj: CNPJS[0], razaoSocial: "Filial A de novo" }), "cnpj_in_group");
  // Outro login tentando cadastrar o mesmo CNPJ.
  await expectGroupError(createCompany(deps, OTHER, { cnpj: CNPJS[0], razaoSocial: "Roubo" }), "cnpj_taken");

  // CNPJ que já usou o teste grátis numa conta alheia.
  await db.doc(`trialClaims/${CNPJS[1]}`).set({ ownerUid: "contaAlheia9999" });
  await expectGroupError(createCompany(deps, OWNER, { cnpj: CNPJS[1], razaoSocial: "Filial B" }), "cnpj_taken");

  // Falhas não deixam login órfão nem lixo: nada além da Filial A foi criado.
  assert.equal((await getGroupOverview(db, OWNER, NOW)).companies.length, 1);
});

test("falha na gravação desfaz o login do ninho (sem órfão)", async () => {
  const db = createFakeFirestore();
  await seedMain(db);
  const deps = makeDeps(db);
  // Corrida: o índice do CNPJ aparece entre a checagem e a transação.
  const realRun = db.runTransaction.bind(db);
  db.runTransaction = async (fn) => {
    await db.doc(`cnpjIndex/${CNPJS[0]}`).set({ nestUid: "x", groupOwnerUid: OTHER, status: "active", createdAt: NOW });
    return realRun(fn);
  };
  await expectGroupError(createCompany(deps, OWNER, { cnpj: CNPJS[0], razaoSocial: "Filial A" }), "cnpj_taken");
  assert.equal(deps.deleted.length, 1);
});

test("isolamento: só o titular ativo entra na empresa", async () => {
  const db = createFakeFirestore();
  await seedMain(db);
  const deps = makeDeps(db);
  const a = await createCompany(deps, OWNER, { cnpj: CNPJS[0], razaoSocial: "Filial A" });

  assert.ok(await resolveCompanyForLogin(db, OWNER, a.companyId));
  assert.equal(await resolveCompanyForLogin(db, OTHER, a.companyId), null); // outra conta
  assert.equal(await resolveCompanyForLogin(db, "membroConvidado1", a.companyId), null); // membro não herda o grupo
  assert.equal(await resolveCompanyForLogin(db, OWNER, "naoExiste00001"), null);
  assert.equal(await resolveCompanyForLogin(db, OWNER, OWNER), null); // a própria principal não é "empresa"

  await archiveCompany(deps, OWNER, a.companyId);
  assert.equal(await resolveCompanyForLogin(db, OWNER, a.companyId), null); // arquivada: sem acesso
});

test("CRUD: editar nome, arquivar (bloqueia com renovação viva) e reativar sem duplicar", async () => {
  const db = createFakeFirestore();
  await seedMain(db);
  const deps = makeDeps(db);
  const a = await createCompany(deps, OWNER, { cnpj: CNPJS[0], razaoSocial: "Filial A" });

  await updateCompany(deps, OWNER, a.companyId, { razaoSocial: "Filial A Renomeada", nomeFantasia: "A" });
  const ov1 = await getGroupOverview(db, OWNER, NOW);
  assert.equal(ov1.companies[0].razaoSocial, "Filial A Renomeada");
  assert.equal((await db.doc(`users/${a.companyId}/profile/company`).get()).data().nomeFantasia, "A");
  await expectGroupError(updateCompany(deps, OTHER, a.companyId, { razaoSocial: "Invasor" }), "company_not_found");

  // Renovação automática viva → não arquiva (evita cobrança recorrente "invisível").
  await db.doc(`users/${a.companyId}/profile/billing`).set({ subscriptionStatus: "authorized" }, { merge: true });
  await expectGroupError(archiveCompany(deps, OWNER, a.companyId), "subscription_active");
  await expectGroupError(archiveCompany(deps, OTHER, a.companyId), "company_not_found");

  await db.doc(`users/${a.companyId}/profile/billing`).set({ subscriptionStatus: "cancelled" }, { merge: true });
  await archiveCompany(deps, OWNER, a.companyId);
  const ov2 = await getGroupOverview(db, OWNER, NOW);
  assert.equal(ov2.companies.length, 0);
  assert.equal(ov2.archived.length, 1);

  // Reativa o MESMO ninho (dados preservados) — não cria outro.
  const back = await createCompany(deps, OWNER, { cnpj: CNPJS[0], razaoSocial: "Filial A Renomeada" });
  assert.equal(back.restored, true);
  assert.equal(back.companyId, a.companyId);
  assert.equal((await getGroupOverview(db, OWNER, NOW)).companies.length, 1);
  assert.ok(await resolveCompanyForLogin(db, OWNER, a.companyId));
});

test("conta cortesia: empresas do grupo herdam a isenção", async () => {
  const db = createFakeFirestore();
  await seedMain(db);
  const deps = makeDeps(db);
  const a = await createCompany(deps, OWNER, { cnpj: CNPJS[0], razaoSocial: "Filial A" }, { comped: true });
  assert.equal(await isCompanySubscriptionActive(db, a.companyId, NOW), true);
  // Arquivar uma cortesia não depende de renovação.
  await archiveCompany(deps, OWNER, a.companyId);
});

test("limite do grupo", async () => {
  const db = createFakeFirestore();
  await seedMain(db);
  const deps = makeDeps(db);
  // Preenche a lista direto (CNPJ válido de verdade não é necessário aqui).
  for (let i = 0; i < MAX_GROUP_COMPANIES; i++) {
    await db.doc(`users/${OWNER}/groupCompanies/pre${i}`).set({ companyId: `pre${i}`, status: "active", createdAt: i });
  }
  await expectGroupError(createCompany(deps, OWNER, { cnpj: CNPJS[0], razaoSocial: "Filial A" }), "group_limit");
});

test("CNPJ da principal vem do contrato quando o perfil da empresa está vazio", async () => {
  const db = createFakeFirestore();
  await db.doc(`users/${OWNER}/contracts/c1`).set({ acceptedAt: 1, contratante: { cnpj: "99.999.999/0001-99" } });
  await db.doc(`users/${OWNER}/contracts/c2`).set({ acceptedAt: 2, contratante: { cnpj: "11.222.333/0001-81" } });
  assert.equal(await findMainCnpj(db, OWNER), MAIN_CNPJ);
});
