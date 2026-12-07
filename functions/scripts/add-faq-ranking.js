#!/usr/bin/env node
"use strict";

/**
 * Adiciona a categoria "Ranking de pontos" em `faq_itens` (coleção global,
 * lida por `mobile/lib/screens/admin/faq_screen.dart`) — cobre o Ranking
 * Geral, o Ranking Personalizado, modelos de pontuação, pontos automáticos
 * por presença, visibilidade/permissões por perfil e compartilhamento.
 *
 * Mesmo padrão de scripts/seed-faq-avisos.js: dry-run por padrão, grava só
 * com --aplicar. Idempotente por categoria: se já existir algum doc com
 * categoria "Ranking de pontos", não duplica — apaga os antigos e recria.
 *
 * Uso (rodar de dentro de functions/):
 *   node scripts/add-faq-ranking.js            # dry-run
 *   node scripts/add-faq-ranking.js --aplicar  # grava de verdade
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

const CATEGORIA = "Ranking de pontos";
const CATEGORIA_ICONE = "ranking";
const CATEGORIA_ORDEM = 10;

const ITENS = [
  {
    pergunta: "O que é o Ranking Geral e como ele funciona",
    texto:
      "O Ranking Geral soma o XP de cada aluno. Hoje ele credita XP quando o aluno responde pesquisas de satisfação.\n" +
      "Se você ativar os pontos automáticos por presença (veja a pergunta seguinte), toda presença registrada também credita XP automaticamente, além das pesquisas.\n" +
      "É o mesmo ranking pra toda a academia — não precisa criar nada, ele já existe por padrão.",
  },
  {
    pergunta: "Como ativar pontos automáticos por presença no Ranking Geral",
    texto:
      "Vá em Rankings e toque no ícone de engrenagem no topo da tela.\n" +
      "Ative \"Pontos por presença\" e defina quantos pontos cada presença vale.\n" +
      "É opcional — academias que preferem manter o Ranking Geral só com XP de pesquisa podem deixar desativado.\n" +
      "Depois de ativado, toda presença registrada (chamada manual, por foto, QR code ou auto check-in do aluno) já credita os pontos automaticamente, sem precisar lançar nada na mão.",
  },
  {
    pergunta: "Como criar um Ranking Personalizado",
    texto:
      "Vá em Rankings e toque em adicionar (+).\n" +
      "Dê um nome pro ranking (ex.: \"Ranking do mês\", \"Desafio de competição\").\n" +
      "Defina se ele fica visível pra professores e/ou alunos, e se pode ser restrito a turmas específicas (deixando em branco, vale pra todas as turmas/alunos da academia).\n" +
      "Diferente do Ranking Geral, um Ranking Personalizado pode ser criado quantas vezes você quiser, com regras próprias de pontuação pra cada um.",
  },
  {
    pergunta: "O que são os \"modelos de pontuação\" de um Ranking Personalizado",
    texto:
      "São atalhos de pontuação pré-definidos pra não precisar digitar o valor toda vez que for lançar ponto.\n" +
      "Na criação/edição do ranking, adicione modelos como \"Participou da aula\" = 2 pts ou \"Competição\" = 5 pts.\n" +
      "Só um modelo por ranking pode estar \"vinculado à presença\" — esse é o único que credita ponto automaticamente quando o aluno tem presença registrada. Os outros modelos (e qualquer lançamento sem modelo) sempre precisam ser lançados manualmente.\n" +
      "Na hora de lançar pontos, os modelos aparecem como botões de atalho que já preenchem o valor e a descrição — mas sempre tem também um campo livre, pra lançar um valor diferente quando nenhum modelo se aplica.",
  },
  {
    pergunta: "Como lançar pontos manualmente num ranking",
    texto:
      "Abra o ranking em Rankings (ou, pelo perfil do aluno, use a opção de lançar pontos direto na ficha dele).\n" +
      "Toque em \"+ pontos\", escolha o aluno, e use um dos modelos de pontuação como atalho ou digite um valor livre com uma descrição.\n" +
      "Confirme — o lançamento já aparece no histórico e soma no total do aluno nesse ranking.",
  },
  {
    pergunta: "Como controlar quem vê e quem pode lançar pontos (professor, aluno, turma)",
    texto:
      "Na criação/edição de um Ranking Personalizado você define: se ele é visível pra Professores, se é visível pra Alunos, e se Professores podem também lançar pontos nele (ou só visualizar).\n" +
      "Também dá pra restringir o ranking a turmas específicas — só alunos dessas turmas enxergam e entram nesse ranking; deixando em branco, vale pra toda a academia.\n" +
      "Além da permissão específica do ranking, existe a permissão geral do funcionário (\"Lançar pontos de ranking\", em Equipe, na ficha do professor) — pra ele conseguir lançar pontos em qualquer ranking que permita isso, as duas permissões precisam estar liberadas.",
  },
  {
    pergunta: "Como compartilhar o ranking (pódio) no WhatsApp ou Instagram",
    texto:
      "Abra o ranking desejado em Rankings.\n" +
      "Toque no ícone de compartilhar, no topo da tela — o app gera uma imagem do pódio (top 3) com o nome do ranking e a logo da academia.\n" +
      "Escolha o WhatsApp, Instagram Stories ou qualquer outro app pela tela de compartilhamento nativa do celular.",
  },
  {
    pergunta: "Como desativar ou reativar um ranking personalizado",
    texto:
      "Em Rankings, abra as opções do ranking e use \"Desativar\".\n" +
      "Isso só esconde o ranking (ele some das listagens de professores/alunos) — o histórico de pontos não é apagado.\n" +
      "Pra voltar a usar, use \"Reativar\" no mesmo lugar; ele volta a aparecer com o histórico intacto.",
  },
];

async function main() {
  console.log(`Projeto: ${projectId} — ${aplicar ? "APLICANDO" : "dry-run (use --aplicar pra gravar)"}`);

  const existentes = await db
    .collection("faq_itens")
    .where("categoria", "==", CATEGORIA)
    .get();
  console.log(`Documentos existentes na categoria "${CATEGORIA}": ${existentes.size} (serão substituídos).`);

  const batch = db.batch();
  existentes.docs.forEach((doc) => batch.delete(doc.ref));

  ITENS.forEach((item, idx) => {
    const ref = db.collection("faq_itens").doc();
    batch.set(ref, {
      ativo: true,
      categoria: CATEGORIA,
      categoria_icone: CATEGORIA_ICONE,
      categoria_ordem: CATEGORIA_ORDEM,
      ordem: idx,
      pergunta: item.pergunta,
      texto: item.texto,
      atualizado_em: admin.firestore.FieldValue.serverTimestamp(),
    });
  });
  console.log(`faq_itens: ${ITENS.length} documentos novos na categoria "${CATEGORIA}".`);

  if (aplicar) {
    await batch.commit();
    console.log("Gravado.");
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
