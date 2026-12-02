"use strict";

const { defineSecret } = require("firebase-functions/params");
const nodemailer = require("nodemailer");

// Conta Gmail/Workspace que envia os avisos internos (e também os recebe).
const REMETENTE = "admin@hg2tecnologia.com.br";
const DESTINO = "admin@hg2tecnologia.com.br";

// Senha de app do Google (não é a senha da conta). Gravada com:
//   firebase functions:secrets:set GMAIL_APP_PASSWORD
// Toda function que enviar e-mail precisa listar este secret em `secrets`.
const GMAIL_APP_PASSWORD = defineSecret("GMAIL_APP_PASSWORD");

function esc(valor) {
  return String(valor ?? "—")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Template único pros avisos internos — tabelas com estilo inline (nada de
 * `<style>` em bloco nem CSS externo), porque é o que renderiza igual tanto
 * no Gmail quanto no Outlook/Outlook.com. `linhas` é uma lista de pares
 * [rótulo, valor]; `corFaixa` é só a lasquinha de cor no topo do card (usa a
 * cor da marca por padrão, mas dá pra mudar pra sinalizar gravidade).
 */
function renderEmail({ titulo, subtitulo, linhas, corFaixa = "#C9A020" }) {
  const linhasHtml = linhas
    .map(
      ([label, valor]) => `<tr>
          <td style="padding:7px 10px;color:#6b7280;font-size:13px;font-family:Helvetica,Arial,sans-serif;white-space:nowrap;vertical-align:top;border-bottom:1px solid #f3f4f6;">${esc(label)}</td>
          <td style="padding:7px 10px;color:#111827;font-size:13px;font-family:Helvetica,Arial,sans-serif;font-weight:700;vertical-align:top;border-bottom:1px solid #f3f4f6;">${esc(valor)}</td>
        </tr>`,
    )
    .join("");

  const text =
    `${titulo}${subtitulo ? ` — ${subtitulo}` : ""}\n\n` +
    linhas.map(([label, valor]) => `${label}: ${valor ?? "—"}`).join("\n") +
    "\n";

  const html = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
  <body style="margin:0;padding:0;background:#f3f4f6;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;">
      <tr>
        <td align="center" style="padding:24px 16px;">
          <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="width:480px;max-width:100%;background:#ffffff;border-radius:10px;border:1px solid #e5e7eb;">
            <tr><td style="background:${corFaixa};height:6px;border-radius:10px 10px 0 0;line-height:6px;font-size:0;">&nbsp;</td></tr>
            <tr>
              <td style="padding:22px 24px 4px 24px;font-family:Helvetica,Arial,sans-serif;">
                <div style="font-size:11px;letter-spacing:.08em;color:#9ca3af;text-transform:uppercase;font-weight:700;">Sensei Manager</div>
                <div style="font-size:18px;font-weight:800;color:#111827;margin-top:4px;">${esc(titulo)}</div>
                ${subtitulo ? `<div style="font-size:13px;color:#6b7280;margin-top:2px;">${esc(subtitulo)}</div>` : ""}
              </td>
            </tr>
            <tr>
              <td style="padding:14px 14px 20px 14px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;">${linhasHtml}</table>
              </td>
            </tr>
          </table>
          <div style="font-family:Helvetica,Arial,sans-serif;font-size:11px;color:#9ca3af;margin-top:12px;">Aviso automático — gestão interna HG2.</div>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { text, html };
}

/** Envia um aviso interno da HG2 para a própria HG2. Lança em caso de falha. */
async function enviarAvisoInterno({ subject, text, html }) {
  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: REMETENTE, pass: GMAIL_APP_PASSWORD.value() },
  });
  await transporter.sendMail({
    from: `Sensei <${REMETENTE}>`,
    to: DESTINO,
    subject,
    text,
    html,
  });
}

module.exports = { GMAIL_APP_PASSWORD, enviarAvisoInterno, renderEmail, esc };
