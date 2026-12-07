#!/usr/bin/env node
"use strict";

/**
 * Ativa o Pro "na mão" pra uma academia que combinou o plano direto com a
 * gente (fora da loja, pagamento recorrente via Pix/transferência) — mesmo
 * padrão de `scripts/reconciliar-assinatura.js`, que já documenta
 * plano_origem "manual"/"cortesia" como os únicos casos editados direto,
 * sem consultar loja nenhuma (`domain/subscription-access.js`:
 * ORIGENS_SEM_LOJA = ["cortesia", "manual"]).
 *
 * Sempre mostra o que faria primeiro; só grava no Firestore com --aplicar.
 *
 * Uso (rodar de dentro de functions/):
 *   node scripts/ativar-assinatura-manual.js <academiaId> <YYYY-MM-DD>            # dry-run
 *   node scripts/ativar-assinatura-manual.js <academiaId> <YYYY-MM-DD> --aplicar   # grava
 *
 * <YYYY-MM-DD> é a próxima data de vencimento (acesso vale até o fim desse
 * dia) — depois de confirmado o próximo Pix, rode de novo com a data do mês
 * seguinte pra renovar.
 */

const fs = require("node:fs");
const path = require("node:path");
const admin = require("firebase-admin");

const projectId = process.env.GCLOUD_PROJECT || "sensei-manager-d64c0";
const serviceAccountPath = path.join(__dirname, "serviceAccount.json");
const credential = fs.existsSync(serviceAccountPath)
  ? admin.credential.cert(require(serviceAccountPath))
  : admin.credential.applicationDefault();

admin.initializeApp({ credential, projectId });
const db = admin.firestore();

const academiaId = process.argv[2];
const dataVencimento = process.argv[3];
const aplicar = process.argv.includes("--aplicar");

if (!academiaId || !/^\d{4}-\d{2}-\d{2}$/.test(dataVencimento || "")) {
  console.error(
    "Uso: node scripts/ativar-assinatura-manual.js <academiaId> <YYYY-MM-DD> [--aplicar]"
  );
  process.exit(1);
}

async function main() {
  const ref = db.doc(`academias/${academiaId}`);
  const doc = await ref.get();
  if (!doc.exists) {
    console.error(`Academia ${academiaId} não encontrada.`);
    process.exit(1);
  }
  const d = doc.data();
  console.log(`Academia: ${d.nome || "(sem nome)"}  (${academiaId})`);
  console.log(
    `Estado atual: plano_tipo=${d.plano_tipo}  plano_status=${d.plano_status}  plano_origem=${d.plano_origem || "(não definido)"}`
  );

  // Fim do dia informado, no fuso de Brasília (UTC-3), pra não cortar o
  // acesso algumas horas antes da meia-noite local do cliente.
  const expiresAtIso = `${dataVencimento}T23:59:59-03:00`;
  const expiraData = new Date(expiresAtIso);
  if (Number.isNaN(expiraData.getTime())) {
    console.error(`Data de vencimento inválida: ${dataVencimento}`);
    process.exit(1);
  }

  const jaAssinou = d.plano_assinado_em != null;
  const payload = {
    plano_tipo: 1,
    plano_status: "ativo",
    plano_origem: "manual",
    plano_renovacao_automatica: false,
    plano_expiracao: expiraData.toISOString(),
    acesso_web: false,
    ...(jaAssinou ? {} : { plano_assinado_em: new Date().toISOString() }),
  };

  console.log("\nSerá gravado:");
  console.log(JSON.stringify(payload, null, 2));

  if (aplicar) {
    await ref.update(payload);
    console.log("\n✓ Aplicado — academia liberada como Pro (manual) até o fim de " + dataVencimento + ".");
  } else {
    console.log("\n(dry-run — rode de novo com --aplicar pra gravar de verdade.)");
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
