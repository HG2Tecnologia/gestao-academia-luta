"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { initializeApp, deleteApp } = require("firebase/app");
const {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  deleteUser,
  getAuth,
  signInWithEmailAndPassword,
  signOut,
} = require("firebase/auth");
const {
  connectFunctionsEmulator,
  getFunctions,
  httpsCallable,
} = require("firebase/functions");
const { initializeTestEnvironment } = require("@firebase/rules-unit-testing");

const projectId = "sensei-manager-test";
let environment;
let app;

async function seed(context, overrides = {}) {
  const firestore = context.firestore();
  await firestore.doc("academias/academy-a").set({ nome: "Academia A" });
  await firestore.doc("academias/academy-a/funcionarios/admin-a").set({
    nome: "Admin A",
    perfil: "Admin",
    ativo: true,
    firebaseUid: "uid-admin",
  });
  await firestore.doc("academias/academy-a/funcionarios/secretaria-a").set({
    nome: "Secretaria A",
    perfil: "Secretaria",
    ativo: true,
    firebaseUid: "uid-secretaria",
    permissoes: { acesso_redefinir_senha: overrides.secretariaPodeRedefinir ?? false },
  });
  await firestore.doc("academias/academy-a/usuarios/aluno-a").set({
    nome: "Aluno A",
    perfil: 3,
    ativo: true,
    firebaseUid: "uid-aluno",
  });
  await firestore.doc("usuariosFirebase/uid-admin").set({
    schemaVersion: 2,
    profile_refs: [
      { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
    ],
  });
  await firestore.doc("usuariosFirebase/uid-secretaria").set({
    schemaVersion: 2,
    profile_refs: [
      { key: "academy-a|funcionarios|secretaria-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "secretaria-a", perfil_nome: "Secretaria", nome: "Secretaria A" },
    ],
  });
  await firestore.doc("usuariosFirebase/uid-aluno").set({
    schemaVersion: 2,
    profile_refs: [
      { key: "academy-a|usuarios|aluno-a", academiaId: "academy-a", colecao: "usuarios", usuarioId: "aluno-a", perfil_nome: "Aluno", nome: "Aluno A" },
    ],
  });
}

test.before(async () => {
  const rulesPath = path.join(__dirname, "..", "..", "scripts", "migrate-firestore", "firestore.rules");
  environment = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: "127.0.0.1",
      port: 8080,
      rules: fs.readFileSync(rulesPath, "utf8"),
    },
  });

  app = initializeApp({ projectId, apiKey: "fixture-api-key" }, "admin-test");
  connectAuthEmulator(getAuth(app), "http://127.0.0.1:9099", { disableWarnings: true });
  connectFunctionsEmulator(getFunctions(app), "127.0.0.1", 5001);
});

test.after(async () => {
  await deleteApp(app);
  await environment.cleanup();
});

test("admin redefine a senha do aluno: gera senha temporária e força troca", async (t) => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "admin-a@sensei.app", "SenhaFixtureAdmin1");
  // UID real gerado pelo emulador difere do fixture "uid-admin"; religa o
  // documento à credencial recém-criada para o teste ficar autocontido.
  const adminUid = auth.currentUser.uid;
  await environment.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc("usuariosFirebase/uid-admin").delete();
    await ctx.firestore().doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
  });

  await createUserWithEmailAndPassword(auth, "aluno-a@sensei.app", "SenhaFixtureAluno1");
  const alunoUid = auth.currentUser.uid;
  await environment.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc("academias/academy-a/usuarios/aluno-a").update({ firebaseUid: alunoUid });
    await ctx.firestore().doc(`usuariosFirebase/${alunoUid}`).set({
      schemaVersion: 2,
      academiaId: "academy-a",
      colecao: "usuarios",
      usuarioId: "aluno-a",
      profile_refs: [
        { key: "academy-a|usuarios|aluno-a", academiaId: "academy-a", colecao: "usuarios", usuarioId: "aluno-a", perfil_nome: "Aluno", nome: "Aluno A" },
      ],
    });
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-a@sensei.app", "SenhaFixtureAdmin1");

  const functions = getFunctions(app);
  const resetar = httpsCallable(functions, "adminResetPassword");
  const resultado = await resetar({ academiaId: "academy-a", colecao: "usuarios", usuarioId: "aluno-a" });
  assert.equal(typeof resultado.data.temporaryPassword, "string");
  assert.ok(resultado.data.temporaryPassword.length >= 6);

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const flag = await ctx.firestore().doc(`usuariosFirebase/${alunoUid}`).get();
    assert.equal(flag.data().must_change_password, true);
    const auditoria = await ctx.firestore().collection("academias/academy-a/auditoria").get();
    assert.equal(auditoria.size, 1);
    assert.equal(auditoria.docs[0].data().tipo, "redefinicao_senha");
    // Senha temporária fica visível na ficha do aluno até ele entrar.
    const aluno = await ctx.firestore().doc("academias/academy-a/usuarios/aluno-a").get();
    assert.equal(aluno.data().acesso_senha_temporaria, resultado.data.temporaryPassword);
  });

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "aluno-a@sensei.app", resultado.data.temporaryPassword);

  const concluir = httpsCallable(functions, "completeMandatoryPasswordChange");
  await concluir();
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const flag = await ctx.firestore().doc(`usuariosFirebase/${alunoUid}`).get();
    assert.equal(flag.data().must_change_password, false);
    // Depois que a pessoa definiu a própria senha, a temporária some da ficha.
    const aluno = await ctx.firestore().doc("academias/academy-a/usuarios/aluno-a").get();
    assert.equal(aluno.data().acesso_senha_temporaria, undefined);
  });
});

