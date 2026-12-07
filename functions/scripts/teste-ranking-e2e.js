#!/usr/bin/env node
"use strict";

/**
 * Cria (e depois apaga) uma academia de teste completa pra validar o
 * Ranking 2.0 de ponta a ponta: Ranking Geral por presença, Ranking
 * Personalizado com modelo vinculado à presença + lançamento manual,
 * visibilidade e permissão de Professor.
 *
 * Dry-run por padrão (só mostra o plano). Uso (de dentro de functions/):
 *   node scripts/teste-ranking-e2e.js                 # dry-run
 *   node scripts/teste-ranking-e2e.js --aplicar        # cria de verdade
 *   node scripts/teste-ranking-e2e.js --apagar <manifest.json>  # limpa tudo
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
const auth = admin.auth();
const { FieldValue } = require("firebase-admin/firestore");

const SENHA_TESTE = "Teste@2026";

async function criarUsuarioAuth(emailPrefix) {
  const email = `${emailPrefix}-${Date.now()}@teste.senseimanager.app`;
  const user = await auth.createUser({
    email,
    password: SENHA_TESTE,
    emailVerified: true,
  });
  return { uid: user.uid, email };
}

async function aplicar() {
  const academiaId = `teste-ranking-e2e-${Date.now()}`;
  const manifest = { academiaId, authUids: [], criadoEm: new Date().toISOString() };

  console.log(`Criando academia de teste: ${academiaId}`);

  const [adminAuth, profAuth, alunoAuth] = await Promise.all([
    criarUsuarioAuth("admin-rk"),
    criarUsuarioAuth("prof-rk"),
    criarUsuarioAuth("aluno-rk"),
  ]);
  manifest.authUids.push(adminAuth.uid, profAuth.uid, alunoAuth.uid);
  manifest.logins = {
    admin: { email: adminAuth.email, senha: SENHA_TESTE },
    professor: { email: profAuth.email, senha: SENHA_TESTE },
    aluno: { email: alunoAuth.email, senha: SENHA_TESTE },
  };

  const agora = new Date();
  const criadoEmIso = agora.toISOString();

  // Academia: criada "fora do trial" (criado_em antigo) mas com plano_tipo 1
  // (Pro) pra garantir acesso completo aos rankings sem depender do paywall.
  await db.doc(`academias/${academiaId}`).set({
    nome: "Academia Teste Ranking E2E",
    created_by_uid: adminAuth.uid,
    criado_em: criadoEmIso,
    plano_tipo: 1,
    plano_status: "ativo",
    plano_origem: "manual",
    rankingGeralPresencaAtivo: true,
    rankingGeralPontosPorPresenca: 2,
  });

  const adminDocRef = db.doc(`academias/${academiaId}/usuarios/${adminAuth.uid}`);
  await adminDocRef.set({
    nome: "Admin Teste E2E",
    perfil: 0,
    firebaseUid: adminAuth.uid,
    email: adminAuth.email,
    ativo: true,
    criado_em: FieldValue.serverTimestamp(),
  });

  const profDocRef = db.collection(`academias/${academiaId}/funcionarios`).doc();
  await profDocRef.set({
    nome: "Professor Teste E2E",
    perfil: "Professor",
    firebaseUid: profAuth.uid,
    email: profAuth.email,
    ativo: true,
    permissoes: { tela_rankings: true, acao_lancar_pontos_ranking: true },
    criado_em: FieldValue.serverTimestamp(),
  });

  const alunoDocRef = db.doc(`academias/${academiaId}/usuarios/${alunoAuth.uid}`);
  await alunoDocRef.set({
    nome: "Aluno Teste E2E",
    perfil: 3,
    firebaseUid: alunoAuth.uid,
    email: alunoAuth.email,
    ativo: true,
    xp_total: 0,
    xp_mensal: 0,
    criado_em: FieldValue.serverTimestamp(),
  });

  for (const [uid, docPath, perfil] of [
    [adminAuth.uid, adminDocRef.path, "Admin"],
    [profAuth.uid, profDocRef.path, "Professor"],
    [alunoAuth.uid, alunoDocRef.path, "Aluno"],
  ]) {
    await db.doc(`usuariosFirebase/${uid}`).set({
      schemaVersion: 2,
      academiaId,
      perfil,
      academy_ids: [academiaId],
      roles_by_academy: { [academiaId]: [perfil] },
      profile_refs: [{ academiaId, colecao: perfil === "Professor" ? "funcionarios" : "usuarios", docId: docPath.split("/").pop() }],
    });
  }

  const turmaRef = db.collection(`academias/${academiaId}/turmas`).doc();
  await turmaRef.set({
    nome: "Turma Teste E2E",
    professorId: profDocRef.id,
    ativo: true,
    criado_em: FieldValue.serverTimestamp(),
  });

  await db.collection(`academias/${academiaId}/matriculas`).doc().set({
    aluno_id: alunoAuth.uid,
    turma_id: turmaRef.id,
    ativo: true,
    criado_em: FieldValue.serverTimestamp(),
  });

  // Ranking Personalizado com 1 modelo vinculado à presença (+3 pts) e 1
  // modelo manual (+5 pts) — igual ao que um admin configuraria na tela.
  const rankingRef = db.collection(`academias/${academiaId}/rankings_custom`).doc();
  await rankingRef.set({
    nome: "Ranking Teste E2E",
    descricao: "Criado pelo script de validação ponta a ponta",
    ativo: true,
    visivelParaAluno: true,
    visivelParaProfessor: true,
    professorPodeLancar: true,
    turmasAlvo: [turmaRef.id],
    modelosPontuacao: [
      { id: "aula", nome: "Participou da aula", pontos: 3, vinculadoPresenca: true },
      { id: "competicao", nome: "Competição", pontos: 5, vinculadoPresenca: false },
    ],
    criado_em: FieldValue.serverTimestamp(),
  });
  manifest.rankingId = rankingRef.id;
  manifest.turmaId = turmaRef.id;

  // 2 presenças do aluno na turma, com a mesma integração automática que
  // `FirestoreService.addPresenca`/`_integrarPresencaComRanking` faria no
  // app (replicada aqui porque o script fala direto com o Admin SDK, sem
  // passar pelo código Flutter).
  for (let i = 0; i < 2; i++) {
    const data = new Date(agora.getTime() - i * 86400000);
    const dataStr = data.toISOString().slice(0, 10);
    await db.collection(`academias/${academiaId}/presencas`).doc().set({
      aluno_id: alunoAuth.uid,
      turma_id: turmaRef.id,
      horario_id: "",
      data: dataStr,
      hora_checkin: "19:00",
      metodo_checkin: 1,
      confirmado: true,
      academia_id: academiaId,
      criado_em: FieldValue.serverTimestamp(),
    });
    // XP do Ranking Geral
    await alunoDocRef.update({
      xp_total: FieldValue.increment(2),
      xp_mensal: FieldValue.increment(2),
    });
    // Pontos automáticos do modelo vinculado à presença
    await db.collection(`academias/${academiaId}/lancamentos_ponto`).doc().set({
      ranking_id: rankingRef.id,
      aluno_id: alunoAuth.uid,
      nome_aluno: "Aluno Teste E2E",
      pontos: 3,
      descricao: "Participou da aula",
      tipo: "presenca",
      registrado_por: "sistema",
      nome_registrado_por: "Sistema",
      data: new Date().toISOString(),
      academia_id: academiaId,
      id: "auto",
      criado_em: FieldValue.serverTimestamp(),
    });
  }

  // Lançamento manual do Admin (modelo "Competição")
  await db.collection(`academias/${academiaId}/lancamentos_ponto`).doc().set({
    ranking_id: rankingRef.id,
    aluno_id: alunoAuth.uid,
    nome_aluno: "Aluno Teste E2E",
    pontos: 5,
    descricao: "Competição",
    tipo: "manual",
    registrado_por: adminAuth.uid,
    nome_registrado_por: "Admin Teste E2E",
    data: new Date().toISOString(),
    academia_id: academiaId,
    criado_em: FieldValue.serverTimestamp(),
  });

  // ─── Verificação ──────────────────────────────────────────────────────
  const alunoFinal = (await alunoDocRef.get()).data();
  const lancSnap = await db
    .collection(`academias/${academiaId}/lancamentos_ponto`)
    .where("ranking_id", "==", rankingRef.id)
    .get();
  const totalRanking = lancSnap.docs.reduce((acc, d) => acc + (d.data().pontos || 0), 0);

  console.log("\n=== RELATÓRIO DO TESTE ===");
  console.log(`Academia: ${academiaId}`);
  console.log(`Turma: ${turmaRef.id}`);
  console.log(`Ranking personalizado: ${rankingRef.id}`);
  console.log(`XP total do aluno (esperado 4, 2 presenças x 2 pts): ${alunoFinal.xp_total}`);
  console.log(
    `Lançamentos no ranking personalizado (esperado 3: 2 automáticos de presença + 1 manual): ${lancSnap.size}`,
  );
  console.log(`Total de pontos do aluno no ranking (esperado 11 = 3+3+5): ${totalRanking}`);
  console.log("\n=== LOGINS PARA TESTAR NO APP ===");
  console.log(JSON.stringify(manifest.logins, null, 2));

  const manifestPath = path.join(__dirname, `.manifest-teste-ranking-${academiaId}.json`);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  console.log(`\nManifesto salvo em: ${manifestPath}`);
  console.log(`Pra apagar tudo depois: node scripts/teste-ranking-e2e.js --apagar ${manifestPath}`);
}

async function apagar(manifestPath) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  console.log(`Apagando academia ${manifest.academiaId} e ${manifest.authUids.length} contas...`);
  await db.recursiveDelete(db.doc(`academias/${manifest.academiaId}`));
  for (const uid of manifest.authUids) {
    await db.doc(`usuariosFirebase/${uid}`).delete().catch(() => {});
    await auth.deleteUser(uid).catch(() => {});
  }
  fs.unlinkSync(manifestPath);
  console.log("Academia de teste e contas apagadas.");
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--apagar") {
    if (!args[1]) throw new Error("Uso: node scripts/teste-ranking-e2e.js --apagar <manifest.json>");
    await apagar(args[1]);
    return;
  }
  if (args[0] !== "--aplicar") {
    console.log(
      "Dry-run: isto vai criar 1 academia de teste + 3 contas (admin/professor/aluno) + " +
        "1 turma + 1 ranking personalizado (2 modelos) + 2 presenças (com crédito " +
        "automático de XP e pontos) + 1 lançamento manual. Rode com --aplicar pra " +
        "executar de verdade.",
    );
    return;
  }
  await aplicar();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
