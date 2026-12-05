"use strict";

const fs = require("fs");
const path = require("path");
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onMessagePublished } = require("firebase-functions/v2/pubsub");
const { defineSecret } = require("firebase-functions/params");
const { logger } = require("firebase-functions");
const admin = require("firebase-admin");
const {
  SignedDataVerifier,
  Environment,
  VerificationException,
  VerificationStatus,
} = require("@apple/app-store-server-library");
const { google } = require("googleapis");
const { FieldValue } = require("firebase-admin/firestore");
const { GMAIL_APP_PASSWORD, enviarAvisoInterno, renderEmail } = require("./mailer");

const db = admin.firestore();

const BUNDLE_ID = "br.com.hg2tecnologia.senseimanager";
const ANDROID_PACKAGE_NAME = "br.com.hg2tecnologia.senseimanager";
const GOOGLE_PLAY_RTDN_TOPIC = "play-rtdn";

const PRODUTOS_VALIDOS = new Set([
  "br.com.senseimanager.pro.mensal",
  "br.com.senseimanager.pro.trimestral",
  "br.com.senseimanager.pro.anual",
]);

const APPLE_APP_ID = defineSecret("APPLE_APP_ID");
const GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = defineSecret(
  "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"
);

const appleRootCAs = [
  fs.readFileSync(path.join(__dirname, "certs", "AppleRootCA-G3.cer")),
];

// ── Apple: verificação criptográfica (JWS assinado pela Apple) ──────────────
// Única peça que não dá pra cobrir com teste automatizado sem um payload de
// verdade assinado pela Apple — por isso fica isolada e fina, delegando toda
// a verificação (cadeia de certificado, assinatura, ambiente) pra lib oficial
// da Apple. A lógica de negócio fica nas funções mais abaixo, essas sim
// 100% cobertas por teste.
function criarVerificador(environment, appAppleId) {
  return new SignedDataVerifier(
    appleRootCAs,
    true,
    environment,
    BUNDLE_ID,
    appAppleId
  );
}

// A Apple assina cada payload (transação, notificação, renewal info) preso a
// um ambiente (Production/Sandbox) — não dá pra saber qual antes de tentar.
// Tenta produção primeiro; só cai pra sandbox se a lib rejeitar
// especificamente por mismatch de ambiente (nunca por outro motivo).
async function verificarComFallbackDeAmbiente(appAppleId, chamarVerificador) {
  try {
    const decoded = await chamarVerificador(
      criarVerificador(Environment.PRODUCTION, appAppleId)
    );
    return { decoded, ambiente: "production" };
  } catch (e) {
    if (
      e instanceof VerificationException &&
      e.status === VerificationStatus.INVALID_ENVIRONMENT
    ) {
      const decoded = await chamarVerificador(
        criarVerificador(Environment.SANDBOX)
      );
      return { decoded, ambiente: "sandbox" };
    }
    throw e;
  }
}

async function verificarTransacaoApple(jwsTransaction, appAppleId) {
  return verificarComFallbackDeAmbiente(appAppleId, (v) =>
    v.verifyAndDecodeTransaction(jwsTransaction)
  );
}

async function verificarNotificacaoApple(signedPayload, appAppleId) {
  return verificarComFallbackDeAmbiente(appAppleId, (v) =>
    v.verifyAndDecodeNotification(signedPayload)
  );
}

async function verificarRenewalInfoApple(signedRenewalInfo, appAppleId) {
  return verificarComFallbackDeAmbiente(appAppleId, (v) =>
    v.verifyAndDecodeRenewalInfo(signedRenewalInfo)
  );
}

// ── Google Play: verificação da compra via Android Publisher API ────────────
async function verificarCompraAndroid(purchaseToken, serviceAccountJsonRaw) {
  const credentials = JSON.parse(serviceAccountJsonRaw);
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/androidpublisher"],
  });
  const androidpublisher = google.androidpublisher({ version: "v3", auth });
  const { data } = await androidpublisher.purchases.subscriptionsv2.get({
    packageName: ANDROID_PACKAGE_NAME,
    token: purchaseToken,
  });
  return data;
}

