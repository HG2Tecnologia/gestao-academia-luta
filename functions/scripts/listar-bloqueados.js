#!/usr/bin/env node
"use strict";

/**
 * Quem seria bloqueado se a chave fosse ligada hoje. SOMENTE LEITURA: get() em
 * config/geral e nas academias, e count() de alunos. Só imprime na tela.
 *
 * Uso (a chave de leitura fica fora do repositório):
 *   node listar-bloqueados.js --credencial "C:\caminho\chave.json"
 */

const fs = require("node:fs");
const path = require("node:path");
const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { avaliarAcesso, diasDeTrial, paraData } = require("../domain/acesso-academia");

const PROJETO = "sensei-manager-d64c0";

function carregarCredencial() {
  const i = process.argv.indexOf("--credencial");
  const caminho = i >= 0 ? process.argv[i + 1] : "";
  if (!caminho) throw new Error('Informe a chave: --credencial "C:\\caminho\\chave.json"');
  const relativo = path.relative(path.resolve(__dirname, "..", ".."), path.resolve(caminho));
  if (!relativo.startsWith("..") && !path.isAbsolute(relativo)) {
    throw new Error("A chave está dentro do repositório. Mova para fora antes de continuar.");
  }
  const chave = JSON.parse(fs.readFileSync(caminho, "utf8"));
  if (chave.project_id !== PROJETO || !String(chave.client_email).startsWith("relatorios-leitura@")) {
    throw new Error(`Use a conta somente leitura do projeto ${PROJETO}.`);
  }
  return chave;
}

async function main() {
  const db = getFirestore(initializeApp({ credential: cert(carregarCredencial()), projectId: PROJETO }));
  const trialDias = diasDeTrial((await db.doc("config/geral").get()).data());
  const academias = await db.collection("academias")
    .select("nome", "criado_em", "plano_tipo", "plano_status", "plano_expiracao").get();

  const motivos = {};
  const bloqueadas = [];
  for (const doc of academias.docs) {
    const a = doc.data();
    const { liberado, motivo } = avaliarAcesso(a, { trialDias });
    motivos[motivo] = (motivos[motivo] || 0) + 1;
    if (liberado) continue;
    const alunos = (await doc.ref.collection("usuarios").where("perfil", "==", 3).count().get()).data().count;
    bloqueadas.push({
      academia: a.nome,
      cadastro: paraData(a.criado_em).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }),
      alunos,
    });
  }

  console.table(bloqueadas.sort((x, y) => y.alunos - x.alunos));
  console.log(`Academias: ${academias.size} | teste de ${trialDias} dias`);
  console.log("Por motivo:", motivos);
  console.log(`Seriam bloqueadas: ${bloqueadas.length}, com ${bloqueadas.reduce((s, b) => s + b.alunos, 0)} alunos.`);
}

main().catch((e) => {
  console.error(`Falha: ${e.message}`);
  process.exitCode = 1;
});
