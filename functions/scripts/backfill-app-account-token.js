#!/usr/bin/env node
"use strict";

/**
 * Grava `app_account_token` em toda academia que ainda não tem — campo
 * puramente derivado do próprio academiaId (UUID v5, ver
 * `academiaAppAccountToken` em ../iap-functions.js e
 * mobile/lib/core/app_account_token.dart), usado pelo webhook da loja como
 * rede de segurança pra achar a academia numa primeira compra cuja chamada
 * do app pro backend nunca completou.
 *
 * Academias criadas a partir desta correção já nascem com o campo
 * (cadastro_screen.dart); este script só cobre as que já existiam antes.
 * Idempotente: só grava em quem ainda não tem.
 *
 * Uso (rodar de dentro de functions/):
 *   node scripts/backfill-app-account-token.js            # dry-run
 *   node scripts/backfill-app-account-token.js --aplicar  # grava
 */

const fs = require("node:fs");
const path = require("node:path");
const admin = require("firebase-admin");

const projectId = process.env.GCLOUD_PROJECT || "sensei-manager-d64c0";
const serviceAccountPath = path.join(__dirname, "serviceAccount.json");
const credential = fs.existsSync(serviceAccountPath)
  ? admin.credential.cert(require(serviceAccountPath))
  : admin.credential.applicationDefault();

// `iap-functions.js` chama `admin.firestore()` no escopo do módulo — precisa
// o app já inicializado ANTES do require (mesmo motivo do comentário em
// test/iap-functions.test.js).
admin.initializeApp({ credential, projectId });

const { _internal } = require("../iap-functions");
const { academiaAppAccountToken } = _internal;
const db = admin.firestore();
const aplicar = process.argv.includes("--aplicar");

async function main() {
  console.log(`Projeto: ${projectId} — ${aplicar ? "APLICANDO" : "dry-run (use --aplicar pra gravar)"}`);

  const snap = await db.collection("academias").get();
  let batch = db.batch();
  let opsNoBatch = 0;
  let semToken = 0;
  let jaTinha = 0;

  for (const doc of snap.docs) {
    if (doc.data().app_account_token) {
      jaTinha++;
      continue;
    }
    semToken++;
    if (aplicar) {
      batch.set(doc.ref, { app_account_token: academiaAppAccountToken(doc.id) }, { merge: true });
      opsNoBatch++;
      if (opsNoBatch >= 400) {
        await batch.commit();
        batch = db.batch();
        opsNoBatch = 0;
      }
    }
  }
  if (aplicar && opsNoBatch > 0) await batch.commit();

  console.log(`Academias já com app_account_token: ${jaTinha}`);
  console.log(`Academias ${aplicar ? "atualizadas" : "que seriam atualizadas"}: ${semToken}`);
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
