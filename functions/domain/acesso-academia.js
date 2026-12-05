"use strict";

// Regra pura (sem Firestore) de quem pode usar o app: 30 dias de teste a partir
// do cadastro; depois, só com plano ativo. Vale para a academia inteira.

const DIA_MS = 24 * 60 * 60 * 1000;
const TRIAL_DIAS_PADRAO = 30;

/** Aceita Timestamp do Firestore, Date ou texto ISO. Devolve `null` se não der. */
function paraData(valor) {
  if (!valor) return null;
  const data = typeof valor.toDate === "function" ? valor.toDate() : new Date(valor);
  return Number.isNaN(data.getTime()) ? null : data;
}

/** Mesmo critério de `config/geral.trial_dias` usado pelo app. */
function diasDeTrial(config) {
  const dias = Math.trunc(Number(config?.trial_dias));
  return dias > 0 ? dias : TRIAL_DIAS_PADRAO;
}

/** Mesmo critério de `PlanService.isPro` no app. */
function planoAtivo(academia, agora) {
  if (!(academia.plano_tipo >= 1)) return false;
  if (academia.plano_status === "periodo_carencia") return true;
  const expiracao = paraData(academia.plano_expiracao);
  return !expiracao || expiracao > agora;
}

/** @returns {{liberado: boolean, motivo: "plano"|"teste"|"sem_data_de_cadastro"|"sem_assinatura"}} */
function avaliarAcesso(academia, { trialDias = TRIAL_DIAS_PADRAO, agora = new Date() } = {}) {
  if (planoAtivo(academia, agora)) return { liberado: true, motivo: "plano" };

  const criadoEm = paraData(academia.criado_em);
  // Sem data não há como contar o prazo: libera e deixa visível para correção,
  // em vez de derrubar uma academia por falta de dado.
  if (!criadoEm) return { liberado: true, motivo: "sem_data_de_cadastro" };
  if (agora - criadoEm < trialDias * DIA_MS) return { liberado: true, motivo: "teste" };

  return { liberado: false, motivo: "sem_assinatura" };
}

module.exports = { TRIAL_DIAS_PADRAO, paraData, diasDeTrial, planoAtivo, avaliarAcesso };
