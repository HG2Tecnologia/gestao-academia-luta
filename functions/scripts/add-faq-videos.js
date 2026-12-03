#!/usr/bin/env node
"use strict";

/**
 * Adiciona video_url aos itens de FAQ já existentes em produção, pontualmente
 * (não é idempotente em massa como seed-faq-avisos.js — aqui é update() por
 * id, então rodar de novo só reaplica os mesmos valores, sem duplicar nada).
 *
 * Uso (rodar de dentro de functions/):
 *   node scripts/add-faq-videos.js            # dry-run
 *   node scripts/add-faq-videos.js --aplicar  # grava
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

const VIDEOS = [
  { id: "4yg2MSEkB5G0yd0wEYxB", pergunta: "Como graduar um aluno (trocar de faixa)", video_url: "https://youtube.com/shorts/r8P2n28G_IU" },
  { id: "NYuyAEKux9nNuBuhnEk0", pergunta: "Como criar uma modalidade (Jiu-Jitsu, Muay Thai, etc.)", video_url: "https://youtube.com/shorts/X7a0yPtTcT8" },
  { id: "JJkuBFFXFvRE94ojmoh1", pergunta: "Como criar a estrutura de faixas de uma modalidade", video_url: "https://youtube.com/shorts/X7a0yPtTcT8" },
  { id: "fBCDwZ4LwLawFHkrF0jK", pergunta: "Como criar uma turma", video_url: "https://youtube.com/shorts/sfmdM8-7H68" },
  { id: "iDGxJoTTtlyeaQzUJYQY", pergunta: "Como fazer chamada por reconhecimento facial (foto)", video_url: "https://youtube.com/shorts/CLnIF9a9RwU" },
  { id: "5HpUUuYbtLii5dJJSM0z", pergunta: "Como gerar/reenviar a senha de acesso ao app do aluno", video_url: "https://youtube.com/shorts/WtIW3ispQXM" },
  { id: "TamJScr5UATvYqfnwE8W", pergunta: "Posso usar o mesmo telefone/e-mail em mais de um cadastro de aluno (ex: irmãos)?", video_url: "https://youtube.com/shorts/JpcsyUkQ7DE" },
  { id: "tBep0lOjm4f5SnkoUThP", pergunta: "Como desativar um aluno (sem excluir o histórico)", video_url: "https://youtube.com/shorts/nlc5lp7E6Ts" },
  { id: "Fn2k3xn3O8b5bRQjlCtN", pergunta: "Como editar um aluno", video_url: "https://youtube.com/shorts/JdkVYYBTElE" },
  { id: "85toDdNSf2FGanhlIx4f", pergunta: "Como criar um aluno", video_url: "https://youtube.com/shorts/nw9O7mlwjGQ" },
];

async function main() {
  console.log(`Projeto: ${projectId} — ${aplicar ? "APLICANDO" : "dry-run (use --aplicar pra gravar)"}`);
  for (const v of VIDEOS) {
    console.log(`faq_itens/${v.id} (${v.pergunta}) -> ${v.video_url}`);
  }
  if (!aplicar) return;

  const batch = db.batch();
  for (const v of VIDEOS) {
    const ref = db.collection("faq_itens").doc(v.id);
    batch.update(ref, {
      video_url: v.video_url,
      atualizado_em: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();
  console.log(`${VIDEOS.length} itens atualizados.`);
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