test("conta Auth removida enquanto o perfil ainda aponta pra ela: autocorrige e provisiona de novo, sem perder o cadastro", async () => {
  // Bug real reportado por um cliente: redefinir a senha de um aluno dava
  // só "[firebase_functions/internal] INTERNAL", sem nenhum detalhe. A causa:
  // o `firebaseUid` salvo no perfil apontava pra uma conta Auth que não
  // existe mais (drift) — `updateUser`/`revokeRefreshTokens` numa conta
  // morta quebrava sem tratamento nenhum. Agora `collectRelatedUids`
  // verifica se o uid ainda existe; se não existir, trata como "sem conta" e
  // deixa o provisionamento normal (já existente, já testado) criar uma
  // conta nova e revincular o MESMO perfil — nome/faixa/turma/financeiro do
  // aluno continuam intactos, só a credencial de login é recriada.
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "admin-b@sensei.app", "SenhaFixtureAdmin1");
  const adminUid = auth.currentUser.uid;
  await environment.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
  });

  await signOut(auth);
  await createUserWithEmailAndPassword(auth, "aluno-removido@sensei.app", "SenhaFixtureAluno1");
  const alunoUid = auth.currentUser.uid;
  await environment.withSecurityRulesDisabled(async (ctx) => {
    // Dados realistas (telefone + e-mail), igual ao caso real reportado —
    // sem isso o provisionamento não tem pra onde criar a conta nova.
    await ctx.firestore().doc("academias/academy-a/usuarios/aluno-a").update({
      firebaseUid: alunoUid,
      telefone: "(88) 99931-2667",
      telefone_digits: "88999312667",
      email: "aluno-a-real@example.com",
    });
    await ctx.firestore().doc(`usuariosFirebase/${alunoUid}`).set({
      schemaVersion: 2,
      academiaId: "academy-a",
      colecao: "usuarios",
      usuarioId: "aluno-a",
      profile_refs: [
        { key: "academy-a|usuarios|aluno-a", academiaId: "academy-a", colecao: "usuarios", usuarioId: "aluno-a", perfil_nome: "Aluno", nome: "Aluno A" },
      ],
    });
  });
  // Simula o drift: a conta Auth deixa de existir, mas o perfil continua
  // apontando pro uid dela (ninguém limpou o Firestore).
  await deleteUser(auth.currentUser);

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-b@sensei.app", "SenhaFixtureAdmin1");

  const resetar = httpsCallable(getFunctions(app), "adminResetPassword");
  const resultado = await resetar({ academiaId: "academy-a", colecao: "usuarios", usuarioId: "aluno-a" });
  assert.equal(typeof resultado.data.temporaryPassword, "string");
  assert.ok(resultado.data.temporaryPassword.length >= 6);

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const aluno = await ctx.firestore().doc("academias/academy-a/usuarios/aluno-a").get();
    // Cadastro continua intacto — só o vínculo de login foi trocado pro uid novo.
    assert.equal(aluno.data().nome, "Aluno A");
    assert.notEqual(aluno.data().firebaseUid, alunoUid);
    assert.equal(aluno.data().acesso_senha_temporaria, resultado.data.temporaryPassword);
  });
});

test("redefinição faz fan-out: telefone e e-mail da mesma pessoa ficam com a mesma senha", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "admin-fanout@sensei.app", "SenhaFixtureAdmin1");
  const adminUid = auth.currentUser.uid;

  // Duas contas Auth para o MESMO contato: uma pelo telefone (sintético E.164),
  // outra pelo e-mail real. É o cenário quebrado que o fan-out precisa costurar.
  await createUserWithEmailAndPassword(auth, "5521970000001@sensei.app", "SenhaTelefone1");
  const uidTelefone = auth.currentUser.uid;
  await createUserWithEmailAndPassword(auth, "mae.fanout@gmail.com", "SenhaEmail1");
  const uidEmail = auth.currentUser.uid;

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("usuariosFirebase/uid-admin").delete();
    await fs.doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/aluno-fanout").set({
      nome: "Ana Fanout",
      perfil: 3,
      ativo: true,
      email: "mae.fanout@gmail.com",
      telefone: "(21) 97000-0001",
      telefone_digits: "21970000001",
      firebaseUid: uidEmail,
    });
  });

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-fanout@sensei.app", "SenhaFixtureAdmin1");

  const resetar = httpsCallable(getFunctions(app), "adminResetPassword");
  const resultado = await resetar({ academiaId: "academy-a", colecao: "usuarios", usuarioId: "aluno-fanout" });
  assert.equal(resultado.data.contas, 2);
  // Os dois logins funcionam de verdade (linhas abaixo provam isso) — a dica
  // tem que mencionar os dois, não só o telefone.
  assert.match(resultado.data.loginHint, /telefone/);
  assert.match(resultado.data.loginHint, /e-mail/);

  const senha = resultado.data.temporaryPassword;
  await signOut(auth);
  // A nova senha vale nas DUAS contas.
  await signInWithEmailAndPassword(auth, "5521970000001@sensei.app", senha);
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "mae.fanout@gmail.com", senha);

  await environment.withSecurityRulesDisabled(async (ctx) => {
    for (const uid of [uidTelefone, uidEmail]) {
      const flag = await ctx.firestore().doc(`usuariosFirebase/${uid}`).get();
      assert.equal(flag.data().must_change_password, true);
    }
  });
});

