"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { valoresIguais, diffCampos, ehEscritaDeUsuarioFinal } = require("../domain/audit-log");

test("valoresIguais: primitivos iguais e diferentes", () => {
  assert.equal(valoresIguais(1, 1), true);
  assert.equal(valoresIguais("a", "b"), false);
  assert.equal(valoresIguais(null, undefined), false);
  assert.equal(valoresIguais(undefined, undefined), true);
});

test("valoresIguais: usa .isEqual quando disponível (Timestamp-like)", () => {
  const a = { isEqual: (o) => o === a };
  assert.equal(valoresIguais(a, a), true);
  const b = { isEqual: () => false };
  assert.equal(valoresIguais(b, { outro: true }), false);
});

test("diffCampos: só inclui campos que mudaram", () => {
  const antes = { valor: 100, status: 1, observacoes: "x" };
  const depois = { valor: 150, status: 1, observacoes: "x" };
  const { dadosAntes, dadosDepois } = diffCampos(antes, depois);
  assert.deepEqual(dadosAntes, { valor: 100 });
  assert.deepEqual(dadosDepois, { valor: 150 });
});

test("diffCampos: create (antes null) considera tudo novo", () => {
  const depois = { nome: "Fulano" };
  const { dadosAntes, dadosDepois } = diffCampos(null, depois);
  assert.deepEqual(dadosAntes, { nome: null });
  assert.deepEqual(dadosDepois, { nome: "Fulano" });
});

test("diffCampos: delete (depois null) considera tudo removido", () => {
  const antes = { nome: "Fulano" };
  const { dadosAntes, dadosDepois } = diffCampos(antes, null);
  assert.deepEqual(dadosAntes, { nome: "Fulano" });
  assert.deepEqual(dadosDepois, { nome: null });
});

test("diffCampos: write idêntico (set idempotente) não gera diff", () => {
  const doc = { a: 1, b: "x" };
  const { dadosAntes, dadosDepois } = diffCampos(doc, { ...doc });
  assert.deepEqual(dadosAntes, {});
  assert.deepEqual(dadosDepois, {});
});

test("ehEscritaDeUsuarioFinal: só true com authId presente e authType 'unknown'", () => {
  assert.equal(ehEscritaDeUsuarioFinal("uid123", "unknown"), true);
  assert.equal(ehEscritaDeUsuarioFinal(undefined, "unknown"), false);
  assert.equal(ehEscritaDeUsuarioFinal("uid123", "service_account"), false);
  assert.equal(ehEscritaDeUsuarioFinal("uid123", "system"), false);
});