// Confirma ("acknowledge") a compra junto à Google — obrigatório em até 3 dias
// pra toda assinatura Android nova, senão o Google reembolsa automaticamente
// (foi exatamente o que quase aconteceu com o Maykon/Dojô Coelho: a compra
// nunca tinha sido reconhecida pelo app). Nunca precisa em renovação — só na
// primeira ativação de cada assinatura. `subscriptionId` aqui é o próprio
// `productId` (nome do produto), que é o que a API v1 de assinaturas espera.
async function confirmarCompraAndroid(purchaseToken, productId, serviceAccountJsonRaw) {
  const credentials = JSON.parse(serviceAccountJsonRaw);
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/androidpublisher"],
  });
  const androidpublisher = google.androidpublisher({ version: "v3", auth });
  await androidpublisher.purchases.subscriptions.acknowledge({
    packageName: ANDROID_PACKAGE_NAME,
    subscriptionId: productId,
    token: purchaseToken,
    requestBody: {},
  });
}

// ── Histórico de assinatura (append-only) ───────────────────────────────────
// Nunca lança: é só auditoria/aviso, uma falha aqui não pode derrubar a
// atualização de verdade do plano que já aconteceu.
async function registrarEventoAssinatura({
  academiaId,
  evento,
  produto,
  plataforma,
  statusAnterior,
  statusNovo,
  origem,
}) {
  try {
    await db.collection("eventos_assinatura").add({
      academiaId,
      evento,
      produto: produto || null,
      plataforma: plataforma || null,
      status_anterior: statusAnterior ?? null,
      status_novo: statusNovo ?? null,
      origem,
      criado_em: FieldValue.serverTimestamp(),
    });
  } catch (e) {
    logger.error("registrarEventoAssinatura: falha ao gravar evento", {
      academiaId, evento, motivo: e.message,
    });
  }
}

