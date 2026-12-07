"use strict";

const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onRequest } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const admin = require("firebase-admin");
const { GMAIL_APP_PASSWORD, enviarAvisoInterno, esc } = require("./mailer");

const db = admin.firestore();

function formatarData(iso) {
  if (!iso) return "sem data de vencimento";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "sem data de vencimento";
  return d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

function diasRestantes(iso) {
  if (!iso) return null;
  const expira = new Date(iso);
  if (Number.isNaN(expira.getTime())) return null;
  return Math.ceil((expira.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
}

function montarEmail(academias) {
  const linhasHtml = academias
    .map(({ nome, telefone, academiaId, plano_expiracao }) => {
      const dias = diasRestantes(plano_expiracao);
      const statusTexto =
        dias == null
          ? ""
          : dias < 0
            ? ` — venceu há ${Math.abs(dias)} dia(s)`
            : dias === 0
              ? " — vence hoje"
              : ` — vence em ${dias} dia(s)`;
      return `<tr>
          <td style="padding:8px 10px;color:#111827;font-size:13px;font-family:Helvetica,Arial,sans-serif;font-weight:700;vertical-align:top;border-bottom:1px solid #f3f4f6;">
            ${esc(nome)}<br/>
            <span style="color:#6b7280;font-weight:400;font-size:12px;">${esc(telefone)} · ${esc(academiaId)}</span>
          </td>
          <td style="padding:8px 10px;color:#111827;font-size:13px;font-family:Helvetica,Arial,sans-serif;font-weight:700;vertical-align:top;text-align:right;white-space:nowrap;border-bottom:1px solid #f3f4f6;">
            ${esc(formatarData(plano_expiracao))}<span style="display:block;color:#6b7280;font-weight:400;font-size:12px;">${esc(statusTexto.trim())}</span>
          </td>
        </tr>`;
    })
    .join("");

  const text =
    "Clientes com plano manual (fora da loja) — lembrete de cobrança\n\n" +
    academias
      .map(({ nome, telefone, plano_expiracao }) => `${nome} (${telefone}): vence ${formatarData(plano_expiracao)}`)
      .join("\n") +
    "\n";

  const html = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
  <body style="margin:0;padding:0;background:#f3f4f6;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;">
      <tr>
        <td align="center" style="padding:24px 16px;">
          <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="width:480px;max-width:100%;background:#ffffff;border-radius:10px;border:1px solid #e5e7eb;">
            <tr><td style="background:#C9A020;height:6px;border-radius:10px 10px 0 0;line-height:6px;font-size:0;">&nbsp;</td></tr>
            <tr>
              <td style="padding:22px 24px 4px 24px;font-family:Helvetica,Arial,sans-serif;">
                <div style="font-size:11px;letter-spacing:.08em;color:#9ca3af;text-transform:uppercase;font-weight:700;">Sensei Manager</div>
                <div style="font-size:18px;font-weight:800;color:#111827;margin-top:4px;">Lembrete de cobrança — planos manuais</div>
                <div style="font-size:13px;color:#6b7280;margin-top:2px;">Clientes que combinaram o plano direto com a gente (fora da loja)</div>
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

  return { subject: `Lembrete de cobrança: ${academias.length} plano(s) manual(is)`, text, html };
}

/**
 * Lista todas as academias com `plano_origem === "manual"` (acordo direto,
 * fora da loja — mesma marcação usada por `scripts/ativar-assinatura-manual.js`)
 * e manda um e-mail interno pra HG2 lembrar de cobrar/renovar cada uma.
 * Não envia nada se não houver nenhuma academia nessa situação.
 */
async function processarLembreteManual() {
  const snap = await db
    .collection("academias")
    .where("plano_origem", "==", "manual")
    .get();

  if (snap.empty) {
    logger.info("Lembrete de planos manuais: nenhuma academia manual encontrada.");
    return { total: 0 };
  }

  const academias = snap.docs
    .map((doc) => ({
      academiaId: doc.id,
      nome: doc.data().nome || "(sem nome)",
      telefone: doc.data().telefone || "sem telefone",
      plano_expiracao: doc.data().plano_expiracao || null,
    }))
    .sort((a, b) => {
      if (!a.plano_expiracao) return 1;
      if (!b.plano_expiracao) return -1;
      return new Date(a.plano_expiracao) - new Date(b.plano_expiracao);
    });

  await enviarAvisoInterno(montarEmail(academias));
  logger.info(`Lembrete de planos manuais enviado: ${academias.length} academia(s).`);
  return { total: academias.length };
}

// Roda todo dia 10 do mês, às 09:00 (horário de Brasília).
exports.lembrarCobrancaManual = onSchedule(
  { schedule: "0 9 10 * *", timeZone: "America/Sao_Paulo", secrets: [GMAIL_APP_PASSWORD] },
  async () => {
    await processarLembreteManual();
  },
);

// Endpoint HTTP para disparar manualmente durante testes (sem esperar o cron).
// Sem acesso público: exige chamada autenticada por IAM.
exports.testarLembrarCobrancaManual = onRequest(
  { invoker: "private", secrets: [GMAIL_APP_PASSWORD] },
  async (req, res) => {
    const resultado = await processarLembreteManual();
    res.status(200).json(resultado);
  },
);

exports._processarLembreteManual = processarLembreteManual;
exports._montarEmail = montarEmail;
