"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  loginIdentifiers,
  primaryLoginEmail,
  identityForAuthEmail,
  loginHint,
  loginHintFromAuthEmail,
  loginHintFromAuthEmails,
} = require("../domain/access-provisioning");

test("loginIdentifiers: telefone + e-mail geram todos os e-mails de login", () => {
  const r = loginIdentifiers({
    email: "Mae@Gmail.com",
    telefone: "(88) 99678-0298",
  });
  assert.equal(r.realEmail, "mae@gmail.com");
  assert.equal(r.phoneCanonical, "+5588996780298");
  // e-mail real + sintético E.164 + sintético nacional, sem duplicatas
  assert.deepEqual(r.authEmails, [
    "mae@gmail.com",
    "5588996780298@sensei.app",
    "88996780298@sensei.app",
  ]);
});

test("loginIdentifiers: só telefone (irmão sem e-mail)", () => {
  const r = loginIdentifiers({ telefone_digits: "88996780298" });
  assert.equal(r.realEmail, null);
  assert.deepEqual(r.authEmails, [
    "5588996780298@sensei.app",
    "88996780298@sensei.app",
  ]);
});

test("loginIdentifiers: sem contato nenhum", () => {
  const r = loginIdentifiers({ nome: "Aluno Sem Contato" });
  assert.equal(r.realEmail, null);
  assert.equal(r.phoneCanonical, null);
  assert.deepEqual(r.authEmails, []);
});

test("primaryLoginEmail: telefone tem prioridade sobre e-mail", () => {
  assert.equal(
    primaryLoginEmail({ realEmail: "x@y.com", phoneCanonical: "+5521999998888" }),
    "5521999998888@sensei.app",
  );
  assert.equal(
    primaryLoginEmail({ realEmail: "x@y.com", phoneCanonical: null }),
    "x@y.com",
  );
  assert.equal(primaryLoginEmail({ realEmail: null, phoneCanonical: null }), null);
});

test("identityForAuthEmail: sintético -> telefone canônico; real -> e-mail", () => {
  assert.equal(identityForAuthEmail("5521999998888@sensei.app"), "+5521999998888");
  assert.equal(identityForAuthEmail("Pai@Gmail.com"), "pai@gmail.com");
  assert.equal(identityForAuthEmail(""), null);
});

test("loginHint: prioriza telefone e usa o formato cru quando disponível", () => {
  assert.equal(
    loginHint({ realEmail: "x@y.com", phoneCanonical: "+5521999998888" }, "(21) 99999-8888"),
    "telefone (21) 99999-8888",
  );
  assert.equal(
    loginHint({ realEmail: "x@y.com", phoneCanonical: null }, null),
    "e-mail x@y.com",
  );
});

// issue #10: ficha com telefone cadastrado, mas conta Auth criada só por
// e-mail (ex.: primeiro acesso digitando e-mail) — `loginHint` supunha
// "entre por telefone" mesmo sem esse login existir. `loginHintFromAuthEmail`
// usa o e-mail da conta Auth de verdade, nunca o que está na ficha.
test("loginHintFromAuthEmail: conta Auth por e-mail real, mesmo com telefone na ficha", () => {
  assert.equal(
    loginHintFromAuthEmail("aluno@gmail.com", "(21) 99999-8888"),
    "e-mail aluno@gmail.com",
  );
});

test("loginHintFromAuthEmail: conta Auth sintética de telefone usa o formato cru quando disponível", () => {
  assert.equal(
    loginHintFromAuthEmail("5521999998888@sensei.app", "(21) 99999-8888"),
    "telefone (21) 99999-8888",
  );
  assert.equal(
    loginHintFromAuthEmail("5521999998888@sensei.app", null),
    "telefone +5521999998888",
  );
});

test("loginHintFromAuthEmail: sem e-mail de conta nenhum, mensagem genérica", () => {
  assert.equal(loginHintFromAuthEmail(null, null), "telefone ou e-mail cadastrado");
  assert.equal(loginHintFromAuthEmail("", null), "telefone ou e-mail cadastrado");
});

// Fan-out: a mesma pessoa pode ter conta por telefone E por e-mail (cadastro
// com os dois contatos) — login funciona pelos dois, a dica tem que mostrar
// os dois, não só o que `primaryLoginEmail` prioriza.
test("loginHintFromAuthEmails: telefone e e-mail reais mencionam os dois, telefone primeiro", () => {
  assert.equal(
    loginHintFromAuthEmails(["5521999998888@sensei.app", "aluno@gmail.com"], "(21) 99999-8888"),
    "telefone (21) 99999-8888 ou e-mail aluno@gmail.com",
  );
  // Ordem de entrada não importa — telefone sempre vem primeiro na saída.
  assert.equal(
    loginHintFromAuthEmails(["aluno@gmail.com", "5521999998888@sensei.app"], null),
    "telefone +5521999998888 ou e-mail aluno@gmail.com",
  );
});

test("loginHintFromAuthEmails: só uma conta de verdade -> menciona só ela (issue #10)", () => {
  assert.equal(loginHintFromAuthEmails(["aluno@gmail.com"], "(21) 99999-8888"), "e-mail aluno@gmail.com");
  assert.equal(loginHintFromAuthEmails(["5521999998888@sensei.app"], null), "telefone +5521999998888");
});

test("loginHintFromAuthEmails: nenhuma conta, lista vazia ou nula -> mensagem genérica", () => {
  assert.equal(loginHintFromAuthEmails([], null), "telefone ou e-mail cadastrado");
  assert.equal(loginHintFromAuthEmails(null, null), "telefone ou e-mail cadastrado");
});
