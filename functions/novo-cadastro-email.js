"use strict";

const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { logger } = require("firebase-functions");
const { GMAIL_APP_PASSWORD, enviarAvisoInterno, renderEmail } = require("./mailer");

function montarEmail(academiaId, academia) {
  const nome = academia.nome || "—";
  const email = academia.email || "—";
  const telefone = academia.telefone || "não informado";
  const { text, html } = renderEmail({
    titulo: "Nova academia cadastrada",
    subtitulo: nome,
    corFaixa: "#2563eb",
    linhas: [
      ["Academia", nome],
      ["E-mail", email],
      ["Telefone", telefone],
      ["ID", academiaId],
    ],
  });
  return { subject: `Nova academia no Sensei: ${nome}`, text, html };
}

/**
 * Avisa a HG2 por e-mail quando uma academia se cadastra. Trigger no
 * documento `academias/{id}`, então vale para qualquer origem de cadastro
 * (app ou web). Falha de e-mail nunca derruba nem repete o cadastro.
 */
exports.avisarNovaAcademia = onDocumentCreated(
  { document: "academias/{academiaId}", secrets: [GMAIL_APP_PASSWORD] },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    const academiaId = event.params.academiaId;
    try {
      await enviarAvisoInterno(montarEmail(academiaId, snap.data()));
      logger.info("Aviso de nova academia enviado", { academiaId });
    } catch (error) {
      logger.error("Falha ao enviar aviso de nova academia", {
        academiaId, motivo: error.message,
      });
    }
  },
);

exports._montarEmail = montarEmail;
