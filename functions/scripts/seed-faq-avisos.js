#!/usr/bin/env node
"use strict";

/**
 * Carga inicial (v1) das coleções globais `faq_itens` e `avisos`, e do doc
 * `config/whatsapp_faq` — uso pontual, uma vez só, direto em produção.
 *
 * Credenciais (mesmo padrão de scripts/reconciliar-assinatura.js, nenhuma
 * vai pro repositório — no .gitignore):
 *   functions/scripts/serviceAccount.json (Firebase Admin — Project Settings
 *   > Contas de serviço > Gerar nova chave privada, no Console do Firebase)
 *
 * Uso (rodar de dentro de functions/):
 *   node scripts/seed-faq-avisos.js            # dry-run (só mostra o que faria)
 *   node scripts/seed-faq-avisos.js --aplicar   # grava de verdade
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

// Migrado do conteúdo v1 que subiu hardcoded em
// mobile/lib/screens/admin/faq_screen.dart antes deste script existir.
const FAQ_ITENS = [
  {
    categoria: "Alunos", categoria_icone: "alunos", categoria_ordem: 1,
    itens: [
      {
        pergunta: "Como criar um aluno",
        texto:
          "Vá em Alunos e toque no botão de adicionar (+).\n" +
          "Preencha nome e os dados que tiver disponíveis (e-mail, telefone, CPF, data de nascimento, plano).\n" +
          "Se o acesso ao app estiver ativado e você informar e-mail ou telefone, uma senha temporária já é gerada automaticamente nesse momento — não precisa fazer mais nada.\n" +
          "Se você não informar e-mail nem telefone no cadastro, o acesso ao app NÃO é gerado sozinho. Depois, entre na ficha do aluno e use o botão \"Gerar acesso ao app\" assim que tiver pelo menos um e-mail ou telefone cadastrado.\n" +
          "A senha temporária é só pro primeiro login — o próprio aluno troca por uma senha definitiva ao entrar pela primeira vez.",
      },
      {
        pergunta: "Como editar um aluno",
        texto:
          "Vá em Alunos, toque no aluno desejado para abrir a ficha.\n" +
          "Toque em editar (ícone de lápis) e atualize os campos necessários.\n" +
          "Salve — as alterações valem imediatamente, inclusive pro perfil que o próprio aluno vê no app dele.",
      },
      {
        pergunta: "Como desativar um aluno (sem excluir o histórico)",
        texto:
          "Abra a ficha do aluno em Alunos.\n" +
          "Use a opção de alterar status/matrícula pra marcar como inativo.\n" +
          "Desativar remove o aluno das listagens operacionais (turmas, chamada) mas mantém todo o histórico de presenças, graduações e financeiro intacto — dá pra reativar depois.",
      },
      {
        pergunta: "Como excluir um aluno definitivamente",
        texto:
          "Abra a ficha do aluno em Alunos.\n" +
          "Use a opção de excluir aluno (geralmente dentro de um menu de mais ações na ficha).\n" +
          "Confirme a exclusão. Atenção: diferente de desativar, a exclusão é permanente — prefira desativar se só quiser tirar o aluno da operação do dia a dia mantendo o histórico.",
      },
      {
        pergunta: "Como gerar/reenviar a senha de acesso ao app do aluno",
        texto:
          "Abra a ficha do aluno em Alunos.\n" +
          "Toque em \"Gerar acesso ao app\" (se ele ainda não tem acesso) ou \"Redefinir senha\" (se já tem e perdeu a senha).\n" +
          "Isso só funciona se o aluno tiver e-mail ou telefone cadastrado — sem nenhum dos dois, não tem como gerar acesso.\n" +
          "Repasse a senha temporária gerada pro aluno; no primeiro login ele já troca por uma senha própria.",
      },
      {
        pergunta: "Como criar/gerenciar grupo familiar (irmãos, pai e filho, etc.)",
        texto:
          "Abra a ficha de um dos alunos da família em Alunos.\n" +
          "Procure a opção de grupo familiar e crie um novo grupo, ou vincule esse aluno a um grupo já existente.\n" +
          "Alunos do mesmo grupo podem ser usados em regras de desconto/cobrança combinada, dependendo da configuração do seu plano financeiro.",
      },
      {
        pergunta:
          "Posso usar o mesmo telefone/e-mail em mais de um cadastro de aluno (ex: irmãos)?",
        texto:
          "Sim. Você pode cadastrar o mesmo telefone ou e-mail em mais de um aluno — é o caso comum de uma mãe com dois filhos menores de idade, por exemplo.\n" +
          "Nesse caso, ao fazer login, a pessoa entra normalmente com aquele telefone/e-mail e uma senha só.\n" +
          "Dentro do app, ela encontra um seletor de perfil que lista todos os cadastros vinculados àquele contato (ex: os dois filhos) e pode trocar entre eles sem precisar deslogar.\n" +
          "Isso vale pra qualquer vínculo com mais de um perfil no mesmo contato — não só pais e filhos, mas também, por exemplo, um professor que também é aluno em outra modalidade.",
      },
    ],
  },
  {
    categoria: "Turmas e chamada", categoria_icone: "turmas", categoria_ordem: 2,
    itens: [
      {
        pergunta: "Como criar uma turma",
        texto:
          "Vá em Turmas e toque em adicionar (+).\n" +
          "Defina nome, modalidade e, se quiser, os horários fixos dela (dias da semana e hora).\n" +
          "Depois de criada, matricule os alunos entrando na turma e adicionando-os pela aba Alunos da turma.",
      },
      {
        pergunta: "Como fazer chamada manual",
        texto:
          "Entre na turma desejada e abra a aba Presença.\n" +
          "Marque cada aluno presente na data (por padrão já vem no dia de hoje).\n" +
          "Dá pra navegar entre datas diferentes pra marcar/corrigir presença de outro dia.",
      },
      {
        pergunta: "Como fazer chamada por reconhecimento facial (foto)",
        texto:
          "A função precisa estar ativada em Configurações (reconhecimento facial) — veja a categoria Configurações aqui no FAQ.\n" +
          "Dentro da turma, use o atalho de \"fazer chamada por foto\".\n" +
          "Tire ou escolha uma foto da turma — o app detecta os rostos localmente, no próprio aparelho (nenhuma foto é enviada pra nenhum servidor).\n" +
          "O app sugere automaticamente quem é quem comparando com fotos de referência já cadastradas; corrija manualmente qualquer rosto que ele não tenha acertado e confirme.\n" +
          "Alunos sem consentimento de reconhecimento facial registrado pedem confirmação do responsável/admin na hora.",
      },
    ],
  },
  {
    categoria: "Equipe (professores e secretaria)", categoria_icone: "equipe", categoria_ordem: 3,
    itens: [
      {
        pergunta: "Como adicionar um funcionário (professor ou secretaria)",
        texto:
          "Vá em Equipe e toque em adicionar (+).\n" +
          "Preencha nome, e-mail ou telefone, e escolha o perfil (Professor ou Secretaria).\n" +
          "Defina as permissões dele (quais turmas pode ver, se pode dar presença, se pode mexer no financeiro, etc.).\n" +
          "Salve — o acesso ao app funciona do mesmo jeito que o do aluno: com e-mail ou telefone cadastrado, a senha temporária já sai pronta.",
      },
      {
        pergunta: "Como mudar as permissões de um funcionário já cadastrado",
        texto:
          "Vá em Equipe, toque no funcionário.\n" +
          "Ajuste as permissões (acesso a todas as turmas, dar presença, financeiro, etc.) e salve.",
      },
      {
        pergunta: "Como redefinir a senha de um funcionário",
        texto:
          "Vá em Equipe, abra a ficha do funcionário.\n" +
          "Toque em \"Redefinir senha\" ou \"Gerar acesso ao app\" (se ele ainda não tiver acesso).",
      },
      {
        pergunta: "Como remover um funcionário",
        texto:
          "Vá em Equipe, abra a ficha do funcionário e use a opção de remover.\n" +
          "Isso tira o acesso dele ao app; o histórico de ações dele (ex.: presenças que ele deu) continua registrado.",
      },
    ],
  },
  {
    categoria: "Modalidades", categoria_icone: "modalidades", categoria_ordem: 4,
    itens: [
      {
        pergunta: "Como criar uma modalidade (Jiu-Jitsu, Muay Thai, etc.)",
        texto:
          "Vá em Configurações (ou no menu de Modalidades, dependendo de onde seu plano disponibiliza) e toque em \"Nova modalidade\".\n" +
          "Dê um nome e, se quiser, escolha um ícone/imagem personalizada pra ela (ou use o ícone padrão).\n" +
          "Salve — a partir daí ela já aparece como opção ao criar turmas, faixas/graduações e planos.",
      },
      {
        pergunta: "Como editar ou remover uma modalidade",
        texto:
          "Entre na lista de modalidades, toque na modalidade desejada.\n" +
          "Edite o nome/ícone, ou use a opção de remover se ela não estiver mais em uso por nenhuma turma/faixa.",
      },
    ],
  },
  {
    categoria: "Faixas e graduação", categoria_icone: "faixas", categoria_ordem: 5,
    itens: [
      {
        pergunta: "Como criar a estrutura de faixas de uma modalidade",
        texto:
          "Vá na área de Faixas (dentro de Configurações ou da modalidade) e toque em \"Criar primeira faixa\" (ou adicionar, se já houver outras).\n" +
          "Defina o nome da faixa, cor e a ordem dela na graduação.\n" +
          "Repita pra cada faixa da modalidade, na ordem certa (da mais iniciante pra mais avançada).",
      },
      {
        pergunta: "Como graduar um aluno (trocar de faixa)",
        texto:
          "A tela de Dashboard mostra quem já está apto a graduar, com base nas presenças mínimas configuradas.\n" +
          "Entre na ficha do aluno e registre a graduação pra faixa seguinte.\n" +
          "O histórico de graduações do aluno fica salvo e visível no perfil dele.",
      },
    ],
  },
  {
    categoria: "Financeiro", categoria_icone: "financeiro", categoria_ordem: 6,
    itens: [
      {
        pergunta: "Como criar um plano de mensalidade",
        texto:
          "Vá em Financeiro > Planos e toque em adicionar.\n" +
          "Defina nome, valor, periodicidade (mensal, etc.) e, se quiser, vincule a uma modalidade específica.\n" +
          "Depois de criado, vincule o plano ao aluno na ficha dele (ou já na hora de criar o aluno).",
      },
      {
        pergunta: "Como lançar/ver cobranças e mensalidades",
        texto:
          "Vá em Financeiro — lá ficam as cobranças geradas automaticamente a partir dos planos e do dia de vencimento de cada aluno.\n" +
          "Dá pra marcar uma cobrança como paga, editar valor/vencimento, ou lançar uma cobrança avulsa.",
      },
      {
        pergunta: "O que fazer se aparecerem cobranças duplicadas",
        texto:
          "Vá em Financeiro, procure a opção \"Unificar duplicadas\".\n" +
          "O app identifica cobranças duplicadas do mesmo aluno/competência e te deixa confirmar antes de unificar — não é uma ação automática silenciosa.",
      },
    ],
  },
  {
    categoria: "Notícias", categoria_icone: "noticias", categoria_ordem: 7,
    itens: [
      {
        pergunta: "Como criar e publicar uma notícia pro app dos alunos",
        texto:
          "Vá em Mais > Notícias e toque em adicionar (+).\n" +
          "Preencha título, resumo (obrigatórios) e, se quiser, um conteúdo mais longo e uma imagem de capa.\n" +
          "Marque \"Publicar agora\" pra ela já aparecer pros alunos, ou deixe como rascunho pra publicar depois.\n" +
          "Imagens muito pesadas são comprimidas automaticamente antes de salvar — não precisa se preocupar com o tamanho do arquivo escolhido.",
      },
      {
        pergunta: "Como editar ou despublicar uma notícia",
        texto:
          "Vá em Mais > Notícias, toque na notícia já criada.\n" +
          "Edite os campos e salve, ou use a opção de despublicar pra tirar ela da visualização dos alunos sem apagar.",
      },
    ],
  },
  {
    categoria: "Relatórios", categoria_icone: "relatorios", categoria_ordem: 8,
    itens: [
      {
        pergunta: "Como ver o relatório de presença da academia",
        texto:
          "Vá em Mais > Relatório de Presenças.\n" +
          "Escolha o período (últimos 30/60/90 dias ou um intervalo personalizado) e, se quiser, ordene por frequência ou nome.",
      },
    ],
  },
  {
    categoria: "Configurações", categoria_icone: "configuracoes", categoria_ordem: 9,
    itens: [
      {
        pergunta: "Como ativar o reconhecimento facial (chamada por foto)",
        texto:
          "Vá em Mais > Configurações.\n" +
          "Ative a opção de reconhecimento facial — ela já vem ligada por padrão pra toda academia nova, mas se alguém desativou antes, é só ligar de novo aqui.\n" +
          "Depois de ativada, o atalho de chamada por foto aparece dentro de cada turma.",
      },
      {
        pergunta: "Como ativar falta automática",
        texto:
          "Vá em Mais > Configurações e ative \"Falta automática\".\n" +
          "Com isso, aluno que não teve presença marcada numa aula com horário definido entra automaticamente como falta, sem precisar que o professor marque manualmente.",
      },
      {
        pergunta: "Como configurar cobrança por modalidade",
        texto:
          "Vá em Mais > Configurações e ative \"Cobrança por modalidade\".\n" +
          "Isso permite ter planos/valores diferentes por modalidade em vez de um valor único pra academia toda.",
      },
      {
        pergunta: "Como configurar notificação de evasão e de graduação",
        texto:
          "Vá em Mais > Configurações.\n" +
          "Ative a notificação de evasão (aluno sumindo) e defina o número mínimo de presenças pra considerar apto a graduar na notificação de graduação.",
      },
    ],
  },
];

async function seedFaq() {
  const batch = db.batch();
  let count = 0;
  for (const grupo of FAQ_ITENS) {
    grupo.itens.forEach((item, idx) => {
      const ref = db.collection("faq_itens").doc();
      batch.set(ref, {
        ativo: true,
        categoria: grupo.categoria,
        categoria_icone: grupo.categoria_icone,
        categoria_ordem: grupo.categoria_ordem,
        ordem: idx,
        pergunta: item.pergunta,
        texto: item.texto,
        atualizado_em: admin.firestore.FieldValue.serverTimestamp(),
      });
      count++;
    });
  }
  console.log(`faq_itens: ${count} documentos.`);
  if (aplicar) await batch.commit();
}

async function seedWhatsappConfig() {
  console.log("config/whatsapp_faq: ativo=false, link='' (oculto, como pedido).");
  if (aplicar) {
    await db.collection("config").doc("whatsapp_faq").set({
      ativo: false,
      link: "",
    });
  }
}

async function main() {
  console.log(`Projeto: ${projectId} — ${aplicar ? "APLICANDO" : "dry-run (use --aplicar pra gravar)"}`);
  await seedFaq();
  await seedWhatsappConfig();
  console.log("Nenhum aviso inicial foi criado — publique o primeiro direto no console, se quiser.");
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