// issue #10: ficha com telefone cadastrado, mas a conta Auth só existe pelo
// e-mail (ex.: primeiro acesso digitando e-mail) — nenhuma conta sintética
// de telefone chegou a ser criada. `loginHint` antigo supunha "entre por
// telefone" só porque a ficha tinha telefone, e esse login nunca funcionava.
test("redefinição: ficha com telefone mas conta só por e-mail sugere e-mail, nunca telefone (issue #10)", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "admin-i10@sensei.app", "SenhaFixtureAdmin1");
  const adminUid = auth.currentUser.uid;
  await createUserWithEmailAndPassword(auth, "aluno.i10@gmail.com", "SenhaEmailI10");
  const uidEmail = auth.currentUser.uid;

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("usuariosFirebase/uid-admin").delete();
    await fs.doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/aluno-i10").set({
      nome: "Aluno Issue10",
      perfil: 3,
      ativo: true,
      email: "aluno.i10@gmail.com",
      telefone: "(21) 90000-0010",
      telefone_digits: "21900000010",
      firebaseUid: uidEmail,
    });
    await fs.doc(`usuariosFirebase/${uidEmail}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|usuarios|aluno-i10", academiaId: "academy-a", colecao: "usuarios", usuarioId: "aluno-i10", perfil_nome: "Aluno", nome: "Aluno Issue10" },
      ],
    });
  });

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-i10@sensei.app", "SenhaFixtureAdmin1");

  const resetar = httpsCallable(getFunctions(app), "adminResetPassword");
  const resultado = await resetar({ academiaId: "academy-a", colecao: "usuarios", usuarioId: "aluno-i10" });
  assert.equal(resultado.data.contas, 1);
  assert.match(resultado.data.loginHint, /e-mail/);
  assert.doesNotMatch(resultado.data.loginHint, /telefone/);
});

test("provisão na criação: aluno sem conta ganha acesso pelo telefone", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "admin-prov@sensei.app", "SenhaFixtureAdmin1");
  const adminUid = auth.currentUser.uid;
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("usuariosFirebase/uid-admin").delete();
    await fs.doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/aluno-novo").set({
      nome: "Aluno Novo",
      perfil: 3,
      ativo: true,
      telefone: "(21) 97000-0002",
      telefone_digits: "21970000002",
    });
  });

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-prov@sensei.app", "SenhaFixtureAdmin1");

  const resetar = httpsCallable(getFunctions(app), "adminResetPassword");
  const resultado = await resetar({
    academiaId: "academy-a", colecao: "usuarios", usuarioId: "aluno-novo", motivo: "provisao_criacao",
  });
  const senha = resultado.data.temporaryPassword;

  await signOut(auth);
  const cred = await signInWithEmailAndPassword(auth, "5521970000002@sensei.app", senha);
  const novoUid = cred.user.uid;

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const doc = await ctx.firestore().doc("academias/academy-a/usuarios/aluno-novo").get();
    assert.equal(doc.data().firebaseUid, novoUid);
    const acc = await ctx.firestore().doc(`usuariosFirebase/${novoUid}`).get();
    assert.equal(acc.data().must_change_password, true);
    assert.equal(acc.data().schemaVersion, 2);
    const auditoria = await ctx.firestore().collection("academias/academy-a/auditoria").get();
    assert.equal(auditoria.docs.some((d) => d.data().motivo === "provisao_criacao"), true);
  });
});

test("provisão vincula ao irmão que já tem conta no mesmo telefone", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "admin-irmao@sensei.app", "SenhaFixtureAdmin1");
  const adminUid = auth.currentUser.uid;
  await createUserWithEmailAndPassword(auth, "5521970000003@sensei.app", "SenhaIrmao1");
  const uidIrmao = auth.currentUser.uid;

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("usuariosFirebase/uid-admin").delete();
    await fs.doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/irmao-1").set({
      nome: "Irmão 1", perfil: 3, ativo: true,
      telefone: "(21) 97000-0003", telefone_digits: "21970000003",
      firebaseUid: uidIrmao,
    });
    await fs.doc(`usuariosFirebase/${uidIrmao}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|usuarios|irmao-1", academiaId: "academy-a", colecao: "usuarios", usuarioId: "irmao-1", perfil_nome: "Aluno", nome: "Irmão 1" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/irmao-2").set({
      nome: "Irmão 2", perfil: 3, ativo: true,
      telefone: "(21) 97000-0003", telefone_digits: "21970000003",
    });
  });

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-irmao@sensei.app", "SenhaFixtureAdmin1");

  const resetar = httpsCallable(getFunctions(app), "adminResetPassword");
  const resultado = await resetar({
    academiaId: "academy-a", colecao: "usuarios", usuarioId: "irmao-2", motivo: "provisao_criacao",
  });

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const doc = await ctx.firestore().doc("academias/academy-a/usuarios/irmao-2").get();
    // Vinculou à conta do irmão, não criou outra.
    assert.equal(doc.data().firebaseUid, uidIrmao);
  });

  const senha = resultado.data.temporaryPassword;
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "5521970000003@sensei.app", senha);
});

