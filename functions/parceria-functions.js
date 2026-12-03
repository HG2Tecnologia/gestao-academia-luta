"use strict";

/**
 * `academia_parceira` (bool) é um campo de controle interno (HG2) — marca
 * academias com parceria comercial fechada por fora do app. Protegido na
 * regra do Firestore (camposPlanoProtegidos, scripts/migrate-firestore/
 * firestore.rules): só é escrito por nós via Admin SDK/Console, nunca pelo
 * Admin da própria academia.
 *
 * Esta trigger cascateia o efeito de negócio: assim que a flag vira `true`,
 * a academia ganha Sensei PRO de cortesia automaticamente — sem precisar
 * repetir, pra cada parceria nova, o mesmo "set manual de plano_tipo etc."
 * que já fazíamos uma por uma. Usa `plano_origem: "parceria"` (e não
 * "cortesia" genérico) justamente para diferenciar quem ganhou Pro POR
 * CAUSA desta flag de quem ganhou por uma liberação manual pontual (ex.:
 * cortesia de suporte) — assim, ao desmarcar a flag, só revogamos o Pro se
 * ele realmente veio daqui (nunca pisamos numa assinatura real da loja nem
 * numa cortesia manual concedida por outro motivo).
 *
 * Sem `plano_expiracao` (igual a qualquer cortesia/manual — ver nota em
 * iap-reconciliation.js): a rotina diária de reconciliação nunca toca
 * nisso sozinha. Só muda quando a flag mudar de novo.
 */

const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { logger } = require("firebase-functions");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const { _internal } = require("./iap-functions");

const { registrarEventoAssinatura, avisarEventoAssinatura } = _internal;

const db = admin.firestore();

exports.aplicarCortesiaDeParceria = onDocumentWritten(
  "academias/{academiaId}",
  async (event) => {
    const { academiaId } = event.params;
    const antes = event.data.before.exists ? event.data.before.data() : null;
    const depois = event.data.after.exists ? event.data.after.data() : null;
    if (!depois) return; // documento excluído — nada a cascatear

    const eraParceira = antes?.academia_parceira === true;
    const ehParceira = depois?.academia_parceira === true;
    if (eraParceira === ehParceira) return; // flag não mudou nesta escrita

    const academiaRef = db.doc(`academias/${academiaId}`);

    if (ehParceira) {
      // Não pisa numa assinatura real da loja em andamento — só concede
      // cortesia se a academia não estiver com Pro ativo vindo de compra.
      if (depois.plano_tipo === 1 && depois.plano_origem === "loja") {
        logger.info(
          `aplicarCortesiaDeParceria: academia ${academiaId} marcada parceira, mas já tem Pro via loja — não sobrescreve.`,
        );
        return;
      }
      const statusAnterior = depois.plano_status ?? null;
      const jaTemAssinaturaDesde = depois.plano_assinado_em != null;
      await academiaRef.update({
        plano_tipo: 1,
        plano_status: "ativo",
        plano_origem: "parceria",
        plano_renovacao_automatica: false,
        plano_expiracao: FieldValue.delete(),
        plano_produto_id: FieldValue.delete(),
        plano_plataforma: FieldValue.delete(),
        ...(jaTemAssinaturaDesde
          ? {}
          : { plano_assinado_em: new Date().toISOString() }),
      });
      await registrarEventoAssinatura({
        academiaId,
        evento: jaTemAssinaturaDesde ? "renovacao" : "ativacao",
        statusAnterior,
        statusNovo: "ativo",
        origem: "parceria",
      });
      logger.info(`aplicarCortesiaDeParceria: academia ${academiaId} ganhou Pro por parceria.`);
    } else {
      // Só revoga se o Pro atual realmente veio desta flag — nunca deriva
      // uma assinatura real da loja nem uma cortesia manual concedida por
      // outro motivo, mesmo que a parceria tenha acabado.
      if (depois.plano_origem !== "parceria") {
        logger.info(
          `aplicarCortesiaDeParceria: academia ${academiaId} desmarcada parceira, mas Pro atual não veio daqui (origem=${depois.plano_origem}) — não revoga.`,
        );
        return;
      }
      const statusAnterior = depois.plano_status ?? null;
      await academiaRef.update({ plano_tipo: 0, plano_status: "parceria_removida" });
      await registrarEventoAssinatura({
        academiaId,
        evento: "revogado",
        statusAnterior,
        statusNovo: "parceria_removida",
        origem: "parceria",
      });
      await avisarEventoAssinatura({ academiaId, evento: "revogado", status: "parceria_removida" });
      logger.info(`aplicarCortesiaDeParceria: academia ${academiaId} perdeu Pro — parceria removida.`);
    }
  },
);
