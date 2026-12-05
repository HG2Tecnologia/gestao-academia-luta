#!/usr/bin/env node
"use strict";

/**
 * Auditoria SOMENTE LEITURA: lista todo telefone/e-mail cadastrado em MAIS DE
 * UMA academia (usuarios + funcionarios, via collectionGroup). Não grava nada.
 *
 * Uso (rodar de dentro de functions/):
 *   node scripts/auditoria-telefones-cross-academia.js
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

function perfilLabel(colecao, data) {
  if (colecao === "funcionarios") return data.perfil || "Funcionario";
  return data.perfil === 0 ? "Admin" : "Aluno";
}

function digitsOf(telefone) {
  return String(telefone || "").replace(/\D/g, "");
}

async function carregarAcademias() {
  const snap = await db.collection("academias").select("nome").get();
  const nomes = {};
  for (const doc of snap.docs) nomes[doc.id] = doc.data().nome || doc.id;
  return nomes;
}

async function carregarPerfis(colecao) {
  const snap = await db.collectionGroup(colecao).get();
  const registros = [];
  for (const doc of snap.docs) {
    const data = doc.data();
    // academias/{academiaId}/{colecao}/{usuarioId}
    const academiaId = doc.ref.parent.parent?.id;
    if (!academiaId) continue;
    registros.push({
      academiaId,
      colecao,
      usuarioId: doc.id,
      nome: data.nome || "",
      perfil: perfilLabel(colecao, data),
      ativo: data.ativo !== false,
      telefoneDigits: digitsOf(data.telefone_digits || data.telefone),
      telefoneOriginal: data.telefone || "",
      email: String(data.email || "").trim().toLowerCase(),
    });
  }
  return registros;
}

function agrupar(registros, chaveFn) {
  const grupos = new Map();
  for (const r of registros) {
    const chave = chaveFn(r);
    if (!chave) continue;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push(r);
  }
  return grupos;
}

async function main() {
  const nomesAcademia = await carregarAcademias();
  const [usuarios, funcionarios] = await Promise.all([
    carregarPerfis("usuarios"),
    carregarPerfis("funcionarios"),
  ]);
  const todos = [...usuarios, ...funcionarios];

  const porTelefone = agrupar(todos, (r) => r.telefoneDigits);
  const porEmail = agrupar(todos, (r) => r.email);

  const linhasTelefone = [];
  for (const [telefone, regs] of porTelefone) {
    const academiasDistintas = new Set(regs.map((r) => r.academiaId));
    if (academiasDistintas.size <= 1) continue;
    linhasTelefone.push({ chave: telefone, regs });
  }

  const linhasEmail = [];
  for (const [email, regs] of porEmail) {
    const academiasDistintas = new Set(regs.map((r) => r.academiaId));
    if (academiasDistintas.size <= 1) continue;
    linhasEmail.push({ chave: email, regs });
  }

  const formatar = (chave, regs, tipo) => {
    console.log(`\n${tipo}: ${chave}`);
    for (const r of regs) {
      const academia = nomesAcademia[r.academiaId] || r.academiaId;
      console.log(
        `  - ${academia} (${r.academiaId}) | ${r.perfil} | ${r.nome || "(sem nome)"} | ` +
          `${r.ativo ? "ativo" : "INATIVO"} | usuarioId=${r.usuarioId} | colecao=${r.colecao} | ` +
          `telefone="${r.telefoneOriginal}" | email="${r.email}"`,
      );
    }
  };

  console.log("=".repeat(80));
  console.log(`TELEFONES em mais de uma academia: ${linhasTelefone.length}`);
  console.log("=".repeat(80));
  for (const { chave, regs } of linhasTelefone) formatar(chave, regs, "TELEFONE");

  console.log("\n" + "=".repeat(80));
  console.log(`E-MAILS em mais de uma academia: ${linhasEmail.length}`);
  console.log("=".repeat(80));
  for (const { chave, regs } of linhasEmail) formatar(chave, regs, "EMAIL");

  console.log("\nResumo:");
  console.log(`  Total de perfis (usuarios+funcionarios): ${todos.length}`);
  console.log(`  Telefones duplicados entre academias: ${linhasTelefone.length}`);
  console.log(`  E-mails duplicados entre academias: ${linhasEmail.length}`);
}

main().catch((e) => {
  console.error(`Falha: ${e.message}`);
  process.exitCode = 1;
});