test("redefinir a senha de um irmão atualiza a senha temporária exibida no perfil do OUTRO irmão também (conta compartilhada)", async () => {
  // Bug real reportado por cliente: a senha do Firebase Auth é uma só por
  // conta, mas antes `acesso_senha_temporaria` só era gravado no perfil que
  // a academia estava olhando — o irmão ficava com um valor antigo, que já
  // não era mais a senha de verdade, e dava "senha incorreta" mesmo
  // copiando certinho o que a ficha dele mostrava.
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "admin-compartilhada@sensei.app", "SenhaFixtureAdmin1");
  const adminUid = auth.currentUser.uid;
  await createUserWithEmailAndPassword(auth, "5521970000008@sensei.app", "SenhaAntigaCompartilhada1");
  const uidCompartilhado = auth.currentUser.uid;

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("usuariosFirebase/uid-admin").delete();
    await fs.doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/irmao-x").set({
      nome: "Irmão X", perfil: 3, ativo: true,
      telefone: "(21) 97000-0008", telefone_digits: "21970000008",
      firebaseUid: uidCompartilhado,
      acesso_senha_temporaria: "senhaAntigaDoIrmaoX",
    });
    await fs.doc("academias/academy-a/usuarios/irmao-y").set({
      nome: "Irmão Y", perfil: 3, ativo: true,
      telefone: "(21) 97000-0008", telefone_digits: "21970000008",
      firebaseUid: uidCompartilhado,
      acesso_senha_temporaria: "senhaAntigaDoIrmaoY",
    });
    await fs.doc(`usuariosFirebase/${uidCompartilhado}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|usuarios|irmao-x", academiaId: "academy-a", colecao: "usuarios", usuarioId: "irmao-x", perfil_nome: "Aluno", nome: "Irmão X" },
        { key: "academy-a|usuarios|irmao-y", academiaId: "academy-a", colecao: "usuarios", usuarioId: "irmao-y", perfil_nome: "Aluno", nome: "Irmão Y" },
      ],
    });
  });

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-compartilhada@sensei.app", "SenhaFixtureAdmin1");

  // Academia redefine a senha pelo perfil do Irmão X.
  const resetar = httpsCallable(getFunctions(app), "adminResetPassword");
  const resultado = await resetar({
    academiaId: "academy-a", colecao: "usuarios", usuarioId: "irmao-x", motivo: "redefinicao",
  });
  const novaSenha = resultado.data.temporaryPassword;

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    const docX = await fs.doc("academias/academy-a/usuarios/irmao-x").get();
    const docY = await fs.doc("academias/academy-a/usuarios/irmao-y").get();
    assert.equal(docX.data().acesso_senha_temporaria, novaSenha);
    assert.equal(
      docY.data().acesso_senha_temporaria,
      novaSenha,
      "o irmão Y precisa mostrar a MESMA senha nova — é a conta compartilhada inteira que mudou",
    );
  });

  // E a senha nova realmente funciona pra entrar na conta compartilhada.
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "5521970000008@sensei.app", novaSenha);
});

test("provisão bloqueia quando outro aluno com mesmo telefone já definiu a própria senha", async () => {
  // Bug reportado: cadastrar um aluno novo reaproveitando o telefone/e-mail de
  // outro que já tinha passado pelo primeiro acesso derrubava a senha desse
  // outro sem avisar. Agora o provisionamento automático (criação/edição)
  // bloqueia e devolve pro cliente decidir, em vez de sobrescrever direto.
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "admin-conflito@sensei.app", "SenhaFixtureAdmin1");
  const adminUid = auth.currentUser.uid;
  await createUserWithEmailAndPassword(auth, "5521970000004@sensei.app", "SenhaPropriaJaDefinida1");
  const uidExistente = auth.currentUser.uid;

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("usuariosFirebase/uid-admin").delete();
    await fs.doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/existente-1").set({
      nome: "Existente 1", perfil: 3, ativo: true,
      telefone: "(21) 97000-0004", telefone_digits: "21970000004",
      firebaseUid: uidExistente,
    });
    // Já concluiu o primeiro acesso — tem senha própria definida.
    await fs.doc(`usuariosFirebase/${uidExistente}`).set({
      schemaVersion: 2,
      must_change_password: false,
      profile_refs: [
        { key: "academy-a|usuarios|existente-1", academiaId: "academy-a", colecao: "usuarios", usuarioId: "existente-1", perfil_nome: "Aluno", nome: "Existente 1" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/novo-mesmo-telefone").set({
      nome: "Novo Mesmo Telefone", perfil: 3, ativo: true,
      telefone: "(21) 97000-0004", telefone_digits: "21970000004",
    });
  });

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-conflito@sensei.app", "SenhaFixtureAdmin1");

  const resetar = httpsCallable(getFunctions(app), "adminResetPassword");
  await assert.rejects(
    () => resetar({
      academiaId: "academy-a", colecao: "usuarios", usuarioId: "novo-mesmo-telefone", motivo: "provisao_criacao",
    }),
    (error) => {
      assert.equal(error.code, "functions/failed-precondition");
      assert.equal(error.details?.code, "senha_ja_definida");
      return true;
    },
  );

  // A senha de quem já tinha definido a própria continua valendo.
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "5521970000004@sensei.app", "SenhaPropriaJaDefinida1");
});

test("provisão com apenasVincular não mexe na senha existente, só vincula o novo perfil", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "admin-vincular@sensei.app", "SenhaFixtureAdmin1");
  const adminUid = auth.currentUser.uid;
  await createUserWithEmailAndPassword(auth, "5521970000005@sensei.app", "SenhaPropriaJaDefinida2");
  const uidExistente = auth.currentUser.uid;

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("usuariosFirebase/uid-admin").delete();
    await fs.doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/existente-2").set({
      nome: "Existente 2", perfil: 3, ativo: true,
      telefone: "(21) 97000-0005", telefone_digits: "21970000005",
      firebaseUid: uidExistente,
    });
    await fs.doc(`usuariosFirebase/${uidExistente}`).set({
      schemaVersion: 2,
      must_change_password: false,
      profile_refs: [
        { key: "academy-a|usuarios|existente-2", academiaId: "academy-a", colecao: "usuarios", usuarioId: "existente-2", perfil_nome: "Aluno", nome: "Existente 2" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/novo-vinculado").set({
      nome: "Novo Vinculado", perfil: 3, ativo: true,
      telefone: "(21) 97000-0005", telefone_digits: "21970000005",
    });
  });

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-vincular@sensei.app", "SenhaFixtureAdmin1");

  const resetar = httpsCallable(getFunctions(app), "adminResetPassword");
  const resultado = await resetar({
    academiaId: "academy-a", colecao: "usuarios", usuarioId: "novo-vinculado",
    motivo: "provisao_criacao", apenasVincular: true,
  });
  assert.equal(resultado.data.vinculadoSemSenha, true);
  assert.equal(resultado.data.temporaryPassword, "");

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const doc = await ctx.firestore().doc("academias/academy-a/usuarios/novo-vinculado").get();
    assert.equal(doc.data().firebaseUid, uidExistente);
    // A flag de troca obrigatória não foi mexida.
    const acc = await ctx.firestore().doc(`usuariosFirebase/${uidExistente}`).get();
    assert.equal(acc.data().must_change_password, false);
  });

  // A senha antiga continua valendo — nada foi sobrescrito.
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "5521970000005@sensei.app", "SenhaPropriaJaDefinida2");
});

test("provisão com confirmarSobrescrita segue sobrescrevendo mesmo com senha já definida", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "admin-sobrescrever@sensei.app", "SenhaFixtureAdmin1");
  const adminUid = auth.currentUser.uid;
  await createUserWithEmailAndPassword(auth, "5521970000006@sensei.app", "SenhaPropriaJaDefinida3");
  const uidExistente = auth.currentUser.uid;

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("usuariosFirebase/uid-admin").delete();
    await fs.doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/existente-3").set({
      nome: "Existente 3", perfil: 3, ativo: true,
      telefone: "(21) 97000-0006", telefone_digits: "21970000006",
      firebaseUid: uidExistente,
    });
    await fs.doc(`usuariosFirebase/${uidExistente}`).set({
      schemaVersion: 2,
      must_change_password: false,
      profile_refs: [
        { key: "academy-a|usuarios|existente-3", academiaId: "academy-a", colecao: "usuarios", usuarioId: "existente-3", perfil_nome: "Aluno", nome: "Existente 3" },
      ],
    });
    await fs.doc("academias/academy-a/usuarios/novo-sobrescreve").set({
      nome: "Novo Sobrescreve", perfil: 3, ativo: true,
      telefone: "(21) 97000-0006", telefone_digits: "21970000006",
    });
  });

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-sobrescrever@sensei.app", "SenhaFixtureAdmin1");

  const resetar = httpsCallable(getFunctions(app), "adminResetPassword");
  const resultado = await resetar({
    academiaId: "academy-a", colecao: "usuarios", usuarioId: "novo-sobrescreve",
    motivo: "provisao_criacao", confirmarSobrescrita: true,
  });
  assert.equal(resultado.data.vinculadoSemSenha, false);
  assert.ok(resultado.data.temporaryPassword.length >= 6);

  // A senha antiga deixou de valer; a nova sim.
  await signOut(auth);
  await assert.rejects(() => signInWithEmailAndPassword(auth, "5521970000006@sensei.app", "SenhaPropriaJaDefinida3"));
  await signInWithEmailAndPassword(auth, "5521970000006@sensei.app", resultado.data.temporaryPassword);
});

test("secretaria sem a permissão granular não pode redefinir senha", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx, { secretariaPodeRedefinir: false }));

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "secretaria-a@sensei.app", "SenhaFixtureSec1");
  const secUid = auth.currentUser.uid;
  await environment.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc("usuariosFirebase/uid-secretaria").delete();
    await ctx.firestore().doc(`usuariosFirebase/${secUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|secretaria-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "secretaria-a", perfil_nome: "Secretaria", nome: "Secretaria A" },
      ],
    });
  });

  const functions = getFunctions(app);
  const resetar = httpsCallable(functions, "adminResetPassword");
  await assert.rejects(
    () => resetar({ academiaId: "academy-a", colecao: "usuarios", usuarioId: "aluno-a" }),
    (error) => {
      assert.equal(error.code, "functions/permission-denied");
      return true;
    },
  );
});

