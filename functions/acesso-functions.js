"use strict";

/**
 * Grava em cada academia se ela tem acesso (`acesso_liberado`, `acesso_motivo`).
 * Só informa: o bloqueio depende também da chave `config/geral.bloqueio_ativo`
 * estar `true`, conferida por quem aplica a trava (app, web e regras).
 */

const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { logger } = require("firebase-functions");
const admin = require("firebase-admin");
const { avaliarAcesso, diasDeTrial } = require("./domain/acesso-academia");

const db = () => admin.firestore();

async function lerTrialDias() {
  return diasDeTrial((await db().doc("config/geral").get()).data());
}

/** Escreve só quando muda: é o que impede o gatilho de se chamar sem fim. */
async function gravarSeMudou(ref, academia, opcoes) {
  const { liberado, motivo } = avaliarAcesso(academia, opcoes);
  if (academia.acesso_liberado === liberado && academia.acesso_motivo === motivo) {
    return false;
  }
  await ref.update({ acesso_liberado: liberado, acesso_motivo: motivo });
  return true;
}

async function recalcularTodas(agora = new Date()) {
  const trialDias = await lerTrialDias();
  const academias = await db().collection("academias").get();
  const resumo = { total: academias.size, alteradas: 0, bloqueadas: 0, falhas: 0 };

  for (const doc of academias.docs) {
    try {
      if (!avaliarAcesso(doc.data(), { trialDias, agora }).liberado) resumo.bloqueadas++;
      if (await gravarSeMudou(doc.ref, doc.data(), { trialDias, agora })) resumo.alteradas++;
    } catch (e) {
      // Uma academia com problema (ex.: excluída no meio) não para as demais.
      resumo.falhas++;
      logger.warn("recalcularTodas: falha numa academia", { academiaId: doc.id, motivo: e.message });
    }
  }
  return resumo;
}

// Assinou, renovou ou perdeu o plano: o acesso acompanha na hora.
exports.atualizarAcessoDaAcademia = onDocumentWritten(
  "academias/{academiaId}",
  async (event) => {
    const depois = event.data.after;
    if (!depois.exists) return;
    await gravarSeMudou(depois.ref, depois.data(), { trialDias: await lerTrialDias() });
  },
);

// Fim de teste e expiração acontecem pelo relógio, sem nenhuma escrita.
exports.recalcularAcessos = onSchedule(
  { schedule: "every 60 minutes", timeoutSeconds: 540 },
  async () => {
    logger.info("Acessos recalculados", await recalcularTodas());
  },
);

exports._internal = { gravarSeMudou, recalcularTodas };
