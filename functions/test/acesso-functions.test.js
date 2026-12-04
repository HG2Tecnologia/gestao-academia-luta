"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const admin = require("firebase-admin");

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error("Rode pelo emulador: npm run test:acesso");
}
admin.initializeApp({ projectId: "sensei-manager-test" });
const { _internal } = require("../acesso-functions");

const db = admin.firestore();

test("recalcula todas, grava o acesso e não regrava o que não mudou", async () => {
  const agora = new Date();
  const velha = new Date(agora - 90 * 24 * 60 * 60 * 1000);
  await db.doc("academias/acesso-bloqueada").set({ criado_em: velha, plano_tipo: 0 });
  await db.doc("academias/acesso-paga").set({ criado_em: velha, plano_tipo: 1 });

  await _internal.recalcularTodas(agora);
  const bloqueada = (await db.doc("academias/acesso-bloqueada").get()).data();
  const paga = (await db.doc("academias/acesso-paga").get()).data();
  assert.equal(bloqueada.acesso_liberado, false);
  assert.equal(bloqueada.acesso_motivo, "sem_assinatura");
  assert.equal(paga.acesso_liberado, true);

  assert.equal((await _internal.recalcularTodas(agora)).alteradas, 0);
});
