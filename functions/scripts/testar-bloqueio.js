"use strict";
// Prepara e altera o cenário de teste do bloqueio. Fala SOMENTE com os
// emuladores locais. Uso: node scripts/testar-bloqueio.js <comando>
//   semear   cria a academia vencida, o dono e o aluno, com o bloqueio ligado
//   assinou  dá 30 dias de PRO à academia
//   perdeu   tira o PRO
//   ligar    liga config/geral.bloqueio_ativo
//   desligar desliga config/geral.bloqueio_ativo
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099";

const admin = require("firebase-admin");
admin.initializeApp({ projectId: "sensei-manager-d64c0" });
const { _internal } = require("../acesso-functions");
const db = admin.firestore();
const DIA = 24 * 60 * 60 * 1000;
const academia = db.doc("academias/vencida");

async function conta({ uid, email, colecao, usuarioId, perfil, nome }) {
  await admin.auth().createUser({ uid, email, password: "teste123" }).catch((e) => {
    if (!/already-exists/.test(e.code)) throw e;
  });
  const key = `vencida|${colecao}|${usuarioId}`;
  const ref = { key, academiaId: "vencida", colecao, usuarioId, perfil_nome: perfil, nome };
  await db.doc(`academias/vencida/${colecao}/${usuarioId}`).set({
    id: usuarioId, nome, email, ativo: true, firebaseUid: uid, firebase_uid: uid,
    perfil: colecao === "usuarios" ? 3 : perfil, perfil_nome: perfil,
  });
  await db.doc(`usuariosFirebase/${uid}`).set({
    schemaVersion: 2, uid, status: "active", primary_profile_key: key,
    profile_keys: [key], profile_refs: [ref], perfis: [ref],
    academy_ids: ["vencida"], roles_by_academy: { vencida: [perfil] },
    academiaId: "vencida", usuarioId, colecao, perfil, nome, email, email_canonical: email,
  });
}

const comandos = {
  async semear() {
    await db.doc("config/geral").set({ trial_dias: 30, bloqueio_ativo: true });
    await academia.set({
      nome: "Academia Vencida", criado_em: new Date(Date.now() - 90 * DIA), plano_tipo: 0,
    });
    await conta({ uid: "uid-dono", email: "dono@teste.com", colecao: "funcionarios",
      usuarioId: "dono", perfil: "Admin", nome: "Dono Teste" });
    await conta({ uid: "uid-aluno", email: "aluno@teste.com", colecao: "usuarios",
      usuarioId: "aluno", perfil: "Aluno", nome: "Aluno Teste" });
  },
  assinou: () => academia.update({ plano_tipo: 1, plano_expiracao: new Date(Date.now() + 30 * DIA) }),
  perdeu: () => academia.update({ plano_tipo: 0 }),
  ligar: () => db.doc("config/geral").update({ bloqueio_ativo: true }),
  desligar: () => db.doc("config/geral").update({ bloqueio_ativo: false }),
};

(async () => {
  const nome = process.argv[2];
  if (!Object.hasOwn(comandos, nome ?? "")) {
    throw new Error(`Comando inválido. Use: ${Object.keys(comandos).join(", ")}`);
  }
  await comandos[nome]();
  // Sem o emulador de funções, o recálculo é feito aqui.
  await _internal.recalcularTodas();
  const { acesso_liberado, acesso_motivo } = (await academia.get()).data();
  console.log("ok", nome, { acesso_liberado, acesso_motivo });
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
