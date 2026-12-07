const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onRequest } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const admin = require("firebase-admin");

admin.initializeApp();
const db = admin.firestore();
const messaging = admin.messaging();

const accountFunctions = require("./account-functions");
exports.discoverAccessProfiles = accountFunctions.discoverAccessProfiles;
exports.activateAccessAccount = accountFunctions.activateAccessAccount;
exports.refreshAccessAccount = accountFunctions.refreshAccessAccount;

const accountDeletionFunctions = require("./account-deletion-functions");
exports.excluirMinhaConta = accountDeletionFunctions.excluirMinhaConta;

const adminFunctions = require("./admin-functions");
exports.adminResetPassword = adminFunctions.adminResetPassword;
exports.checkContatoCompartilhado = adminFunctions.checkContatoCompartilhado;
exports.telefoneEmOutraAcademia = adminFunctions.telefoneEmOutraAcademia;
exports.atualizarTelefoneAcessoAluno = adminFunctions.atualizarTelefoneAcessoAluno;
exports.requestPasswordReset = adminFunctions.requestPasswordReset;

const notificationTriggers = require("./notification-triggers");
exports.onGraduacaoCriada = notificationTriggers.onGraduacaoCriada;
exports.completeMandatoryPasswordChange = adminFunctions.completeMandatoryPasswordChange;

const graduacaoFunctions = require("./graduacao-functions");
exports.editarGraduacao = graduacaoFunctions.editarGraduacao;

const turmaFunctions = require("./turma-functions");
exports.arquivarTurma = turmaFunctions.arquivarTurma;

const alunoFunctions = require("./aluno-functions");
exports.excluirAluno = alunoFunctions.excluirAluno;

const planLimitsFunctions = require("./plan-limits-functions");
exports.manterContagemTurmasAtivas = planLimitsFunctions.manterContagemTurmasAtivas;
exports.manterContagemAlunosAtivos = planLimitsFunctions.manterContagemAlunosAtivos;
exports.manterContagemFuncionarios = planLimitsFunctions.manterContagemFuncionarios;

const acessoFunctions = require("./acesso-functions");
exports.atualizarAcessoDaAcademia = acessoFunctions.atualizarAcessoDaAcademia;
exports.recalcularAcessos = acessoFunctions.recalcularAcessos;

const parceriaFunctions = require("./parceria-functions");
exports.aplicarCortesiaDeParceria = parceriaFunctions.aplicarCortesiaDeParceria;

const financeFunctions = require("./finance-functions");
exports.ensureChargesForPeriod = financeFunctions.ensureChargesForPeriod;
exports.ensureChargesForNextMonths = financeFunctions.ensureChargesForNextMonths;
exports.gerarMensalidadesAutomaticas = financeFunctions.gerarMensalidadesAutomaticas;
exports.disregardChargesBeforePeriod = financeFunctions.disregardChargesBeforePeriod;
exports.mergeDuplicateCharges = financeFunctions.mergeDuplicateCharges;
exports.limparCobrancasOrfas = financeFunctions.limparCobrancasOrfas;
exports.gerarCobrancasAoAtribuirPlano = financeFunctions.gerarCobrancasAoAtribuirPlano;
exports.gerarCobrancasAoMatricular = financeFunctions.gerarCobrancasAoMatricular;

const contratoFunctions = require("./contrato-functions");
exports.contratoPublicoObter = contratoFunctions.contratoPublicoObter;
exports.contratoPublicoAssinar = contratoFunctions.contratoPublicoAssinar;

const attributionFunctions = require("./attribution-functions");
exports.registrarAtribuicaoCadastro = attributionFunctions.registrarAtribuicaoCadastro;

const modalidadeInitFunctions = require("./modalidade-init-functions");
exports.inicializarModalidadesPadrao = modalidadeInitFunctions.inicializarModalidadesPadrao;

const analyticsFunctions = require("./analytics-functions");
exports.registrarEventoAnalytics = analyticsFunctions.registrarEventoAnalytics;

const iapFunctions = require("./iap-functions");
exports.ativarAssinaturaIOS = iapFunctions.ativarAssinaturaIOS;
exports.ativarAssinaturaAndroid = iapFunctions.ativarAssinaturaAndroid;
exports.webhookAppStoreNotifications = iapFunctions.webhookAppStoreNotifications;
exports.webhookGooglePlayNotifications = iapFunctions.webhookGooglePlayNotifications;
exports.vincularCompraAndroidManual = iapFunctions.vincularCompraAndroidManual;

const iapReconciliation = require("./iap-reconciliation");
exports.reconciliarAssinaturas = iapReconciliation.reconciliarAssinaturas;
exports.testarReconciliacaoAssinaturas = iapReconciliation.testarReconciliacaoAssinaturas;

const engagementNotifications = require("./engagement-notifications");
exports.checarAlertasEngajamento = engagementNotifications.checarAlertasEngajamento;
exports.testarAlertasEngajamento = engagementNotifications.testarAlertasEngajamento;

const DIAS_ANTECEDENCIA = 3;

