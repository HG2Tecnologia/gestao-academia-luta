"use strict";

/**
 * Fase 1 da rastreabilidade de ações (log de auditoria) pedida pelo Gabriel:
 * "pra caso um dia der erro com alguém/alguma academia e/ou aluno, a gente
 * conseguir ver pelo log o que houve e corrigir mais rápido".
 *
 * Abordagem: trigger de Firestore (`onDocumentWrittenWithAuthContext`), não
 * chamada explícita de "logAcao()" em cada tela. Mobile e web escrevem direto
 * no Firestore sem passar por nenhuma camada central (confirmado lendo
 * `financeiro.service.ts`/`academia.service.ts`) — pedir que cada ponto de
 * chamada (dezenas, em Dart e TS) lembre de registrar o log é frágil e vai
 * ficar incompleto por design. O trigger cobre qualquer escrita, atual ou
 * futura, sem depender de disciplina de código nos dois apps.
 *
 * Atribuição de autoria: a variante `WithAuthContext` (suportada desde
 * firebase-functions v4.9, este projeto usa v6.6) expõe `event.authId`
 * (uid do Firebase Auth que fez a escrita) e `event.authType`. Pra escritas
 * client-side autenticadas, `authType` vem "unknown" (categoria genérica da
 * API — não confundir com "desconhecido" em português) e `authId` é o uid de
 * verdade; resolvemos o nome em `usuariosFirebase/{uid}.nome`, mesmo doc que
 * as regras do Firestore usam (`userInfo()`). Pra escritas via Admin SDK
 * (Cloud Functions, scripts) `authType` vem "service_account"/"api_key" e
 * não há `authId` de usuário real.
 *
 * ⚠️ LIMITAÇÃO CONHECIDA DO EMULADOR: o emulador populula `authId`/`authType`
 * no evento, mas com a identidade SINTÉTICA do próprio Admin SDK local (ex.:
 * `authType: "unknown"` + um `authId` tipo e-mail de credencial de
 * aplicação), não com um uid de usuário real — então `resolverUsuario` não
 * encontra nada em `usuariosFirebase` e cai no fallback (`usuario_nome:
 * null`), mesmo com o mecanismo de atribuição funcionando corretamente (só
 * testável de ponta a ponta com um uid de usuário real depois do deploy em
 * produção, onde escritas client-side autenticadas trazem o uid de verdade).
 *
 * Coleção: `academias/{academiaId}/logs_auditoria/{logId}`. Regras do
 * Firestore: `allow read, write: if false` pra todo cliente — só o Admin SDK
 * (Cloud Function, aqui) escreve, e só o Console do Firebase (credenciais de
 * owner do projeto, que ignoram as regras) lê. Deliberadamente SEM leitura
 * liberada pra Admin/Secretaria da academia nesta fase (decisão do Gabriel:
 * "só eu, desenvolvedor, por enquanto").
 *
 * Não confundir com a coleção `academias/{academiaId}/auditoria` já
 * existente (ver `firestore.rules`) — aquela é escrita manualmente por
 * `onCall` específicos (redefinição de senha, exclusão de conta, edição de
 * graduação, exclusão de aluno, arquivamento de turma) e É legível por
 * Admin/Secretaria da própria academia. Esta aqui (`logs_auditoria`) é
 * automática, cobre QUALQUER escrita nas 4 coleções da Fase 1 abaixo, e é
 * só pra uso do desenvolvedor.
 *
 * Fase 1 cobre só 4 coleções (não expandir sem necessidade real):
 *   1. academias/{id}/pagamentos — maior prioridade (Financeiro).
 *   2. academias/{id} (doc raiz) — mudanças de configuração.
 *   3. academias/{id}/usuarios — mudança de perfil/dados do aluno.
 *   4. academias/{id}/presencas — check-in manual/override.
 */

const { onDocumentWrittenWithAuthContext } = require("firebase-functions/v2/firestore");
const { logger } = require("firebase-functions");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const { diffCampos, ehEscritaDeUsuarioFinal } = require("./domain/audit-log");

const db = admin.firestore();

const RETENCAO_DIAS = 365;

