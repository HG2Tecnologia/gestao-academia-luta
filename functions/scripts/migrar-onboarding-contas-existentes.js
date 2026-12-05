#!/usr/bin/env node
"use strict";

/**
 * Grandfathering do onboarding dinâmico: marca toda conta que JÁ EXISTE
 * hoje como "já concluiu o tutorial" (`onboarding_estado.concluido = true`)
 * pra ela nunca receber o tutorial automático quando a nova versão do app
 * for lançada — só quem criar conta DAQUI PRA FRENTE nasce sem o campo e
 * vê o onboarding normalmente.
 *
 * Idempotente: só grava em docs que AINDA não têm `onboarding_estado` (não
 * sobrescreve progresso de quem já testou o recurso).
 *
 * Uso (rodar de dentro de functions/):
 *   node scripts/migrar-onboarding-contas-existentes.js            # dry-run
 *   node scripts/migrar-onboarding-contas-existentes.js --aplicar  # grava
 */

const fs = require("node:fs");
const path = require("node:path");
const admin = require("firebase-admin");
const { profileRole } = require("../domain/account");

const projectId = process.env.GCLOUD_PROJECT || "sensei-manager-d64c0";
const serviceAccountPath = path.join(__dirname, "serviceAccount.json");
const credential = fs.existsSync(serviceAccountPath)
  ? admin.credential.cert(require(serviceAccountPath))
  : admin.credential.applicationDefault();

admin.initializeApp({ credential, projectId });
const db = admin.firestore();
const aplicar = process.argv.includes("--aplicar");

const PERFIL_PARA_CHAVE = {
  Admin: "admin",
  Secretaria: "secretaria",
  Professor: "professor",
  Aluno: "aluno",
};

// chave de perfil -> maior `atualizado_em` em MILISSEGUNDOS desde a época
// (não texto ISO) entre os passos ativos — mesma fórmula de `_versaoDe` em
// mobile/lib/core/onboarding_service.dart. Usar milissegundos (inteiro) em
// vez de `toISOString()` evita um bug real: `Date.toISOString()` no Node
// trunca em milissegundos, enquanto `DateTime.toIso8601String()` no Dart
// mantém microssegundos — a mesma instância de tempo gerava strings
// diferentes entre as duas linguagens, e a conta migrada nunca batia com a
// versão que o app calculava, fazendo o onboarding reaparecer pra todo
// mundo.
async function versaoAtualPorPerfil() {
  const snap = await db.collection("onboarding_passos").where("ativo", "==", true).get();
  const maisRecentePorPerfil = {};
  for (const doc of snap.docs) {
    const d = doc.data();
    const perfil = d.perfil;
    const ts = d.atualizado_em;
    if (!perfil || !ts || !ts.toDate) continue;
    const ms = ts.toDate().getTime();
    if (!maisRecentePorPerfil[perfil] || ms > maisRecentePorPerfil[perfil]) {
      maisRecentePorPerfil[perfil] = ms;
    }
  }
  return maisRecentePorPerfil;
}

async function migrarColecao(colecao, versaoPorPerfil, stats) {
  const snap = await db.collectionGroup(colecao).get();
  let batch = db.batch();
  let opsNoBatch = 0;

  for (const doc of snap.docs) {
    const data = doc.data();
    // Formato novo (versao em milissegundos, número) já migrado de verdade
    // — pula. Docs com formato antigo (versao em texto ISO, de uma rodada
    // anterior do script) são reprocessados aqui embaixo pra corrigir.
    if (data.onboarding_estado && typeof data.onboarding_estado.versao === "number") {
      stats.jaTinhaEstado++;
      continue;
    }
    const perfilNome = profileRole(colecao, data);
    const chave = PERFIL_PARA_CHAVE[perfilNome];
    const versao = chave ? versaoPorPerfil[chave] : null;
    if (!versao) {
      stats.semVersaoOuPerfil++;
      continue;
    }

    stats.migrados++;
    stats.porPerfil[chave] = (stats.porPerfil[chave] || 0) + 1;
    if (aplicar) {
      batch.set(doc.ref, { onboarding_estado: { versao, concluido: true } }, { merge: true });
      opsNoBatch++;
      if (opsNoBatch >= 400) {
        await batch.commit();
        batch = db.batch();
        opsNoBatch = 0;
      }
    }
  }
  if (aplicar && opsNoBatch > 0) await batch.commit();
}

async function main() {
  console.log(`Projeto: ${projectId} — ${aplicar ? "APLICANDO" : "dry-run (use --aplicar pra gravar)"}`);

  const versaoPorPerfil = await versaoAtualPorPerfil();
  console.log("Versão atual por perfil:", versaoPorPerfil);
  if (Object.keys(versaoPorPerfil).length === 0) {
    console.log("Nenhum passo de onboarding ativo encontrado — nada a migrar.");
    return;
  }

  const stats = { migrados: 0, jaTinhaEstado: 0, semVersaoOuPerfil: 0, porPerfil: {} };
  await migrarColecao("usuarios", versaoPorPerfil, stats);
  await migrarColecao("funcionarios", versaoPorPerfil, stats);

  console.log(`Contas migradas (marcadas como já concluído): ${stats.migrados}`, stats.porPerfil);
  console.log(`Contas que já tinham onboarding_estado (ignoradas): ${stats.jaTinhaEstado}`);
  console.log(`Docs sem perfil reconhecido ou sem versão pra esse perfil (ignorados): ${stats.semVersaoOuPerfil}`);
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