function hojeISO() {
  return new Date().toISOString().split("T")[0];
}

/**
 * Varre todas as academias, procura contas da academia (água, luz, aluguel etc.)
 * pendentes com vencimento em até DIAS_ANTECEDENCIA dias (ou já vencidas), cria
 * uma notificação in-app e dispara push para quem pode ver o financeiro
 * (Admin/Secretaria) daquela academia. Idempotente: usa `alerta_enviado_em`
 * para não notificar a mesma conta duas vezes no mesmo dia.
 */
async function processarVencimentosContasAcademia() {
  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);
  const limite = new Date(hoje);
  limite.setDate(limite.getDate() + DIAS_ANTECEDENCIA);
  const hojeStr = hojeISO();

  const academiasSnap = await db.collection("academias").get();
  let totalAlertas = 0;

  for (const academiaDoc of academiasSnap.docs) {
    const academiaId = academiaDoc.id;

    const contasSnap = await db
      .collection("academias").doc(academiaId)
      .collection("contas_academia")
      .where("status", "==", "pendente")
      .get();

    const contasParaAlertar = contasSnap.docs.filter((doc) => {
      const c = doc.data();
      if (c.alerta_enviado_em === hojeStr) return false;
      if (!c.data_vencimento) return false;
      const venc = new Date(`${c.data_vencimento}T00:00:00`);
      return venc <= limite;
    });

    if (contasParaAlertar.length === 0) continue;

    // Busca funcionários com acesso ao financeiro (Admin/Secretaria) e seus tokens FCM.
    const funcionariosSnap = await db
      .collection("academias").doc(academiaId)
      .collection("funcionarios")
      .where("perfil", "in", ["Admin", "Secretaria"])
      .get();

    const tokens = [];
    funcionariosSnap.forEach((f) => {
      const dataFunc = f.data();
      if (Array.isArray(dataFunc.fcm_tokens)) tokens.push(...dataFunc.fcm_tokens);
    });

    for (const contaDoc of contasParaAlertar) {
      const conta = contaDoc.data();
      const venc = new Date(`${conta.data_vencimento}T00:00:00`);
      const vencida = venc < hoje;
      const titulo = vencida ? "Conta da academia vencida" : "Conta da academia vencendo";
      const mensagem = `${conta.descricao || "Conta"} (${conta.categoria || "Outros"}) - vencimento ${conta.data_vencimento}`;

      await db.collection("academias").doc(academiaId).collection("notificacoes").add({
        titulo,
        mensagem,
        tipo: vencida ? "alerta" : "info",
        lida: false,
        chave_dedup: `conta-academia-${contaDoc.id}-${hojeStr}`,
        criado_em: admin.firestore.FieldValue.serverTimestamp(),
      });

      await contaDoc.ref.update({ alerta_enviado_em: hojeStr });
      totalAlertas++;

      if (tokens.length > 0) {
        try {
          await messaging.sendEachForMulticast({
            tokens,
            notification: { title: titulo, body: mensagem },
            data: { tipo: "conta_academia", contaId: contaDoc.id },
          });
        } catch (err) {
          logger.error(`Erro ao enviar push para academia ${academiaId}`, err);
        }
      }
    }
  }

  logger.info(`Vencimentos de contas da academia processados: ${totalAlertas} alerta(s) gerado(s).`);
  return totalAlertas;
}

// Roda todo dia às 08:00 (horário de Brasília).
exports.checarVencimentosContasAcademia = onSchedule(
  { schedule: "0 8 * * *", timeZone: "America/Sao_Paulo" },
  async () => {
    await processarVencimentosContasAcademia();
  },
);

// Endpoint HTTP para disparar manualmente durante testes (sem esperar o cron).
// Ex.: curl -X POST https://<region>-<project>.cloudfunctions.net/testarVencimentosContasAcademia
// Sem acesso público: exige chamada autenticada por IAM.
exports.testarVencimentosContasAcademia = onRequest({ invoker: "private" }, async (req, res) => {
  const total = await processarVencimentosContasAcademia();
  res.status(200).json({ alertasGerados: total });
});

const appFeedbackFunctions = require("./app-feedback-functions");
exports.registrarFeedbackApp = appFeedbackFunctions.registrarFeedbackApp;

const novoCadastroEmail = require("./novo-cadastro-email");
exports.avisarNovaAcademia = novoCadastroEmail.avisarNovaAcademia;

const manualPlanReminder = require("./manual-plan-reminder");
exports.lembrarCobrancaManual = manualPlanReminder.lembrarCobrancaManual;
exports.testarLembrarCobrancaManual = manualPlanReminder.testarLembrarCobrancaManual;

const auditLogFunctions = require("./audit-log-functions");
exports.auditoriaPagamentos = auditLogFunctions.auditoriaPagamentos;
exports.auditoriaAcademia = auditLogFunctions.auditoriaAcademia;
exports.auditoriaUsuarios = auditLogFunctions.auditoriaUsuarios;
exports.auditoriaPresencas = auditLogFunctions.auditoriaPresencas;