test("requestPasswordReset: sem sessão, cria uma solicitação pro sino da academia", async () => {
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("academias/academy-a").set({ nome: "Academia A" });
    await fs.doc("academias/academy-a/usuarios/aluno-solicitante").set({
      nome: "Aluno Solicitante",
      perfil: 3,
      ativo: true,
      telefone: "(21) 97000-0008",
      telefone_digits: "21970000009",
    });
  });

  await signOut(getAuth(app));
  const solicitar = httpsCallable(getFunctions(app), "requestPasswordReset");
  const resultado = await solicitar({ identifier: "21970000009" });
  assert.equal(resultado.data.ok, true);

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const notif = await ctx
      .firestore()
      .doc("academias/academy-a/notificacoes/senha_21970000009_" + new Date().toISOString().slice(0, 10))
      .get();
    assert.equal(notif.exists, true);
    assert.equal(notif.data().tipo, "solicitacao_senha");
    assert.equal(notif.data().usuario_id, "aluno-solicitante");
    assert.equal(notif.data().mensagem, "Aluno Solicitante pediu para redefinir a senha de acesso ao app.");
    assert.equal(notif.data().lida, false);
  });
});

test("requestPasswordReset: identificador sem cadastro nenhum não quebra e não vaza nada", async () => {
  await signOut(getAuth(app));
  const solicitar = httpsCallable(getFunctions(app), "requestPasswordReset");
  const resultado = await solicitar({ identifier: "21999999999" });
  assert.equal(resultado.data.ok, true);
});

test("requestPasswordReset: chamar duas vezes no mesmo dia não duplica nem reabre a notificação", async () => {
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("academias/academy-a").set({ nome: "Academia A" });
    await fs.doc("academias/academy-a/usuarios/aluno-repete").set({
      nome: "Aluno Repete",
      perfil: 3,
      ativo: true,
      telefone: "(21) 97000-0010",
      telefone_digits: "21970000010",
    });
  });

  await signOut(getAuth(app));
  const solicitar = httpsCallable(getFunctions(app), "requestPasswordReset");
  await solicitar({ identifier: "21970000010" });

  const hojeStr = new Date().toISOString().slice(0, 10);
  await environment.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore()
      .doc(`academias/academy-a/notificacoes/senha_21970000010_${hojeStr}`)
      .update({ lida: true });
  });

  await solicitar({ identifier: "21970000010" });

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const notif = await ctx.firestore()
      .doc(`academias/academy-a/notificacoes/senha_21970000010_${hojeStr}`)
      .get();
    // Continua "lida": a segunda chamada não reabriu a notificação.
    assert.equal(notif.data().lida, true);
  });
});