/** Resolve uid do Firebase Auth → nome, via `usuariosFirebase/{uid}` (mesmo doc usado pelas regras). */
async function resolverUsuario(authId, authType) {
  if (!ehEscritaDeUsuarioFinal(authId, authType)) {
    return { usuarioId: null, usuarioNome: null };
  }
  try {
    const snap = await db.collection("usuariosFirebase").doc(authId).get();
    const dados = snap.data();
    return { usuarioId: authId, usuarioNome: dados?.nome || null };
  } catch (error) {
    logger.warn("Log de auditoria: não foi possível resolver o usuário do write", {
      authId, motivo: error.message,
    });
    return { usuarioId: authId, usuarioNome: null };
  }
}

/**
 * Registra uma entrada em `academias/{academiaId}/logs_auditoria`. Ignora
 * updates que não mudaram nenhum campo de fato (ex.: um `set` idempotente
 * que regrava os mesmos valores) pra não gerar ruído.
 */
async function registrarLog({ academiaId, colecao, documentoId, tipoMudanca, antes, depois, authId, authType }) {
  const { dadosAntes, dadosDepois } = diffCampos(antes, depois);
  if (tipoMudanca === "update" && Object.keys(dadosAntes).length === 0 && Object.keys(dadosDepois).length === 0) {
    return;
  }

  const { usuarioId, usuarioNome } = await resolverUsuario(authId, authType);
  const expiraEm = new Date();
  expiraEm.setDate(expiraEm.getDate() + RETENCAO_DIAS);

  await db
    .collection("academias").doc(academiaId)
    .collection("logs_auditoria")
    .add({
      colecao,
      documento_id: documentoId,
      tipo_mudanca: tipoMudanca,
      usuario_id: usuarioId,
      usuario_nome: usuarioNome,
      auth_type: authType || null,
      dados_antes: dadosAntes,
      dados_depois: dadosDepois,
      criado_em: FieldValue.serverTimestamp(),
      expira_em: expiraEm,
    });
}

/** Extrai tipo de mudança + antes/depois de um `Change<DocumentSnapshot>` de um trigger `onDocumentWritten*`. */
function tipoEDados(change) {
  const existiaAntes = change.before.exists;
  const existeDepois = change.after.exists;
  if (!existiaAntes && existeDepois) return { tipoMudanca: "create", antes: null, depois: change.after.data() };
  if (existiaAntes && !existeDepois) return { tipoMudanca: "delete", antes: change.before.data(), depois: null };
  return { tipoMudanca: "update", antes: change.before.data(), depois: change.after.data() };
}

exports.auditoriaPagamentos = onDocumentWrittenWithAuthContext(
  "academias/{academiaId}/pagamentos/{pagamentoId}",
  async (event) => {
    const { tipoMudanca, antes, depois } = tipoEDados(event.data);
    await registrarLog({
      academiaId: event.params.academiaId,
      colecao: "pagamentos",
      documentoId: event.params.pagamentoId,
      tipoMudanca, antes, depois,
      authId: event.authId, authType: event.authType,
    });
  },
);

exports.auditoriaAcademia = onDocumentWrittenWithAuthContext(
  "academias/{academiaId}",
  async (event) => {
    const { tipoMudanca, antes, depois } = tipoEDados(event.data);
    await registrarLog({
      academiaId: event.params.academiaId,
      colecao: "academias",
      documentoId: event.params.academiaId,
      tipoMudanca, antes, depois,
      authId: event.authId, authType: event.authType,
    });
  },
);

exports.auditoriaUsuarios = onDocumentWrittenWithAuthContext(
  "academias/{academiaId}/usuarios/{usuarioId}",
  async (event) => {
    const { tipoMudanca, antes, depois } = tipoEDados(event.data);
    await registrarLog({
      academiaId: event.params.academiaId,
      colecao: "usuarios",
      documentoId: event.params.usuarioId,
      tipoMudanca, antes, depois,
      authId: event.authId, authType: event.authType,
    });
  },
);

exports.auditoriaPresencas = onDocumentWrittenWithAuthContext(
  "academias/{academiaId}/presencas/{presencaId}",
  async (event) => {
    const { tipoMudanca, antes, depois } = tipoEDados(event.data);
    await registrarLog({
      academiaId: event.params.academiaId,
      colecao: "presencas",
      documentoId: event.params.presencaId,
      tipoMudanca, antes, depois,
      authId: event.authId, authType: event.authType,
    });
  },
);
