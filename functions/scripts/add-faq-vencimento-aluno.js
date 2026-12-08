#!/usr/bin/env node
"use strict";

/**
 * Adiciona 1 item em `faq_itens`, categoria "Financeiro" existente (ordem 3,
 * depois dos 3 itens já seedados por seed-faq-avisos.js) — explica como
 * mudar o dia de vencimento de um aluno. Idempotente pela pergunta: se já
 * existir um item com esse texto exato, não duplica.
 *
 * Uso (rodar de dentro de functions/):
 *   node scripts/add-faq-vencimento-aluno.js            # dry-run
 *   node scripts/add-faq-vencimento-aluno.js --aplicar  # grava de verdade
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
const aplicar = process.argv.includes("--aplicar");

const PERGUNTA = "Como alterar o dia de vencimento de um aluno";
const TEXTO =
  "Vá em Alunos, abra a ficha do aluno e toque em editar (ícone de lápis).\n" +
  "No campo \"Dia de vencimento (1-31)\", coloque o novo dia e salve.\n" +
  "Isso vale só pra cobranças novas geradas a partir daí — cobranças que já existem não mudam de vencimento automaticamente. Pra ajustar uma cobrança já criada, vá em Financeiro, abra a cobrança e edite a data dela ali.\n" +
  "Se sua academia usa cobrança por modalidade (planos diferentes por modalidade), o dia de vencimento é por matrícula: na ficha do aluno, vá na aba de modalidades/planos dele, edite a matrícula da modalidade e ajuste o dia ali.";

async function main() {
  console.log(`Projeto: ${projectId} — ${aplicar ? "APLICANDO" : "dry-run (use --aplicar pra gravar)"}`);

  const existente = await db
    .collection("faq_itens")
    .where("categoria", "==", "Financeiro")
    .where("pergunta", "==", PERGUNTA)
    .get();
  if (!existente.empty) {
    console.log("Já existe um item com essa pergunta — nada a fazer.");
    return;
  }

  const payload = {
    ativo: true,
    categoria: "Financeiro",
    categoria_icone: "financeiro",
    categoria_ordem: 6,
    ordem: 3,
    pergunta: PERGUNTA,
    texto: TEXTO,
    atualizado_em: admin.firestore.FieldValue.serverTimestamp(),
  };
  console.log("\nSerá adicionado:");
  console.log(JSON.stringify(payload, null, 2));

  if (aplicar) {
    await db.collection("faq_itens").add(payload);
    console.log("\n✓ Gravado.");
  } else {
    console.log("\n(dry-run — rode de novo com --aplicar pra gravar de verdade.)");
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
