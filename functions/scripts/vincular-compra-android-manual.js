#!/usr/bin/env node
"use strict";

/**
 * Chama a Cloud Function `vincularCompraAndroidManual` (onCall, restrita ao
 * UID do operador HG2) pra vincular uma compra Android já validada no Play
 * Console a uma academia cujo acesso foi liberado na mão (sem
 * plano_original_transaction_id salvo). Caso de uso: Maykon/Dojô Coelho,
 * dez/2026 — ver conversa com o Claude sobre o assunto.
 *
 * Roda inteiramente com credenciais locais (scripts/serviceAccount.json, o
 * mesmo Admin SDK já usado pelos outros scripts dessa pasta): mint de um
 * custom token pro próprio UID do operador, troca por ID token via Identity
 * Toolkit REST (chave de API pública do app Android, não é segredo), e só
 * então chama a function com esse ID token no Authorization header — exatamente
 * como o app faria se fosse o Admin logado chamando uma function autenticada.
 *
 * Uso (dentro de functions/):
 *   node scripts/vincular-compra-android-manual.js <academiaId> <purchaseToken> [productId]
 */

const https = require("node:https");
const admin = require("firebase-admin");
const path = require("node:path");

const sa = require(path.join(__dirname, "serviceAccount.json"));
admin.initializeApp({ credential: admin.credential.cert(sa) });

const OPERADOR_HG2_UID = "UeGG24T5KFVnWXIJEFYi5YU7Er93";
const WEB_API_KEY = "AIzaSyA9bd3DffzqOqYxiR0SHS29--YD9T_KGT8"; // chave pública do app Android (não é segredo)
const FUNCTION_URL =
  "https://us-central1-sensei-manager-d64c0.cloudfunctions.net/vincularCompraAndroidManual";

const [, , academiaId, purchaseToken, productId] = process.argv;
if (!academiaId || !purchaseToken) {
  console.error(
    "Uso: node scripts/vincular-compra-android-manual.js <academiaId> <purchaseToken> [productId]"
  );
  process.exit(1);
}

function postJson(url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = https.request(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          } catch {
            resolve({ status: res.statusCode, body: data });
          }
        });
      }
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function main() {
  const customToken = await admin.auth().createCustomToken(OPERADOR_HG2_UID);

  const troca = await postJson(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${WEB_API_KEY}`,
    { token: customToken, returnSecureToken: true }
  );
  const idToken = troca.body?.idToken;
  if (!idToken) {
    console.error("Falha ao trocar o custom token por ID token:", troca.status, troca.body);
    process.exit(1);
  }

  const chamada = await postJson(
    FUNCTION_URL,
    { data: { academiaId, purchaseToken, ...(productId ? { productId } : {}) } },
    { Authorization: `Bearer ${idToken}` }
  );

  console.log("Status HTTP:", chamada.status);
  console.log(JSON.stringify(chamada.body, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