test("requestPasswordReset: telefone compartilhado por vários alunos vira UMA notificação combinada", async () => {
  // Bug reportado: 3 irmãos com o mesmo telefone geravam 3 notificações
  // separadas na academia. Agora vira uma só, com os nomes combinados.
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("academias/academy-a").set({ nome: "Academia A" });
    await fs.doc("academias/academy-a/usuarios/irmao-a").set({
      nome: "Júlia Muniz", perfil: 3, ativo: true,
      telefone: "(29) 99990-0089", telefone_digits: "29999900089",
    });
    await fs.doc("academias/academy-a/usuarios/irmao-b").set({
      nome: "Fernando Alonso", perfil: 3, ativo: true,
      telefone: "(29) 99990-0089", telefone_digits: "29999900089",
    });
    await fs.doc("academias/academy-a/usuarios/irmao-c").set({
      nome: "Henrique Muniz", perfil: 3, ativo: true,
      telefone: "(29) 99990-0089", telefone_digits: "29999900089",
    });
  });

  await signOut(getAuth(app));
  const solicitar = httpsCallable(getFunctions(app), "requestPasswordReset");
  await solicitar({ identifier: "29999900089" });

  const hojeStr = new Date().toISOString().slice(0, 10);
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const col = await ctx.firestore().collection("academias/academy-a/notificacoes").get();
    const solicitacoes = col.docs.filter((d) => d.data().tipo === "solicitacao_senha");
    assert.equal(solicitacoes.length, 1);

    const notif = await ctx.firestore()
      .doc(`academias/academy-a/notificacoes/senha_29999900089_${hojeStr}`)
      .get();
    assert.equal(notif.exists, true);
    assert.equal(notif.data().usuario_id, undefined);
    assert.deepEqual(
      [...notif.data().usuario_ids].sort(),
      ["irmao-a", "irmao-b", "irmao-c"].sort(),
    );
    assert.equal(
      notif.data().mensagem,
      "Os alunos Júlia Muniz, Fernando Alonso e Henrique Muniz pediram para redefinir a senha de acesso ao app.",
    );
  });
});

// ── Troca de telefone de aluno que já tem acesso ao app ──────────────────────
// Bug real: editar o telefone na ficha não movia a conta Auth (e-mail sintético
// <telefone>@sensei.app), então o aluno só entrava com o número ANTIGO.

async function prepararAdminParaTrocaTelefone(emailAdmin) {
  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, emailAdmin, "SenhaFixtureAdmin1");
  const adminUid = auth.currentUser.uid;
  await environment.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
  });
  return auth;
}

async function criarContaAluno(auth, { email, senha, usuarioId, nome, telefone, phoneCanonical, refsExtras = [] }) {
  await createUserWithEmailAndPassword(auth, email, senha);
  const uid = auth.currentUser.uid;
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc(`academias/academy-a/usuarios/${usuarioId}`).set({
      nome, perfil: 3, ativo: true, telefone, firebaseUid: uid,
      acesso_senha_temporaria: "SenhaDaContaAntiga",
    });
    await fs.doc(`usuariosFirebase/${uid}`).set({
      schemaVersion: 2,
      phone_canonical: phoneCanonical,
      profile_refs: [
        { key: `academy-a|usuarios|${usuarioId}`, academiaId: "academy-a", colecao: "usuarios", usuarioId, perfil_nome: "Aluno", nome },
        ...refsExtras,
      ],
    });
  });
  return uid;
}

test("troca de telefone: conta sem outro dono acompanha a ficha, e o login passa a ser o número novo", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));
  const auth = await prepararAdminParaTrocaTelefone("admin-tel-1@sensei.app");
  // Conta criada com o número errado (…0999); a ficha já foi corrigida para …1111.
  const uid = await criarContaAluno(auth, {
    email: "5521970000999@sensei.app", senha: "SenhaAluno1", usuarioId: "aluno-tel-1",
    nome: "Aluno Tel 1", telefone: "(21) 97000-1111", phoneCanonical: "+5521970000999",
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-tel-1@sensei.app", "SenhaFixtureAdmin1");

  const chamar = httpsCallable(getFunctions(app), "atualizarTelefoneAcessoAluno");
  const base = { academiaId: "academy-a", usuarioId: "aluno-tel-1", telefone: "(21) 97000-1111" };

  const verificacao = await chamar({ ...base, modo: "verificar" });
  assert.equal(verificacao.data.status, "livre");

  const resultado = await chamar({ ...base, modo: "aplicar" });
  assert.equal(resultado.data.status, "atualizado");

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const conta = await ctx.firestore().doc(`usuariosFirebase/${uid}`).get();
    assert.equal(conta.data().phone_canonical, "+5521970001111");
    const auditoria = await ctx.firestore().collection("academias/academy-a/auditoria").get();
    assert.ok(auditoria.docs.some((d) => d.data().tipo === "troca_telefone_acesso"));
  });

  // Mesma senha do aluno, agora com o número novo; o antigo deixa de entrar.
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "5521970001111@sensei.app", "SenhaAluno1");
  await signOut(auth);
  await assert.rejects(signInWithEmailAndPassword(auth, "5521970000999@sensei.app", "SenhaAluno1"));

  // Já alinhado: nova chamada não tem mais o que fazer.
  await signInWithEmailAndPassword(auth, "admin-tel-1@sensei.app", "SenhaFixtureAdmin1");
  const denovo = await chamar({ ...base, modo: "verificar" });
  assert.equal(denovo.data.status, "sem_mudanca");
});

test("troca de telefone: conta compartilhada com outro perfil não é movida (derrubaria o login do irmão)", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));
  const auth = await prepararAdminParaTrocaTelefone("admin-tel-2@sensei.app");
  await criarContaAluno(auth, {
    email: "5521970000888@sensei.app", senha: "SenhaAluno2", usuarioId: "aluno-tel-2",
    nome: "Aluno Tel 2", telefone: "(21) 97000-3333", phoneCanonical: "+5521970000888",
    refsExtras: [
      { key: "academy-a|usuarios|irmao-tel-2", academiaId: "academy-a", colecao: "usuarios", usuarioId: "irmao-tel-2", perfil_nome: "Aluno", nome: "Irmão" },
    ],
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-tel-2@sensei.app", "SenhaFixtureAdmin1");

  const chamar = httpsCallable(getFunctions(app), "atualizarTelefoneAcessoAluno");
  const base = { academiaId: "academy-a", usuarioId: "aluno-tel-2", telefone: "(21) 97000-3333" };

  assert.equal((await chamar({ ...base, modo: "verificar" })).data.status, "compartilhada");
  await assert.rejects(chamar({ ...base, modo: "aplicar" }));

  // O login do irmão continua intacto.
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "5521970000888@sensei.app", "SenhaAluno2");
});

