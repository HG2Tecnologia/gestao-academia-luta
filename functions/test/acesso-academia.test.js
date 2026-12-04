"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { avaliarAcesso, diasDeTrial } = require("../domain/acesso-academia");

const agora = new Date("2026-12-04T12:00:00Z");
const antiga = "2026-09-01T12:00:00Z";
const avaliar = (academia) => avaliarAcesso(academia, { agora });

test("teste vale por 30 dias e acaba no 30º", () => {
  assert.deepEqual(avaliar({ criado_em: "2026-11-05T12:00:00Z" }), { liberado: true, motivo: "teste" });
  assert.deepEqual(avaliar({ criado_em: "2026-11-04T12:00:00Z" }), { liberado: false, motivo: "sem_assinatura" });
});

test("aceita Timestamp do Firestore", () => {
  const criado_em = { toDate: () => new Date("2026-12-01T00:00:00Z") };
  assert.equal(avaliar({ criado_em }).motivo, "teste");
});

test("plano pago, cortesia sem prazo e carência vencida liberam", () => {
  for (const extra of [
    { plano_expiracao: "2026-12-20T00:00:00Z" },
    {},
    { plano_status: "periodo_carencia", plano_expiracao: "2026-11-01T00:00:00Z" },
  ]) {
    assert.equal(avaliar({ criado_em: antiga, plano_tipo: 1, ...extra }).motivo, "plano");
  }
});

test("plano vencido ou removido bloqueia depois do teste", () => {
  assert.equal(avaliar({ criado_em: antiga, plano_tipo: 1, plano_expiracao: "2026-12-01T00:00:00Z" }).liberado, false);
  // Expiração futura sem o plano marcado não dá acesso.
  assert.equal(avaliar({ criado_em: antiga, plano_tipo: 0, plano_expiracao: "2027-10-26T00:00:00Z" }).liberado, false);
});

test("sem data de cadastro não bloqueia, mas fica identificada", () => {
  assert.deepEqual(avaliar({}), { liberado: true, motivo: "sem_data_de_cadastro" });
});

test("prazo do teste segue config/geral, com 30 de padrão", () => {
  assert.equal(diasDeTrial({ trial_dias: 15 }), 15);
  assert.equal(diasDeTrial({ trial_dias: 0 }), 30);
  assert.equal(diasDeTrial(undefined), 30);
});
