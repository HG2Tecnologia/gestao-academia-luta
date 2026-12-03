"use strict";

/**
 * Lógica pura do log de auditoria (fase 1) — sem dependência de
 * firebase-admin, testável sem emulador. Ver `audit-log-functions.js` pro
 * trigger que usa isto.
 */

/** Compara dois valores de campo do Firestore, incluindo Timestamps (`.isEqual`). */
function valoresIguais(a, b) {
  if (a === b) return true;
  if (a === undefined || b === undefined) return a === b;
  if (a === null || b === null) return a === b;
  if (typeof a?.isEqual === "function") {
    try {
      return a.isEqual(b);
    } catch {
      // segue pro fallback abaixo
    }
  }
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * Diff raso (só campos de primeiro nível) entre o doc antes/depois — mantém
 * os documentos de log pequenos (não grava o documento inteiro a cada
 * escrita, só o que mudou de fato).
 */
function diffCampos(antes, depois) {
  const antesObj = antes || {};
  const depoisObj = depois || {};
  const chaves = new Set([...Object.keys(antesObj), ...Object.keys(depoisObj)]);
  const dadosAntes = {};
  const dadosDepois = {};
  for (const chave of chaves) {
    const valorAntes = antesObj[chave];
    const valorDepois = depoisObj[chave];
    if (!valoresIguais(valorAntes, valorDepois)) {
      dadosAntes[chave] = valorAntes === undefined ? null : valorAntes;
      dadosDepois[chave] = valorDepois === undefined ? null : valorDepois;
    }
  }
  return { dadosAntes, dadosDepois };
}

/** `authType !== "unknown"` cobre service_account/api_key/system/unauthenticated — não é um usuário final autenticado de verdade. */
function ehEscritaDeUsuarioFinal(authId, authType) {
  return Boolean(authId) && authType === "unknown";
}

module.exports = { valoresIguais, diffCampos, ehEscritaDeUsuarioFinal };