test("troca de telefone: número novo já é de outra conta -> conflito; vincular move o aluno para ela sem mexer na senha", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));
  const auth = await prepararAdminParaTrocaTelefone("admin-tel-3@sensei.app");

  // Conta do responsável, já usada por um irmão, com senha própria.
  const uidResponsavel = await criarContaAluno(auth, {
    email: "5521970002222@sensei.app", senha: "SenhaDoResponsavel1", usuarioId: "irmao-tel-3",
    nome: "Irmão", telefone: "(21) 97000-2222", phoneCanonical: "+5521970002222",
  });
  // Aluno cadastrado com o número errado; a ficha já foi corrigida para …2222.
  const uidAntiga = await criarContaAluno(auth, {
    email: "5521970002999@sensei.app", senha: "SenhaAluno3", usuarioId: "aluno-tel-3",
    nome: "Aluno Tel 3", telefone: "(21) 97000-2222", phoneCanonical: "+5521970002999",
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-tel-3@sensei.app", "SenhaFixtureAdmin1");

  const chamar = httpsCallable(getFunctions(app), "atualizarTelefoneAcessoAluno");
  const base = { academiaId: "academy-a", usuarioId: "aluno-tel-3", telefone: "(21) 97000-2222" };

  const verificacao = await chamar({ ...base, modo: "verificar" });
  assert.equal(verificacao.data.status, "conflito");
  assert.equal(verificacao.data.contas, 1);
  // "aplicar" não pode passar por cima de outra conta.
  await assert.rejects(chamar({ ...base, modo: "aplicar" }));

  const resultado = await chamar({ ...base, modo: "vincular" });
  assert.equal(resultado.data.status, "vinculado");

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    const ficha = (await fs.doc("academias/academy-a/usuarios/aluno-tel-3").get()).data();
    assert.equal(ficha.firebaseUid, uidResponsavel, "aluno passa a usar a conta do número novo");
    assert.equal(ficha.acesso_senha_temporaria, undefined, "senha temporária da conta antiga some da ficha");

    const antiga = (await fs.doc(`usuariosFirebase/${uidAntiga}`).get()).data();
    assert.ok(!antiga.profile_refs.some((r) => r.usuarioId === "aluno-tel-3"), "conta antiga não aponta mais pra ele");

    const nova = (await fs.doc(`usuariosFirebase/${uidResponsavel}`).get()).data();
    const ids = nova.profile_refs.map((r) => r.usuarioId).sort();
    assert.deepEqual(ids, ["aluno-tel-3", "irmao-tel-3"]);
  });

  // A senha do responsável não foi tocada.
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "5521970002222@sensei.app", "SenhaDoResponsavel1");
});

test("telefone removido da ficha: login cai pro e-mail real, número antigo deixa de entrar", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));
  const auth = await prepararAdminParaTrocaTelefone("admin-tel-5@sensei.app");
  const uid = await criarContaAluno(auth, {
    email: "5521970006666@sensei.app", senha: "SenhaAluno5", usuarioId: "aluno-tel-5",
    nome: "Aluno Tel 5", telefone: "(21) 97000-6666", phoneCanonical: "+5521970006666",
  });
  await environment.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc("academias/academy-a/usuarios/aluno-tel-5").update({
      email: "aluno.tel5@gmail.com",
      // Telefone removido numa edição — a ficha fica só com o e-mail.
      telefone: "",
    });
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-tel-5@sensei.app", "SenhaFixtureAdmin1");

  const chamar = httpsCallable(getFunctions(app), "atualizarTelefoneAcessoAluno");
  const base = { academiaId: "academy-a", usuarioId: "aluno-tel-5", telefone: "" };

  const verificacao = await chamar({ ...base, modo: "verificar" });
  assert.equal(verificacao.data.status, "livre");

  const resultado = await chamar({ ...base, modo: "aplicar" });
  assert.equal(resultado.data.status, "atualizado");

  await environment.withSecurityRulesDisabled(async (ctx) => {
    const conta = await ctx.firestore().doc(`usuariosFirebase/${uid}`).get();
    assert.equal(conta.data().phone_canonical, undefined, "telefone sai da conta quando ela passa a ser por e-mail");
    assert.equal(conta.data().email, "aluno.tel5@gmail.com");
  });

  // E-mail real agora entra; o telefone removido deixa de funcionar.
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "aluno.tel5@gmail.com", "SenhaAluno5");
  await signOut(auth);
  await assert.rejects(signInWithEmailAndPassword(auth, "5521970006666@sensei.app", "SenhaAluno5"));
});

test("telefone removido e depois trocado por outro: login passa a aceitar só o número novo", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));
  const auth = await prepararAdminParaTrocaTelefone("admin-tel-6@sensei.app");
  await criarContaAluno(auth, {
    email: "5521970007777@sensei.app", senha: "SenhaAluno6", usuarioId: "aluno-tel-6",
    nome: "Aluno Tel 6", telefone: "(21) 97000-7777", phoneCanonical: "+5521970007777",
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-tel-6@sensei.app", "SenhaFixtureAdmin1");

  const chamar = httpsCallable(getFunctions(app), "atualizarTelefoneAcessoAluno");

  // Passo 1: a edição remove o telefone, sem e-mail cadastrado — não há pra
  // onde mover o login, a conta antiga fica como está (nada quebra aqui).
  await environment.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc("academias/academy-a/usuarios/aluno-tel-6").update({ telefone: "" });
  });
  const semIdentificador = await chamar({ academiaId: "academy-a", usuarioId: "aluno-tel-6", telefone: "", modo: "verificar" });
  assert.equal(semIdentificador.data.status, "sem_identificador");

  // Passo 2: a edição seguinte troca pra um número totalmente novo.
  await environment.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc("academias/academy-a/usuarios/aluno-tel-6").update({ telefone: "(11) 98888-5555" });
  });
  const base = { academiaId: "academy-a", usuarioId: "aluno-tel-6", telefone: "(11) 98888-5555" };
  assert.equal((await chamar({ ...base, modo: "verificar" })).data.status, "livre");
  assert.equal((await chamar({ ...base, modo: "aplicar" })).data.status, "atualizado");

  await signOut(auth);
  await signInWithEmailAndPassword(auth, "5511988885555@sensei.app", "SenhaAluno6");
  await signOut(auth);
  await assert.rejects(signInWithEmailAndPassword(auth, "5521970007777@sensei.app", "SenhaAluno6"));
});

