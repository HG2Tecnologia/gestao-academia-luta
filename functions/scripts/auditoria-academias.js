#!/usr/bin/env node
"use strict";

/**
 * Auditoria SOMENTE LEITURA de todas as academias cadastradas: ativa/
 * bloqueada, pagante ou não, e quantos alunos tem. Não grava nada.
 *
 * Uso (rodar de dentro de functions/):
 *   node scripts/auditoria-academias.js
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
const { avaliarAcesso, diasDeTrial, paraData } = require("../domain/acesso-academia");

async function main() {
  const trialDias = diasDeTrial((await db.doc("config/geral").get()).data());
  const snap = await db.collection("academias").get();

  const linhas = [];
  for (const doc of snap.docs) {
    const a = doc.data();
    const { liberado, motivo } = avaliarAcesso(a, { trialDias });
    const alunosAtivos = (await doc.ref.collection("usuarios").where("perfil", "==", 3).where("ativo", "==", true).count().get()).data().count;
    const alunosTotal = (await doc.ref.collection("usuarios").count().get()).data().count;
    const funcionarios = (await doc.ref.collection("funcionarios").count().get()).data().count;
    linhas.push({
      id: doc.id,
      nome: a.nome || "(sem nome)",
      liberado,
      motivo,
      planoTipo: a.plano_tipo || "-",
      planoStatus: a.plano_status || "-",
      alunosAtivos,
      alunosTotal,
      funcionarios,
      criadoEm: a.criado_em ? paraData(a.criado_em).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "-",
    });
  }

  linhas.sort((x, y) => y.alunosAtivos - x.alunosAtivos);

  console.log("=".repeat(100));
  console.log(`TOTAL DE ACADEMIAS: ${linhas.length}`);
  console.log("=".repeat(100));
  for (const l of linhas) {
    console.log(
      `${l.nome.padEnd(35)} | ${l.id.padEnd(24)} | ${l.liberado ? "ATIVA  " : "BLOQ.  "} | ` +
        `motivo=${l.motivo.padEnd(18)} | plano=${String(l.planoTipo).padEnd(10)} status=${String(l.planoStatus).padEnd(10)} | ` +
        `alunos_ativos=${l.alunosAtivos} alunos_total=${l.alunosTotal} func=${l.funcionarios} | criada=${l.criadoEm}`,
    );
  }

  const ativas = linhas.filter((l) => l.liberado);
  const pagantes = linhas.filter((l) => l.planoStatus && l.planoStatus !== "-" && l.planoTipo !== "trial" && l.planoTipo !== "-");
  const totalAlunosAtivos = linhas.reduce((s, l) => s + l.alunosAtivos, 0);
  const totalAlunosTotal = linhas.reduce((s, l) => s + l.alunosTotal, 0);

  console.log("\nResumo:");
  console.log(`  Academias cadastradas: ${linhas.length}`);
  console.log(`  Academias ATIVAS (liberadas): ${ativas.length}`);
  console.log(`  Academias BLOQUEADAS: ${linhas.length - ativas.length}`);
  console.log(`  Academias com plano pagante: ${pagantes.length}`);
  console.log(`  Total de alunos ativos (perfil=3, ativo=true): ${totalAlunosAtivos}`);
  console.log(`  Total de alunos cadastrados (todos os status): ${totalAlunosTotal}`);
}

main().catch((e) => {
  console.error(`Falha: ${e.message}`);
  process.exitCode = 1;
});
