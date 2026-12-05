#!/usr/bin/env node
"use strict";

/**
 * Carga inicial dos passos de onboarding (coleção global `onboarding_passos`)
 * — tutorial de primeiro uso por perfil (admin/secretaria/professor/aluno),
 * uso pontual, uma vez só, direto em produção. Mesmo padrão de
 * scripts/seed-faq-avisos.js.
 *
 * Uso (rodar de dentro de functions/):
 *   node scripts/seed-onboarding.js            # dry-run (só mostra o que faria)
 *   node scripts/seed-onboarding.js --aplicar   # grava de verdade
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

// perfil -> lista ordenada de passos. `rota` é opcional: quando presente, o
// botão do passo navega pra lá (e fecha o tutorial) em vez de só avançar.
const PASSOS = {
  admin: [
    {
      icone: "boas-vindas",
      titulo: "Bem-vindo ao Sensei Manager",
      texto: "Esse é um tour rápido pelo que você, como Admin, pode fazer na sua academia.",
    },
    {
      icone: "alunos",
      titulo: "Cadastre seus alunos",
      texto: "Em Alunos você cadastra, matricula em turmas e acompanha graduação de cada um.",
      rota: "/admin/alunos",
    },
    {
      icone: "turmas",
      titulo: "Organize as turmas",
      texto: "Crie turmas por modalidade e horário, e use a chamada por reconhecimento facial.",
      rota: "/admin/turmas",
    },
    {
      icone: "financeiro",
      titulo: "Financeiro automático",
      texto: "Mensalidades são geradas sozinhas a partir do plano de cada aluno. Acompanhe tudo em Financeiro.",
      rota: "/admin/financeiro",
    },
    {
      icone: "faq",
      titulo: "Ficou com dúvida?",
      texto: "O FAQ dentro do app responde as perguntas mais comuns, a qualquer momento.",
      rota: "/admin/faq",
    },
  ],
  secretaria: [
    {
      icone: "boas-vindas",
      titulo: "Bem-vindo ao Sensei Manager",
      texto: "Esse é um tour rápido pelo que você, como Secretaria, pode fazer no dia a dia da academia.",
    },
    {
      icone: "alunos",
      titulo: "Cadastro de alunos",
      texto: "Cadastre novos alunos, atualize dados e matricule em turmas.",
      rota: "/admin/alunos",
    },
    {
      icone: "financeiro",
      titulo: "Financeiro",
      texto: "Acompanhe mensalidades, inadimplência e lance contas da academia.",
      rota: "/admin/financeiro",
    },
    {
      icone: "contrato",
      titulo: "Contrato digital",
      texto: "O aluno assina o contrato direto pelo celular dele, sem papel.",
      rota: "/admin/alunos",
    },
  ],
  professor: [
    {
      icone: "boas-vindas",
      titulo: "Bem-vindo ao Sensei Manager",
      texto: "Esse é um tour rápido pelo que você, como Professor, pode fazer no app.",
    },
    {
      icone: "chamada",
      titulo: "Chamada por foto",
      texto: "Na sua turma, bata a chamada automaticamente com reconhecimento facial — sem chamar nome por nome.",
      rota: "/professor/turmas",
    },
    {
      icone: "graduacao",
      titulo: "Graduação dos alunos",
      texto: "Veja quem está apto a graduar com base na frequência e registre a graduação direto pelo app.",
      rota: "/professor/dashboard",
    },
    {
      icone: "ranking",
      titulo: "Ranking de frequência",
      texto: "Acompanhe o ranking de presença das suas turmas.",
      rota: "/professor/rankings",
    },
  ],
  aluno: [
    {
      icone: "boas-vindas",
      titulo: "Bem-vindo ao Sensei Manager",
      texto: "Esse é um tour rápido pelo que você encontra no app da sua academia.",
    },
    {
      icone: "horarios",
      titulo: "Seus horários",
      texto: "Veja os horários das suas turmas e seu QR Code pra check-in na entrada.",
      rota: "/aluno/horarios",
    },
    {
      icone: "graduacao",
      titulo: "Sua graduação",
      texto: "Acompanhe sua faixa, grau e a previsão da próxima graduação.",
      rota: "/aluno/graduacoes",
    },
    {
      icone: "financeiro",
      titulo: "Financeiro",
      texto: "Confira suas mensalidades e o status de pagamento.",
      rota: "/aluno/financeiro",
    },
    {
      icone: "ranking",
      titulo: "Ranking e conquistas",
      texto: "Veja seu ranking de frequência e as conquistas que você já desbloqueou.",
      rota: "/aluno/ranking",
    },
  ],
};

async function seedOnboarding() {
  const batch = db.batch();
  let count = 0;
  for (const [perfil, passos] of Object.entries(PASSOS)) {
    passos.forEach((passo, idx) => {
      const ref = db.collection("onboarding_passos").doc();
      batch.set(ref, {
        ativo: true,
        perfil,
        ordem: idx,
        icone: passo.icone,
        titulo: passo.titulo,
        texto: passo.texto,
        rota: passo.rota || null,
        atualizado_em: admin.firestore.FieldValue.serverTimestamp(),
      });
      count++;
    });
  }
  console.log(`onboarding_passos: ${count} documentos.`);
  if (aplicar) await batch.commit();
}

async function main() {
  console.log(`Projeto: ${projectId} — ${aplicar ? "APLICANDO" : "dry-run (use --aplicar pra gravar)"}`);
  await seedOnboarding();
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
