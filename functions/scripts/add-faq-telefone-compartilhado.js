#!/usr/bin/env node
"use strict";

/**
 * Adiciona, pontualmente, o item de FAQ sobre mesmo telefone/e-mail em mais
 * de um cadastro de aluno (ex: irmãos) — item novo, decidido depois da carga
 * inicial feita por seed-faq-avisos.js. Não repete aquele script (que não é
 * idempotente: re-rodar duplicaria todos os itens já criados).
 *
 * Credenciais: mesmo arquivo usado por seed-faq-avisos.js
 *   (functions/scripts/serviceAccount.json, fora do repositório).
 *
 * Uso (rodar de dentro de functions/):
 *   node scripts/add-faq-telefone-compartilhado.js            # dry-run
 *   node scripts/add-faq-telefone-compartilhado.js --aplicar  # grava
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

const ITEM = {
  ativo: true,
  categoria: "Alunos",
  categoria_icone: "alunos",
  categoria_ordem: 1,
  ordem: 5,
  pergunta:
    "Posso usar o mesmo telefone/e-mail em mais de um cadastro de aluno (ex: irmãos)?",
  texto:
    "Sim. Você pode cadastrar o mesmo telefone ou e-mail em mais de um aluno — é o caso comum de uma mãe com dois filhos menores de idade, por exemplo.\n" +
    "Nesse caso, ao fazer login, a pessoa entra normalmente com aquele telefone/e-mail e uma senha só.\n" +
    "Dentro do app, ela encontra um seletor de perfil que lista todos os cadastros vinculados àquele contato (ex: os dois filhos) e pode trocar entre eles sem precisar deslogar.\n" +
    "Isso vale pra qualquer vínculo com mais de um perfil no mesmo contato — não só pais e filhos, mas também, por exemplo, um professor que também é aluno em outra modalidade.",
};

async function main() {
  console.log(
    `Projeto: ${projectId} — ${aplicar ? "APLICANDO" : "dry-run (use --aplicar pra gravar)"}`
  );
  console.log(JSON.stringify(ITEM, null, 2));
  if (aplicar) {
    const ref = db.collection("faq_itens").doc();
    await ref.set({
      ...ITEM,
      atualizado_em: admin.firestore.FieldValue.serverTimestamp(),
    });
    console.log(`Criado: faq_itens/${ref.id}`);
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