test("telefoneEmOutraAcademia: detecta telefone de aluno já cadastrado em academia diferente", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("academias/academy-a/usuarios/aluno-a").update({
      telefone: "(19) 99999-9999",
      telefone_digits: "19999999999",
    });
    // Mesmo telefone reaproveitado numa SEGUNDA academia — cenário real:
    // número de teste compartilhado entre academias diferentes.
    await fs.doc("academias/academy-b").set({ nome: "Academia B" });
    await fs.doc("academias/academy-b/usuarios/aluno-b").set({
      nome: "Aluno B",
      perfil: 3,
      ativo: true,
      telefone: "(19) 99999-9999",
      telefone_digits: "19999999999",
    });
  });

  const auth = getAuth(app);
  await createUserWithEmailAndPassword(auth, "admin-tel-outra@sensei.app", "SenhaFixtureAdmin1");
  const adminUid = auth.currentUser.uid;
  await environment.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc(`usuariosFirebase/${adminUid}`).set({
      schemaVersion: 2,
      profile_refs: [
        { key: "academy-a|funcionarios|admin-a", academiaId: "academy-a", colecao: "funcionarios", usuarioId: "admin-a", perfil_nome: "Admin", nome: "Admin A" },
      ],
    });
  });

  const chamar = httpsCallable(getFunctions(app), "telefoneEmOutraAcademia");

  // Telefone só dentro da própria academia: não bloqueia.
  const semConflito = await chamar({ academiaId: "academy-a", telefone: "(31) 98888-0000" });
  assert.equal(semConflito.data.emOutraAcademia, false);

  // Telefone que também existe na academy-b: bloqueia.
  const comConflito = await chamar({ academiaId: "academy-a", telefone: "(19) 99999-9999" });
  assert.equal(comConflito.data.emOutraAcademia, true);
});

test("troca de telefone: número novo já pertence a aluno de OUTRA academia -> bloqueia, nunca oferece vincular", async () => {
  await environment.withSecurityRulesDisabled((ctx) => seed(ctx));
  const auth = await prepararAdminParaTrocaTelefone("admin-tel-outra-2@sensei.app");

  // Conta de uma SEGUNDA academia já responde pelo número novo (cenário real:
  // typo de 1 dígito juntaria o login deste aluno com o de um estranho).
  await createUserWithEmailAndPassword(auth, "5521970005555@sensei.app", "SenhaOutraAcademia1");
  const uidOutraAcademia = auth.currentUser.uid;
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await fs.doc("academias/academy-b").set({
      nome: "Academia B", email: "contato@academiab.com", telefone: "(21) 90000-0000",
    });
    await fs.doc("academias/academy-b/usuarios/aluno-b-tel").set({
      nome: "Aluno B", perfil: 3, ativo: true, telefone: "(21) 97000-5555", firebaseUid: uidOutraAcademia,
    });
    await fs.doc(`usuariosFirebase/${uidOutraAcademia}`).set({
      schemaVersion: 2,
      phone_canonical: "+5521970005555",
      profile_refs: [
        { key: "academy-b|usuarios|aluno-b-tel", academiaId: "academy-b", colecao: "usuarios", usuarioId: "aluno-b-tel", perfil_nome: "Aluno", nome: "Aluno B" },
      ],
    });
  });
  await signOut(auth);

  // Aluno da academy-a, cadastrado com número errado; ficha corrigida para o
  // mesmo número que já é da aluno-b-tel (academy-b).
  const uidAntiga = await criarContaAluno(auth, {
    email: "5521970005999@sensei.app", senha: "SenhaAluno4", usuarioId: "aluno-tel-4",
    nome: "Aluno Tel 4", telefone: "(21) 97000-5555", phoneCanonical: "+5521970005999",
  });
  await signOut(auth);
  await signInWithEmailAndPassword(auth, "admin-tel-outra-2@sensei.app", "SenhaFixtureAdmin1");

  const chamar = httpsCallable(getFunctions(app), "atualizarTelefoneAcessoAluno");
  const base = { academiaId: "academy-a", usuarioId: "aluno-tel-4", telefone: "(21) 97000-5555" };

  const verificacao = await chamar({ ...base, modo: "verificar" });
  assert.equal(verificacao.data.status, "outra_academia");
  assert.equal(verificacao.data.academiaNome, "Academia B");

  // Nem "aplicar" nem "vincular" podem prosseguir.
  await assert.rejects(chamar({ ...base, modo: "aplicar" }));
  await assert.rejects(chamar({ ...base, modo: "vincular" }));

  // Nada mudou: a conta antiga continua intacta, e a de outra academia também.
  await environment.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    const ficha = (await fs.doc("academias/academy-a/usuarios/aluno-tel-4").get()).data();
    assert.equal(ficha.firebaseUid, uidAntiga);
    const outra = (await fs.doc(`usuariosFirebase/${uidOutraAcademia}`).get()).data();
    assert.ok(!outra.profile_refs.some((r) => r.usuarioId === "aluno-tel-4"));
  });
});