const NOME_PRODUTO = {
  "br.com.senseimanager.pro.mensal": "Mensal",
  "br.com.senseimanager.pro.trimestral": "Trimestral",
  "br.com.senseimanager.pro.anual": "Anual",
};
const NOME_DISPOSITIVO = { ios: "iOS", android: "Android" };
const AGORA_OPCOES = { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" };

function nomeProduto(productId) {
  return NOME_PRODUTO[productId] || productId || "—";
}

function formatarDataHora(date) {
  return date.toLocaleString("pt-BR", AGORA_OPCOES);
}

// E-mail pra equipe HG2 quando um assinante precisa de atenção (cancelou,
// falhou cobrança, foi reembolsado ou expirou) — nunca em renovação normal,
// só o que vale a pena olhar. Mesmo padrão "melhor esforço" dos outros
// e-mails internos: falha de envio só loga, nunca interrompe nada.
const TITULO_EVENTO_ATENCAO = {
  falha_cobranca: "Falha na cobrança da assinatura",
  cancelamento: "Assinatura cancelada (ativa até expirar)",
  revogado: "Assinatura revogada",
};

async function avisarEventoAssinatura({ academiaId, evento, status, plataforma }) {
  try {
    const academiaSnap = await db.doc(`academias/${academiaId}`).get();
    const academia = academiaSnap.data() || {};
    const nome = academia.nome || "—";
    const telefone = academia.telefone || "não informado";
    const titulo = TITULO_EVENTO_ATENCAO[evento] || "Evento de assinatura";
    const { text, html } = renderEmail({
      titulo,
      subtitulo: nome,
      corFaixa: "#dc2626",
      linhas: [
        ["Academia", nome],
        ["Telefone", telefone],
        ...(plataforma ? [["Dispositivo", NOME_DISPOSITIVO[plataforma] || plataforma]] : []),
        ["Quando", formatarDataHora(new Date())],
        ["Status", status],
        ["ID da academia", academiaId],
      ],
    });
    await enviarAvisoInterno({ subject: `${titulo}: ${nome}`, text, html });
  } catch (e) {
    logger.error("avisarEventoAssinatura: falha ao enviar e-mail", {
      academiaId, evento, motivo: e.message,
    });
  }
}

// E-mail de compra/renovação/troca de plano — só é chamado depois que a
// transação já foi confirmada de verdade com a Apple/Google (o mesmo
// requisito de `processarAtivacaoAssinatura`, que é quem chama esta
// função). Nunca lança: aviso é melhor-esforço, igual aos outros.
const TITULO_EVENTO_COMPRA = {
  ativacao: "Nova assinatura",
  renovacao: "Renovação de assinatura",
  troca_plano: "Troca de plano",
};

async function avisarCompraAssinatura({ academiaId, evento, nomeAcademia, productId, plataforma, expiresAtMs }) {
  try {
    const titulo = TITULO_EVENTO_COMPRA[evento] || "Assinatura";
    const plano = nomeProduto(productId);
    const dispositivo = NOME_DISPOSITIVO[plataforma] || plataforma || "—";
    const { text, html } = renderEmail({
      titulo,
      subtitulo: nomeAcademia,
      corFaixa: "#15803d",
      linhas: [
        ["Academia", nomeAcademia],
        ["Plano", plano],
        ["Dispositivo", dispositivo],
        [evento === "renovacao" ? "Renovado em" : "Confirmado em", formatarDataHora(new Date())],
        ["Válido até", expiresAtMs ? formatarDataHora(new Date(expiresAtMs)) : "—"],
        ["ID da academia", academiaId],
      ],
    });
    await enviarAvisoInterno({ subject: `${titulo}: ${nomeAcademia} (${plano})`, text, html });
  } catch (e) {
    logger.error("avisarCompraAssinatura: falha ao enviar e-mail", {
      academiaId, evento, motivo: e.message,
    });
  }
}

// ── Núcleo comum: valida os dados já verificados e grava no Firestore ───────
// Só é chamado depois que a assinatura/transação já foi confirmada como
// genuína (Apple ou Google) — aqui só restam as regras de negócio. Cobre
// tanto a primeira ativação (chamada pelo app) quanto uma renovação
// detectada via webhook — é a mesma operação de negócio nos dois casos.
// `origemEvento` é só pra auditoria em `eventos_assinatura` (quem disparou
// essa ativação) — nunca confundir com `plano_origem` (gravado sempre como
// "loja" aqui, porque só chega até aqui quem já validou de verdade com a
// Apple/Google).
async function processarAtivacaoAssinatura({
  academiaId,
  productId,
  plataforma,
  ambiente,
  expiresAtMs,
  transactionId,
  originalTransactionId,
  renovacaoAutomatica,
  origemEvento = "app",
}) {
  if (!PRODUTOS_VALIDOS.has(productId)) {
    throw new HttpsError("invalid-argument", "Produto desconhecido.");
  }
  if (!expiresAtMs || expiresAtMs < Date.now()) {
    throw new HttpsError("permission-denied", "Assinatura expirada.");
  }

  const academiaRef = db.doc(`academias/${academiaId}`);
  const academiaSnap = await academiaRef.get();
  if (!academiaSnap.exists) {
    throw new HttpsError("not-found", "Academia não encontrada.");
  }
  const statusAnterior = academiaSnap.data()?.plano_status ?? null;
  const produtoAnterior = academiaSnap.data()?.plano_produto_id ?? null;
  const nomeAcademia = academiaSnap.data()?.nome || "—";
  const jaTemAssinaturaDesde =
    academiaSnap.data()?.plano_assinado_em != null;
  // Mesma transação de "renovação" pode na verdade ser uma troca de plano
  // (upgrade/downgrade) — só é renovação de verdade quando o produto não mudou.
  const evento = !jaTemAssinaturaDesde
    ? "ativacao"
    : produtoAnterior && produtoAnterior !== productId
      ? "troca_plano"
      : "renovacao";

  const agora = new Date();
  await academiaRef.update({
    plano_tipo: 1,
    plano_status: "ativo",
    plano_origem: "loja",
    plano_renovacao_automatica: renovacaoAutomatica ?? true,
    plano_expiracao: new Date(expiresAtMs).toISOString(),
    plano_produto_id: productId,
    plano_plataforma: plataforma,
    plano_ambiente: ambiente,
    plano_transaction_id: transactionId || null,
    plano_original_transaction_id: originalTransactionId || null,
    ...(jaTemAssinaturaDesde
      ? {}
      : { plano_assinado_em: agora.toISOString() }),
  });

  await registrarEventoAssinatura({
    academiaId,
    evento,
    produto: productId,
    plataforma,
    statusAnterior,
    statusNovo: "ativo",
    origem: origemEvento,
  });
  await avisarCompraAssinatura({
    academiaId, evento, nomeAcademia, productId, plataforma, expiresAtMs,
  });

  logger.info(
    `processarAtivacaoAssinatura: academia ${academiaId} ativada (${plataforma}/${ambiente}, produto ${productId})`
  );
  return { ok: true, ambiente };
}

// Atualiza só o "estado de superfície" da assinatura (ex.: usuário desligou
// o auto-renew, ou entrou em período de carência de cobrança) — sem mexer em
// plano_tipo/plano_expiracao, porque o acesso continua válido até a data que
// já está gravada.
async function atualizarStatusAssinatura({
  academiaId,
  status,
  renovacaoAutomatica,
  plataforma,
  origemEvento = "webhook",
}) {
  const academiaRef = db.doc(`academias/${academiaId}`);
  const academiaSnap = await academiaRef.get();
  const statusAnterior = academiaSnap.data()?.plano_status ?? null;

  const update = { plano_status: status };
  if (renovacaoAutomatica !== undefined) {
    update.plano_renovacao_automatica = renovacaoAutomatica;
  }
  await academiaRef.update(update);
  logger.info(`atualizarStatusAssinatura: academia ${academiaId} -> ${status}`);

  await registrarEventoAssinatura({
    academiaId,
    evento: "status_atualizado",
    statusAnterior,
    statusNovo: status,
    origem: origemEvento,
  });
  if (status === "periodo_carencia") {
    await avisarEventoAssinatura({ academiaId, evento: "falha_cobranca", status, plataforma });
  } else if (status === "cancelado_ate_expirar") {
    await avisarEventoAssinatura({ academiaId, evento: "cancelamento", status, plataforma });
  }
}

// Revoga o Pro imediatamente — usado em reembolso/revogação (não espera a
// data de expiração, porque o pagamento já não é mais válido) e em
// expiração definitiva (fim do período de carência sem sucesso de cobrança).
async function revogarAssinatura({ academiaId, status, plataforma, origemEvento = "webhook" }) {
  const academiaRef = db.doc(`academias/${academiaId}`);
  const academiaSnap = await academiaRef.get();
  const statusAnterior = academiaSnap.data()?.plano_status ?? null;

  await academiaRef.update({
    plano_tipo: 0,
    plano_status: status,
  });
  logger.info(`revogarAssinatura: academia ${academiaId} -> ${status}`);

  await registrarEventoAssinatura({
    academiaId,
    evento: "revogado",
    statusAnterior,
    statusNovo: status,
    origem: origemEvento,
  });
  await avisarEventoAssinatura({ academiaId, evento: "revogado", status, plataforma });
}

async function buscarAcademiaPorOriginalTransactionId(originalTransactionId) {
  if (!originalTransactionId) return null;
  const snap = await db
    .collection("academias")
    .where("plano_original_transaction_id", "==", originalTransactionId)
    .limit(1)
    .get();
  if (snap.empty) return null;
  return snap.docs[0].id;
}

// ── Roteamento por tipo de notificação (puro — sem chamar Apple/Google) ─────
// Separado da verificação criptográfica de propósito: essa parte é 100%
// nossa regra de negócio, então é a que cobrimos com teste automatizado
// (passando dados já "verificados" direto). A verificação em si
// (processarNotificacaoApple/processarNotificacaoGooglePlay, abaixo) é só
// quem decodifica o JWS/consulta a API e repassa pra cá.
//
// Limitação conhecida: assinaturas ativadas ANTES desta correção (sem
// plano_original_transaction_id salvo) não são encontradas aqui — só voltam
// a sincronizar quando passarem de novo pelo fluxo validado (nova compra ou
// restauração). Documentado também em listar-assinaturas-pro.js.
async function rotearNotificacaoAssinatura({
  notificationType,
  originalTransactionId,
  productId,
  plataforma,
  ambiente,
  expiresAtMs,
  transactionId,
  renovacaoAutomatica,
  origemEvento = "webhook",
}) {
  const academiaId = await buscarAcademiaPorOriginalTransactionId(
    originalTransactionId
  );
  if (!academiaId) {
    logger.info(
      `rotearNotificacaoAssinatura: nenhuma academia para originalTransactionId ${originalTransactionId}`
    );
    return;
  }

  switch (notificationType) {
    case "DID_RENEW":
    case "SUBSCRIBED":
    // Troca de plano (ex.: mensal -> anual). No upgrade imediato a Apple já
    // manda a transação nova (produto/expiração atualizados) nessa mesma
    // notificação; no downgrade/crossgrade (só vale na próxima renovação)
    // ela ainda reflete o plano atual — nos dois casos é seguro tratar
    // igual a uma renovação normal.
    case "DID_CHANGE_RENEWAL_PREF":
    // Reembolso que a Apple decidiu reverter (devolveu o dinheiro de volta
    // pro comerciante) — o assinante recupera o acesso. Sem isso, uma conta
    // revogada por REFUND ficava revogada pra sempre mesmo a Apple
    // desfazendo o reembolso depois.
    case "REFUND_REVERSED":
    // Extensão de cortesia dada pela Apple (ex.: compensação por instabilidade
    // da loja) — muda a data de expiração sem o assinante ter feito nada.
    case "RENEWAL_EXTENDED":
    case "RENEWAL_EXTENSION":
      await processarAtivacaoAssinatura({
        academiaId,
        productId,
        plataforma,
        ambiente,
        expiresAtMs,
        transactionId,
        originalTransactionId,
        renovacaoAutomatica,
        origemEvento,
      });
      break;
    case "DID_CHANGE_RENEWAL_STATUS":
      await atualizarStatusAssinatura({
        academiaId,
        status: renovacaoAutomatica === false ? "cancelado_ate_expirar" : "ativo",
        renovacaoAutomatica,
        plataforma,
        origemEvento,
      });
      break;
    case "DID_FAIL_TO_RENEW":
      await atualizarStatusAssinatura({ academiaId, status: "periodo_carencia", plataforma, origemEvento });
      break;
    case "GRACE_PERIOD_EXPIRED":
    case "EXPIRED":
      await revogarAssinatura({ academiaId, status: "expirado", plataforma, origemEvento });
      break;
    case "REFUND":
    case "REVOKE":
      await revogarAssinatura({ academiaId, status: "reembolsado", plataforma, origemEvento });
      break;
    default:
      logger.info(
        `rotearNotificacaoAssinatura: notificationType ${notificationType} sem tratamento específico, ignorado`
      );
  }
}

// ── Processamento de notificações da Apple (App Store Server Notifications V2) ──
async function processarNotificacaoApple(decoded, appAppleId, origemEvento = "webhook") {
  const { notificationType, data } = decoded;
  if (!data?.signedTransactionInfo) {
    logger.info(
      `processarNotificacaoApple: ${notificationType} sem signedTransactionInfo, ignorado`
    );
    return;
  }

  const { decoded: transacao } = await verificarTransacaoApple(
    data.signedTransactionInfo,
    appAppleId
  );

  let renovacaoAutomatica;
  if (data.signedRenewalInfo) {
    try {
      const { decoded: renewalInfo } = await verificarRenewalInfoApple(
        data.signedRenewalInfo,
        appAppleId
      );
      renovacaoAutomatica = renewalInfo.autoRenewStatus === 1;
    } catch (e) {
      logger.warn("processarNotificacaoApple: falha ao verificar renewalInfo", e);
    }
  }

  await rotearNotificacaoAssinatura({
    notificationType,
    originalTransactionId: transacao.originalTransactionId,
    productId: transacao.productId,
    plataforma: "ios",
    ambiente: transacao.environment === "Production" ? "production" : "sandbox",
    expiresAtMs: transacao.expiresDate,
    transactionId: transacao.transactionId,
    renovacaoAutomatica,
    origemEvento,
  });
}

// ── Processamento de notificações do Google Play (RTDN) ─────────────────────
// Mapeia subscriptionState pro mesmo vocabulário de notificationType da
// Apple, pra reaproveitar o roteamento acima sem duplicar a lógica.
const SUBSCRIPTION_STATE_PARA_NOTIFICATION_TYPE = {
  SUBSCRIPTION_STATE_ACTIVE: "DID_RENEW",
  SUBSCRIPTION_STATE_CANCELED: "DID_CHANGE_RENEWAL_STATUS",
  SUBSCRIPTION_STATE_IN_GRACE_PERIOD: "DID_FAIL_TO_RENEW",
  SUBSCRIPTION_STATE_ON_HOLD: "DID_FAIL_TO_RENEW",
  SUBSCRIPTION_STATE_EXPIRED: "EXPIRED",
  SUBSCRIPTION_STATE_REVOKED: "REVOKE",
  // Google permite o assinante pausar a assinatura (fica sem cobrar e sem
  // acesso até ele mesmo retomar) — sem acesso válido nesse meio tempo,
  // então trata igual a uma expiração; quando retomar, o próximo
  // SUBSCRIPTION_STATE_ACTIVE reativa normalmente.
  SUBSCRIPTION_STATE_PAUSED: "EXPIRED",
};

async function processarNotificacaoGooglePlay(purchaseToken, serviceAccountJson, origemEvento = "webhook") {
  const compra = await verificarCompraAndroid(purchaseToken, serviceAccountJson);
  const item = (compra.lineItems || [])[0];
  const renovacaoAutomatica = !!item?.autoRenewingPlan?.autoRenewEnabled;
  const notificationType =
    SUBSCRIPTION_STATE_PARA_NOTIFICATION_TYPE[compra.subscriptionState];
  if (!notificationType) {
    logger.info(
      `processarNotificacaoGooglePlay: subscriptionState ${compra.subscriptionState} sem tratamento específico`
    );
    return;
  }
  if (notificationType === "DID_CHANGE_RENEWAL_STATUS") {
    // Cancelado continua ativo até expirar — o roteamento só muda o status
    // de superfície, então não precisa dos dados de reativação.
    await rotearNotificacaoAssinatura({
      notificationType,
      originalTransactionId: purchaseToken,
      renovacaoAutomatica: false,
      plataforma: "android",
      origemEvento,
    });
    return;
  }
  if (!item && notificationType === "DID_RENEW") return;

  await rotearNotificacaoAssinatura({
    notificationType,
    originalTransactionId: purchaseToken,
    productId: item?.productId,
    plataforma: "android",
    ambiente: compra.testPurchase ? "sandbox" : "production",
    expiresAtMs: item?.expiryTime ? new Date(item.expiryTime).getTime() : 0,
    origemEvento,
    transactionId: item?.latestSuccessfulOrderId || null,
    renovacaoAutomatica,
  });
}

// ── Cloud Functions expostas ─────────────────────────────────────────────────

exports.ativarAssinaturaIOS = onCall(
  { secrets: [APPLE_APP_ID, GMAIL_APP_PASSWORD], region: "us-central1" },
  async (request) => {
    if (!request.auth?.uid) {
      throw new HttpsError("unauthenticated", "Não autenticado.");
    }
    const { academiaId, jwsTransaction } = request.data || {};
    if (!academiaId || !jwsTransaction) {
      throw new HttpsError("invalid-argument", "Dados da compra incompletos.");
    }

    let decoded, ambiente;
    try {
      const appAppleId = Number(APPLE_APP_ID.value()) || undefined;
      const resultado = await verificarTransacaoApple(
        jwsTransaction,
        appAppleId
      );
      decoded = resultado.decoded;
      ambiente = resultado.ambiente;
    } catch (e) {
      logger.error("ativarAssinaturaIOS: falha ao verificar transação", e);
      throw new HttpsError(
        "permission-denied",
        "Não foi possível validar a compra junto à Apple."
      );
    }

    if (decoded.bundleId !== BUNDLE_ID) {
      throw new HttpsError("permission-denied", "Aplicativo não corresponde.");
    }
    if (decoded.revocationDate) {
      throw new HttpsError(
        "permission-denied",
        "Essa transação foi revogada/reembolsada."
      );
    }

    return processarAtivacaoAssinatura({
      academiaId,
      productId: decoded.productId,
      plataforma: "ios",
      ambiente,
      expiresAtMs: decoded.expiresDate,
      transactionId: decoded.transactionId,
      originalTransactionId: decoded.originalTransactionId,
    });
  }
);

const ESTADOS_ANDROID_INVALIDOS = new Set([
  "SUBSCRIPTION_STATE_EXPIRED",
  "SUBSCRIPTION_STATE_REVOKED",
  "SUBSCRIPTION_STATE_PENDING",
]);

exports.ativarAssinaturaAndroid = onCall(
  { secrets: [GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, GMAIL_APP_PASSWORD], region: "us-central1" },
  async (request) => {
    if (!request.auth?.uid) {
      throw new HttpsError("unauthenticated", "Não autenticado.");
    }
    const { academiaId, purchaseToken } = request.data || {};
    if (!academiaId || !purchaseToken) {
      throw new HttpsError("invalid-argument", "Dados da compra incompletos.");
    }

    let compra;
    try {
      compra = await verificarCompraAndroid(
        purchaseToken,
        GOOGLE_PLAY_SERVICE_ACCOUNT_JSON.value()
      );
    } catch (e) {
      logger.error("ativarAssinaturaAndroid: falha ao verificar compra", e);
      throw new HttpsError(
        "permission-denied",
        "Não foi possível validar a compra junto à Google Play."
      );
    }

    if (ESTADOS_ANDROID_INVALIDOS.has(compra.subscriptionState)) {
      throw new HttpsError("permission-denied", "Assinatura inválida.");
    }
    const item = (compra.lineItems || [])[0];
    if (!item) {
      throw new HttpsError("permission-denied", "Assinatura sem item válido.");
    }

    if (compra.acknowledgementState === "ACKNOWLEDGEMENT_STATE_PENDING") {
      try {
        await confirmarCompraAndroid(
          purchaseToken,
          item.productId,
          GOOGLE_PLAY_SERVICE_ACCOUNT_JSON.value()
        );
      } catch (e) {
        // Não impede a ativação (o assinante já pagou e já validamos a
        // compra) — só loga, pra não deixar a confirmação pendente passar
        // batido e virar reembolso automático em 3 dias.
        logger.error("ativarAssinaturaAndroid: falha ao confirmar (acknowledge) a compra", {
          academiaId, motivo: e.message,
        });
      }
    }

    return processarAtivacaoAssinatura({
      academiaId,
      productId: item.productId,
      plataforma: "android",
      ambiente: compra.testPurchase ? "sandbox" : "production",
      expiresAtMs: item.expiryTime ? new Date(item.expiryTime).getTime() : 0,
      transactionId: item.latestSuccessfulOrderId || null,
      originalTransactionId: purchaseToken,
      renovacaoAutomatica: !!item.autoRenewingPlan?.autoRenewEnabled,
    });
  }
);

// Ferramenta de operação pontual — nunca chamada pelo app. Cobre o caso de
// uma assinatura Android que foi liberada na mão (ex.: `ativarAssinaturaAndroid`
// falhou/nunca rodou) e cujo academia doc, por isso, nunca ganhou
// `plano_original_transaction_id`: sem esse vínculo, nem a reconciliação
// diária (iap-reconciliation.js) nem o webhook de renovação (RTDN) acham essa
// academia, e o cron chega a REVOGAR o acesso quando `plano_expiracao` vencer
// mesmo que a assinatura continue ativa e sendo cobrada de verdade no Google
// (caso real: Maykon/Dojô Coelho, dez/2026). Restrita ao UID do operador HG2
// porque isso concede Pro a qualquer academiaId só com um purchase token —
// não é uma ação que um Admin de academia deveria poder chamar.
const OPERADOR_HG2_UID = "UeGG24T5KFVnWXIJEFYi5YU7Er93";

exports.vincularCompraAndroidManual = onCall(
  { secrets: [GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, GMAIL_APP_PASSWORD], region: "us-central1" },
  async (request) => {
    if (request.auth?.uid !== OPERADOR_HG2_UID) {
      throw new HttpsError("permission-denied", "Sem permissão.");
    }
    const { academiaId, purchaseToken, productId } = request.data || {};
    if (!academiaId || !purchaseToken) {
      throw new HttpsError("invalid-argument", "academiaId e purchaseToken são obrigatórios.");
    }

    let compra;
    try {
      compra = await verificarCompraAndroid(
        purchaseToken,
        GOOGLE_PLAY_SERVICE_ACCOUNT_JSON.value()
      );
    } catch (e) {
      logger.error("vincularCompraAndroidManual: falha ao verificar compra", e);
      throw new HttpsError(
        "permission-denied",
        "Não foi possível validar a compra junto à Google Play."
      );
    }

    if (ESTADOS_ANDROID_INVALIDOS.has(compra.subscriptionState)) {
      throw new HttpsError(
        "permission-denied",
        `Assinatura não está ativa (subscriptionState=${compra.subscriptionState}).`
      );
    }
    const item = (compra.lineItems || [])[0];
    if (!item) {
      throw new HttpsError("permission-denied", "Assinatura sem item válido.");
    }
    if (productId && item.productId !== productId) {
      throw new HttpsError(
        "invalid-argument",
        `productId informado (${productId}) não bate com o da Google Play (${item.productId}).`
      );
    }

    if (compra.acknowledgementState === "ACKNOWLEDGEMENT_STATE_PENDING") {
      try {
        await confirmarCompraAndroid(
          purchaseToken,
          item.productId,
          GOOGLE_PLAY_SERVICE_ACCOUNT_JSON.value()
        );
      } catch (e) {
        logger.error("vincularCompraAndroidManual: falha ao confirmar (acknowledge) a compra", {
          academiaId, motivo: e.message,
        });
      }
    }

    const resultado = await processarAtivacaoAssinatura({
      academiaId,
      productId: item.productId,
      plataforma: "android",
      ambiente: compra.testPurchase ? "sandbox" : "production",
      expiresAtMs: item.expiryTime ? new Date(item.expiryTime).getTime() : 0,
      transactionId: item.latestSuccessfulOrderId || null,
      originalTransactionId: purchaseToken,
      renovacaoAutomatica: !!item.autoRenewingPlan?.autoRenewEnabled,
      origemEvento: "manual",
    });

    logger.info("vincularCompraAndroidManual: vínculo gravado", {
      academiaId,
      operador: request.auth.uid,
      subscriptionState: compra.subscriptionState,
      expiresAt: item.expiryTime,
    });

    return {
      ...resultado,
      produto: item.productId,
      expiresAt: item.expiryTime || null,
      subscriptionState: compra.subscriptionState,
    };
  }
);

// Configurar em: App Store Connect → app → App Information →
// App Store Server Notifications → URL de produção/sandbox (V2).
// Sempre responde 200 (mesmo em erro interno, só loga) — mesmo padrão do
// webhookAsaas, pra não fazer a Apple reenviar em loop.
exports.webhookAppStoreNotifications = onRequest(
  { secrets: [APPLE_APP_ID, GMAIL_APP_PASSWORD], region: "us-central1" },
  async (req, res) => {
    try {
      const signedPayload = req.body?.signedPayload;
      if (!signedPayload) {
        res.status(200).send("OK");
        return;
      }
      const appAppleId = Number(APPLE_APP_ID.value()) || undefined;
      const { decoded } = await verificarNotificacaoApple(
        signedPayload,
        appAppleId
      );
      await processarNotificacaoApple(decoded, appAppleId);
    } catch (e) {
      logger.error("webhookAppStoreNotifications: erro ao processar", e);
    }
    res.status(200).send("OK");
  }
);

// Configurar em: Google Cloud Console → Pub/Sub → criar tópico "play-rtdn" →
// Play Console → app → Monetização → Notificações em tempo real → apontar
// pra esse tópico. A function se inscreve nele automaticamente no deploy.
exports.webhookGooglePlayNotifications = onMessagePublished(
  {
    topic: GOOGLE_PLAY_RTDN_TOPIC,
    secrets: [GOOGLE_PLAY_SERVICE_ACCOUNT_JSON, GMAIL_APP_PASSWORD],
    region: "us-central1",
  },
  async (event) => {
    try {
      const payload = event.data.message.json;
      const purchaseToken = payload?.subscriptionNotification?.purchaseToken;
      if (!purchaseToken) {
        logger.info(
          "webhookGooglePlayNotifications: evento ignorado (sem subscriptionNotification)",
          payload
        );
        return;
      }
      await processarNotificacaoGooglePlay(
        purchaseToken,
        GOOGLE_PLAY_SERVICE_ACCOUNT_JSON.value()
      );
    } catch (e) {
      logger.error("webhookGooglePlayNotifications: erro ao processar", e);
    }
  }
);

exports._internal = {
  processarAtivacaoAssinatura,
  atualizarStatusAssinatura,
  revogarAssinatura,
  registrarEventoAssinatura,
  avisarEventoAssinatura,
  avisarCompraAssinatura,
  buscarAcademiaPorOriginalTransactionId,
  rotearNotificacaoAssinatura,
  processarNotificacaoApple,
  processarNotificacaoGooglePlay,
  verificarTransacaoApple,
  verificarCompraAndroid,
  confirmarCompraAndroid,
  PRODUTOS_VALIDOS,
  BUNDLE_ID,
  SUBSCRIPTION_STATE_PARA_NOTIFICATION_TYPE,
};
