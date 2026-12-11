"use strict";

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const admin = require("firebase-admin");
const crypto = require("crypto");
const { FieldValue } = require("firebase-admin/firestore");
const { generateTemporaryPassword } = require("./domain/temp-password");
const { syntheticAuthEmails, profileKey, canonicalizeEmail } = require("./domain/account");
const { canonicalizePhone, canonicalPhoneDigits } = require("./domain/phone-normalizer");
const {
  loginIdentifiers,
  primaryLoginEmail,
  identityForAuthEmail,
  loginHintFromAuthEmails,
  decidirAcaoContasCompartilhadas,
} = require("./domain/access-provisioning");
const { findProfiles, upsertAccount } = require("./account-functions");
const { buildSolicitacaoSenhaMensagem } = require("./domain/notifications");

const db = admin.firestore();
const auth = admin.auth();
const IDENTITY_FUNCTION_OPTIONS = {
  serviceAccount: "identity-functions@sensei-manager-d64c0.iam.gserviceaccount.com",
};

const RESETTABLE_ROLES = new Set(["Admin", "Secretaria"]);
const MOTIVOS = new Set(["redefinicao", "provisao_criacao", "provisao_edicao"]);

/**
 * Verifica, a partir do schema v2 (fonte de verdade server-side, nunca do
 * cliente), se quem está chamando é Admin — ou Secretaria com a permissão
 * granular `acesso_redefinir_senha` — na academia informada. Retorna null quando
 * não autorizado.
 */
async function loadCallerAuthority(callerUid, academiaId) {
  const accountSnap = await db.collection("usuariosFirebase").doc(callerUid).get();
  const account = accountSnap.data();
  if (!account) return null;

  // O dono/gestor que criou a academia é Admin dentro de `usuarios`, não de
  // `funcionarios` — só quem é adicionado depois pela tela de Equipe vira
  // `funcionarios`. Por isso o Admin não fica restrito à coleção aqui; só a
  // permissão granular de Secretaria (abaixo) exige o cadastro em `funcionarios`.
  const refs = Array.isArray(account.profile_refs) ? account.profile_refs : [];
  const staffRef = refs.find(
    (ref) => ref.academiaId === academiaId && RESETTABLE_ROLES.has(ref.perfil_nome),
  );
  if (!staffRef) return null;

  if (staffRef.perfil_nome === "Admin") {
    return { usuarioId: staffRef.usuarioId, nome: staffRef.nome, perfil: "Admin" };
  }

  if (staffRef.colecao !== "funcionarios") return null;

  const funcSnap = await db
    .collection("academias").doc(academiaId)
    .collection("funcionarios").doc(staffRef.usuarioId)
    .get();
  if (funcSnap.data()?.permissoes?.acesso_redefinir_senha !== true) return null;

  return { usuarioId: staffRef.usuarioId, nome: staffRef.nome, perfil: "Secretaria" };
}

/**
 * Descobre TODAS as contas do Firebase Auth alcançáveis a partir dos
 * identificadores (telefone/e-mail) do perfil alvo — inclusive as de outros
 * cadastros que compartilham o mesmo telefone/e-mail. O objetivo é redefinir a
 * senha em todas de uma vez: a pessoa pode logar por qualquer uma delas.
 */
async function collectRelatedUids(targetData) {
  const { realEmail, phoneCanonical, authEmails } = loginIdentifiers(targetData);
  const uids = new Set();

  const docUid = targetData.firebaseUid || targetData.firebase_uid;
  if (docUid) uids.add(docUid);

  // 1 e 2 são independentes entre si (e cada uma internamente também) —
  // disparadas juntas em vez de uma fila sequencial de chamadas de rede
  // (Admin Auth API/Firestore), que é o que fazia esse passo demorar mais
  // do que precisava em todo fluxo de criar/editar aluno e redefinir senha.

  // 1. Contas Auth pelos e-mails de login (real + sintéticos do telefone).
  const buscasPorEmail = Promise.all(
    authEmails.map(async (email) => {
      try {
        const user = await auth.getUserByEmail(email);
        return user?.uid || null;
      } catch (error) {
        if (error.code === "auth/user-not-found") return null;
        throw error;
      }
    }),
  );

  // 2. Outros perfis (usuarios/funcionarios) que compartilham o mesmo
  //    telefone/e-mail — cada um pode apontar para uma conta Auth diferente
  //    (o cenário quebrado que queremos costurar). Reaproveita a busca já
  //    testada do fluxo de identidade.
  const buscasPorPerfil = Promise.all(
    [phoneCanonical, realEmail].filter(Boolean).map(async (identifier) => {
      try {
        const { profiles } = await findProfiles(identifier);
        return profiles.map((profile) => profile.firebaseUid).filter(Boolean);
      } catch (error) {
        if (error.code === "invalid-argument") return [];
        throw error;
      }
    }),
  );

  const [uidsPorEmail, uidsPorPerfil] = await Promise.all([buscasPorEmail, buscasPorPerfil]);
  for (const uid of uidsPorEmail) if (uid) uids.add(uid);
  for (const lista of uidsPorPerfil) for (const uid of lista) uids.add(uid);

  // Autocorreção de drift: um `firebaseUid` salvo no perfil (ou achado em
  // outro perfil do mesmo contato) pode apontar pra uma conta Auth que não
  // existe mais (removida manualmente, inconsistência antiga). Sem checar
  // isso, `adminResetPassword` tentava `updateUser`/`revokeRefreshTokens`
  // numa conta morta e quebrava com "internal" sem explicação. Verificando
  // aqui, um uid morto é tratado como "sem conta" — o fluxo normal de
  // provisionamento (já existente) cria uma conta nova e revincula o mesmo
  // perfil, sem perder nenhum dado do aluno (nome/faixa/turma/financeiro
  // continuam intactos, só a credencial de login é recriada).
  const uidsVerificados = await Promise.all(
    [...uids].map(async (uid) => {
      try {
        await auth.getUser(uid);
        return uid;
      } catch (error) {
        if (error.code === "auth/user-not-found") return null;
        throw error;
      }
    }),
  );

  return { uids: uidsVerificados.filter(Boolean), realEmail, phoneCanonical, authEmails };
}

/**
 * Vincula o perfil `academias/{academiaId}/{colecao}/{usuarioId}` à conta Auth
 * `uid` e garante o documento `usuariosFirebase/{uid}` (schema v2). Tenta o
 * `upsertAccount` transacional (que costura o grupo familiar inteiro); se ele
 * bater em conflito de identidade legado, faz o vínculo mínimo só deste perfil
 * e registra um aviso.
 */
async function linkProfileToAccount({ uid, authUserEmail, academiaId, colecao, usuarioId, targetData, realEmail, phoneCanonical }) {
  const identity = identityForAuthEmail(authUserEmail) || realEmail || phoneCanonical;
  const preferredKey = profileKey({ academiaId, colecao, usuarioId });
  if (identity) {
    try {
      await upsertAccount(uid, authUserEmail, identity, preferredKey);
      return;
    } catch (error) {
      if (error.code !== "failed-precondition" && error.code !== "permission-denied") throw error;
      logger.warn("upsertAccount não pôde costurar o grupo; vínculo mínimo aplicado", {
        uid, academiaId, colecao, usuarioId, motivo: error.message,
      });
    }
  }

  // Vínculo mínimo: só este perfil.
  const perfilNome = colecao === "funcionarios" ? "Professor" : "Aluno";
  const ref = db.collection("academias").doc(academiaId).collection(colecao).doc(usuarioId);
  await ref.set({
    firebaseUid: uid,
    conta_ativa: true,
    auth_account_schema_version: 2,
    atualizado_em: FieldValue.serverTimestamp(),
  }, { merge: true });

  const accRef = db.collection("usuariosFirebase").doc(uid);
  const existing = (await accRef.get()).data() || {};
  const newRef = {
    key: preferredKey, academiaId, colecao, usuarioId,
    perfil_nome: perfilNome, nome: String(targetData.nome || ""),
  };
  const refs = (Array.isArray(existing.profile_refs) ? existing.profile_refs : [])
    .filter((r) => r && r.key !== preferredKey);
  refs.push(newRef);
  await accRef.set({
    schemaVersion: 2,
    uid,
    status: "active",
    primary_profile_key: existing.primary_profile_key || preferredKey,
    profile_keys: refs.map((r) => r.key),
    profile_refs: refs,
    academiaId: existing.academiaId || academiaId,
    usuarioId: existing.usuarioId || usuarioId,
    colecao: existing.colecao || colecao,
    perfil: existing.perfil || perfilNome,
    nome: existing.nome || newRef.nome,
    ...(realEmail ? { email: realEmail, email_canonical: realEmail } : {}),
    ...(phoneCanonical ? { phone_canonical: phoneCanonical } : {}),
    criado_em: existing.criado_em || FieldValue.serverTimestamp(),
    atualizado_em: FieldValue.serverTimestamp(),
  }, { merge: true });
}

/**
 * Cria (ou reaproveita) a conta Auth do contato e aplica a senha temporária.
 * Retorna o uid usado.
 */
async function provisionAccount({ academiaId, colecao, usuarioId, targetData, realEmail, phoneCanonical, temporaryPassword }) {
  const loginEmail = primaryLoginEmail({ realEmail, phoneCanonical });
  if (!loginEmail) {
    throw new HttpsError(
      "failed-precondition",
      "Cadastre um telefone ou e-mail para o aluno antes de gerar o acesso ao app.",
    );
  }

  // Reaproveita conta existente (irmão no mesmo número, corrida, recadastro).
  // Checa todos os candidatos em paralelo — o caminho mais comum (contato
  // novo, nenhuma conta ainda) é também o pior caso do antigo loop
  // sequencial, já que teria que esgotar todos pra concluir "não existe".
  const candidates = [...new Set([loginEmail, ...syntheticAuthEmails(phoneCanonical || ""), realEmail].filter(Boolean))];
  const resultados = await Promise.all(
    candidates.map(async (email) => {
      try {
        const user = await auth.getUserByEmail(email);
        return user || null;
      } catch (error) {
        if (error.code === "auth/user-not-found") return null;
        throw error;
      }
    }),
  );
  const encontrado = resultados.find(Boolean);
  let uid = encontrado ? encontrado.uid : null;

  let authUserEmail = loginEmail;
  if (uid) {
    authUserEmail = (await auth.getUser(uid)).email || loginEmail;
    await auth.updateUser(uid, { password: temporaryPassword });
    await auth.revokeRefreshTokens(uid);
  } else {
    const created = await auth.createUser({
      email: loginEmail,
      password: temporaryPassword,
      displayName: targetData.nome ? String(targetData.nome).slice(0, 60) : undefined,
    });
    uid = created.uid;
  }

  await linkProfileToAccount({
    uid, authUserEmail, academiaId, colecao, usuarioId, targetData, realEmail, phoneCanonical,
  });

  return { uid, authUserEmail };
}

async function marcarTrocaObrigatoria(uid, authorityNome, callerUid) {
  await db.collection("usuariosFirebase").doc(uid).set({
    must_change_password: true,
    must_change_password_at: FieldValue.serverTimestamp(),
    must_change_password_by: { uid: callerUid, nome: authorityNome },
  }, { merge: true });
}

/**
 * A senha no Firebase Auth é POR CONTA (um único uid) — mas `acesso_senha_temporaria`
 * fica salvo em cada PERFIL (doc `usuarios`/`funcionarios`) separadamente. Numa
 * conta compartilhada (grupo familiar — irmãos com o mesmo telefone/e-mail),
 * redefinir a senha de UM perfil muda a senha real da conta inteira, mas sem
 * isto só o perfil que a academia estava olhando ficava com o valor novo — o(s)
 * outro(s) irmão(s) continuavam mostrando uma senha antiga que já não era mais
 * válida, levando a um "senha incorreta" mesmo copiando certinho o que a ficha
 * dele mostrava. Grava o mesmo valor em TODO perfil vinculado à conta.
 */
async function atualizarSenhaTemporariaEmPerfisVinculados({
  uid,
  temporaryPassword,
  authorityNome,
  academiaId,
  colecao,
  usuarioId,
}) {
  const payload = {
    acesso_senha_temporaria: temporaryPassword,
    acesso_senha_temporaria_em: FieldValue.serverTimestamp(),
    acesso_senha_temporaria_por: authorityNome,
  };

  await db
    .collection("academias").doc(academiaId)
    .collection(colecao).doc(usuarioId)
    .set(payload, { merge: true });

  const contaSnap = await db.collection("usuariosFirebase").doc(uid).get();
  const refs = Array.isArray(contaSnap.data()?.profile_refs) ? contaSnap.data().profile_refs : [];
  await Promise.all(
    refs
      .filter((r) => !(r.academiaId === academiaId && r.colecao === colecao && r.usuarioId === usuarioId))
      .map((r) =>
        db
          .collection("academias").doc(r.academiaId)
          .collection(r.colecao).doc(r.usuarioId)
          .set(payload, { merge: true })
          .catch(() => {}),
      ),
  );
}

/**
 * Redefine (ou provisiona) a senha de acesso ao app de um aluno/funcionário.
 *
 * - Gera UMA senha temporária e aplica em TODAS as contas Auth do contato
 *   (e-mail real + sintéticos de telefone + contas de outros cadastros com o
 *   mesmo telefone/e-mail). Assim a pessoa entra por telefone OU e-mail.
 * - Se o contato ainda não tem nenhuma conta, cria uma (ou vincula à conta de
 *   um irmão que já exista) — é o fluxo usado quando a academia cadastra o
 *   aluno ou adiciona um telefone/e-mail depois.
 * - Marca `must_change_password` para forçar a troca no primeiro login.
 *
 * A senha só existe na resposta; nunca é persistida em texto claro.
 */
exports.adminResetPassword = onCall(IDENTITY_FUNCTION_OPTIONS, async (request) => {
  try {
    return await executarAdminResetPassword(request);
  } catch (erro) {
    if (erro instanceof HttpsError) throw erro;
    // Qualquer exceção crua do Admin SDK de Auth (conta removida, política
    // de senha do projeto rejeitando a senha gerada, instabilidade da API)
    // cai aqui — sem isso, o Functions embrulha num "internal" sem detalhe
    // nenhum pro cliente E sem nenhum log nosso pra investigar depois, só o
    // stack automático do Node. Loga com contexto (nunca PII) e devolve uma
    // mensagem que pelo menos diferencia "sua conta sumiu" de "tente de novo".
    logger.error("adminResetPassword falhou com erro não tratado", {
      academiaId: request.data?.academiaId,
      colecao: request.data?.colecao,
      usuarioId: request.data?.usuarioId,
      codigoErro: erro.code || null,
      mensagemErro: erro.message || String(erro),
    });
    if (erro.code === "auth/user-not-found") {
      throw new HttpsError(
        "not-found",
        "A conta de acesso ao app deste perfil não existe mais no Firebase — pode ter sido removida manualmente. Contate o suporte técnico.",
      );
    }
    if (erro.code === "auth/password-does-not-meet-requirements" || erro.code === "auth/invalid-password") {
      throw new HttpsError(
        "internal",
        "A política de senha configurada no projeto está rejeitando a senha temporária gerada pelo sistema — isso precisa de um ajuste de configuração, não é passageiro. Contate o suporte técnico.",
      );
    }
    if (erro.code === "auth/too-many-requests") {
      throw new HttpsError("resource-exhausted", "Muitas tentativas em sequência. Aguarde alguns minutos e tente novamente.");
    }
    throw new HttpsError(
      "internal",
      "Não foi possível redefinir a senha agora. Tente novamente em instantes; se persistir, contate o suporte técnico.",
    );
  }
});

async function executarAdminResetPassword(request) {
  if (!request.auth || request.auth.token.firebase?.sign_in_provider === "anonymous") {
    throw new HttpsError("unauthenticated", "É necessário autenticar antes de redefinir uma senha.");
  }

  const academiaId = String(request.data?.academiaId ?? "").trim();
  const colecao = request.data?.colecao === "funcionarios" ? "funcionarios" : "usuarios";
  const usuarioId = String(request.data?.usuarioId ?? "").trim();
  const motivo = MOTIVOS.has(request.data?.motivo) ? request.data.motivo : "redefinicao";
  if (!academiaId || !usuarioId) {
    throw new HttpsError("invalid-argument", "Informe a academia e o perfil a redefinir.");
  }

  const authority = await loadCallerAuthority(request.auth.uid, academiaId);
  if (!authority) {
    throw new HttpsError(
      "permission-denied",
      "Você não tem permissão para redefinir senhas nesta academia.",
    );
  }

  const targetRef = db
    .collection("academias").doc(academiaId)
    .collection(colecao).doc(usuarioId);
  const targetSnap = await targetRef.get();
  if (!targetSnap.exists) {
    throw new HttpsError("not-found", "Perfil não encontrado.");
  }
  const targetData = targetSnap.data();

  const { uids, realEmail, phoneCanonical, authEmails } = await collectRelatedUids(targetData);

  if (uids.length === 1 && uids[0] === request.auth.uid) {
    throw new HttpsError("failed-precondition", 'Use "Alterar senha" no seu próprio perfil.');
  }
  if (authEmails.length === 0 && uids.length === 0) {
    throw new HttpsError(
      "failed-precondition",
      "Cadastre um telefone ou e-mail para o aluno antes de gerar o acesso ao app.",
    );
  }

  const alvo = uids.filter((uid) => uid !== request.auth.uid);
  const docUid = targetData.firebaseUid || targetData.firebase_uid;
  // "outros" são contas de OUTROS cadastros que caíram no grupo só por
  // coincidência/erro de telefone-e-mail — a própria conta do alvo (se já
  // provisionada) não conta como conflito.
  const outros = alvo.filter((uid) => uid !== docUid);

  // Bloqueio cross-academia: nenhuma das contas relacionadas por telefone/
  // e-mail pode pertencer a OUTRA academia — diferente da checagem de
  // `algumJaDefiniuSenha` abaixo (que é sobre família dentro da MESMA
  // academia), aqui não existe opção de "vincular mesmo assim", nem para
  // `motivo === 'redefinicao'` (um clique explícito de redefinir senha não
  // pode mexer na conta de outra empresa). Bug real: telefone de teste
  // reaproveitado em academias diferentes compartilhava login entre elas.
  if (outros.length > 0) {
    const contasOutros = await Promise.all(
      outros.map((uid) => db.collection("usuariosFirebase").doc(uid).get()),
    );
    for (const snap of contasOutros) {
      const refs = Array.isArray(snap.data()?.profile_refs) ? snap.data().profile_refs : [];
      const outraAcademiaId = refs.map((r) => r.academiaId).find((id) => id && id !== academiaId);
      if (outraAcademiaId) {
        const outraAcademiaSnap = await db.collection("academias").doc(outraAcademiaId).get();
        const outraAcademia = outraAcademiaSnap.data() || {};
        throw new HttpsError(
          "failed-precondition",
          "Esse telefone ou e-mail já pertence a um cadastro de outra academia.",
          {
            code: "telefone_em_outra_academia",
            academiaNome: outraAcademia.nome || "",
            contatoEmail: outraAcademia.email || "",
            contatoTelefone: outraAcademia.telefone || "",
            telefoneTentado: targetData.telefone || "",
          },
        );
      }
    }
  }

  const confirmarSobrescrita = request.data?.confirmarSobrescrita === true;
  const apenasVincular = request.data?.apenasVincular === true;

  // Bug reportado: cadastrar um aluno novo com o mesmo telefone/e-mail de
  // outro que já tinha definido a própria senha derrubava o acesso de ambos
  // (a senha temporária nova sobrescrevia a conta compartilhada sem avisar).
  // Só checamos isso no provisionamento automático (criação/edição) — nunca
  // num clique explícito em "Redefinir senha", que já é intencional.
  let algumJaDefiniuSenha = false;
  if (outros.length > 0 && motivo !== "redefinicao" && !confirmarSobrescrita && !apenasVincular) {
    const contas = await Promise.all(
      outros.map((uid) => db.collection("usuariosFirebase").doc(uid).get()),
    );
    algumJaDefiniuSenha = contas.some((snap) => snap.data()?.must_change_password === false);
  }

  const acao = decidirAcaoContasCompartilhadas({
    motivo, confirmarSobrescrita, apenasVincular, algumJaDefiniuSenha,
  });

  if (acao === "bloquear") {
    throw new HttpsError(
      "failed-precondition",
      "Já existe outra pessoa cadastrada com esse telefone ou e-mail, e ela já definiu a própria senha de acesso.",
      { code: "senha_ja_definida", contas: outros.length },
    );
  }

  const contasAtingidas = [];
  let temporaryPassword = "";
  // E-mails de login (reais ou sintéticos) das contas Auth REALMENTE
  // afetadas pela operação — o hint de login é calculado a partir deles,
  // nunca do telefone/e-mail da ficha (issue #10: a ficha pode ter telefone
  // cadastrado sem existir login algum por telefone, se a conta foi criada
  // só com e-mail — sugerir "entre por telefone" nesse caso não funciona).
  const authEmailsAtingidos = [];

  if (acao === "vincular_sem_senha") {
    // A academia escolheu não mexer na senha de quem já tem uma — só vincula
    // este perfil novo à conta existente (compartilham o mesmo login).
    const uidExistente = outros[0] || alvo[0];
    const authUserEmail = (await auth.getUser(uidExistente)).email
      || primaryLoginEmail({ realEmail, phoneCanonical });
    await linkProfileToAccount({
      uid: uidExistente, authUserEmail, academiaId, colecao, usuarioId, targetData, realEmail, phoneCanonical,
    });
    contasAtingidas.push(uidExistente);
    authEmailsAtingidos.push(authUserEmail);
  } else {
    temporaryPassword = generateTemporaryPassword((max) => crypto.randomInt(max));
    if (alvo.length === 0) {
      // Ninguém ainda tem acesso — provisiona.
      const { uid, authUserEmail } = await provisionAccount({
        academiaId, colecao, usuarioId, targetData, realEmail, phoneCanonical, temporaryPassword,
      });
      await marcarTrocaObrigatoria(uid, authority.nome, request.auth.uid);
      contasAtingidas.push(uid);
      authEmailsAtingidos.push(authUserEmail);
    } else {
      // Contas diferentes são independentes entre si — só a sequência DENTRO
      // de cada uma (senha -> revogar -> marcar) precisa ser mantida.
      const atualizados = await Promise.all(
        alvo.map(async (uid) => {
          const atualizado = await auth.updateUser(uid, { password: temporaryPassword });
          await auth.revokeRefreshTokens(uid);
          await marcarTrocaObrigatoria(uid, authority.nome, request.auth.uid);
          return atualizado;
        }),
      );
      contasAtingidas.push(...alvo);
      authEmailsAtingidos.push(...atualizados.map((u) => u.email).filter(Boolean));
      // O perfil alvo não estava vinculado a nenhuma conta, mas achamos uma
      // (irmão) — vincula para o login desse perfil funcionar.
      if (!docUid) {
        const uid = alvo[0];
        const authUserEmail = atualizados.find((u) => u.uid === uid)?.email
          || primaryLoginEmail({ realEmail, phoneCanonical });
        await linkProfileToAccount({
          uid, authUserEmail, academiaId, colecao, usuarioId, targetData, realEmail, phoneCanonical,
        });
      }
    }

    // A senha temporária fica visível para a academia na ficha do aluno até
    // ele entrar pela primeira vez e definir a própria senha (quando
    // `completeMandatoryPasswordChange` a apaga). É forçada a trocar no 1º
    // login. Atualiza em TODO perfil vinculado a cada conta afetada — numa
    // conta compartilhada entre irmãos, todos precisam mostrar a senha atual.
    await Promise.all(
      contasAtingidas.map((uidAfetado) =>
        atualizarSenhaTemporariaEmPerfisVinculados({
          uid: uidAfetado,
          temporaryPassword,
          authorityNome: authority.nome,
          academiaId,
          colecao,
          usuarioId,
        }),
      ),
    );
  }

  await db.collection("academias").doc(academiaId).collection("auditoria").add({
    tipo: acao === "vincular_sem_senha" ? "vinculo_acesso_sem_senha" : "redefinicao_senha",
    motivo,
    alvo: { colecao, usuarioId, nome: targetData.nome || "" },
    contas_atingidas: contasAtingidas.length,
    realizado_por: {
      uid: request.auth.uid,
      usuarioId: authority.usuarioId,
      nome: authority.nome,
      perfil: authority.perfil,
    },
    criado_em: FieldValue.serverTimestamp(),
  });

  logger.info("Senha de acesso redefinida/provisionada", {
    academiaId, colecao, usuarioId, motivo, acao,
    contasAtingidas: contasAtingidas.length,
    realizadoPor: request.auth.uid,
  });

  return {
    temporaryPassword,
    nome: targetData.nome || "",
    // Menciona TODAS as contas de verdade afetadas — se a pessoa tem conta
    // por telefone E por e-mail (fan-out), a dica mostra os dois, porque os
    // dois entram de verdade. Nunca supõe pelo que está na ficha (issue #10).
    loginHint: loginHintFromAuthEmails(authEmailsAtingidos, targetData.telefone),
    contas: contasAtingidas.length,
    vinculadoSemSenha: acao === "vincular_sem_senha",
  };
}

/**
 * Verificação PRÉVIA (sem criar/editar nada), usada antes de cadastrar um
 * aluno: diz se o telefone/e-mail informado já pertence a outra conta que já
 * completou o primeiro acesso. Existe pra academia poder decidir ANTES de o
 * cadastro ser criado — cancelar aqui não deixa rastro nenhum, diferente de
 * cancelar depois do aluno já existir no banco.
 */
exports.checkContatoCompartilhado = onCall(IDENTITY_FUNCTION_OPTIONS, async (request) => {
  if (!request.auth || request.auth.token.firebase?.sign_in_provider === "anonymous") {
    throw new HttpsError("unauthenticated", "É necessário autenticar para esta verificação.");
  }

  const academiaId = String(request.data?.academiaId ?? "").trim();
  if (!academiaId) {
    throw new HttpsError("invalid-argument", "Informe a academia.");
  }
  const authority = await loadCallerAuthority(request.auth.uid, academiaId);
  if (!authority) {
    throw new HttpsError("permission-denied", "Você não tem permissão para esta ação nesta academia.");
  }

  const telefone = String(request.data?.telefone ?? "").trim();
  const email = String(request.data?.email ?? "").trim();
  if (!telefone && !email) return { conflito: false, contas: 0 };

  const { uids } = await collectRelatedUids({ telefone, email });
  const outros = uids.filter((uid) => uid !== request.auth.uid);
  if (outros.length === 0) return { conflito: false, contas: 0 };

  const contas = await Promise.all(
    outros.map((uid) => db.collection("usuariosFirebase").doc(uid).get()),
  );
  const conflito = contas.some((snap) => snap.data()?.must_change_password === false);
  return { conflito, contas: outros.length };
});

/**
 * Verificação PRÉVIA, usada antes de cadastrar aluno/funcionário: diz se o
 * telefone informado já pertence a um cadastro de OUTRA academia. Diferente
 * de `checkContatoCompartilhado` (que detecta o mesmo contato dentro da
 * própria academia pra oferecer vincular perfis), aqui o objetivo é
 * BLOQUEAR — telefones não podem representar alunos/funcionários de
 * academias diferentes (ver incidente: telefone de teste reaproveitado
 * criou cadastro "fantasma" numa academia que não era a do dono do
 * telefone). Não devolve nome nem identificação da outra academia — só o
 * suficiente pra academia saber que precisa orientar a pessoa a remover o
 * cadastro antigo antes de prosseguir.
 */
exports.telefoneEmOutraAcademia = onCall(IDENTITY_FUNCTION_OPTIONS, async (request) => {
  if (!request.auth || request.auth.token.firebase?.sign_in_provider === "anonymous") {
    throw new HttpsError("unauthenticated", "É necessário autenticar para esta verificação.");
  }

  const academiaId = String(request.data?.academiaId ?? "").trim();
  if (!academiaId) {
    throw new HttpsError("invalid-argument", "Informe a academia.");
  }
  const authority = await loadCallerAuthority(request.auth.uid, academiaId);
  if (!authority) {
    throw new HttpsError("permission-denied", "Você não tem permissão para esta ação nesta academia.");
  }

  const telefone = String(request.data?.telefone ?? "").trim();
  if (!telefone) return { emOutraAcademia: false };

  let profiles;
  try {
    ({ profiles } = await findProfiles(telefone));
  } catch (error) {
    if (error.code === "invalid-argument") return { emOutraAcademia: false };
    throw error;
  }

  const outro = profiles.find((profile) => profile.academiaId !== academiaId);
  if (!outro) return { emOutraAcademia: false };

  const outraAcademiaSnap = await db.collection("academias").doc(outro.academiaId).get();
  const outraAcademia = outraAcademiaSnap.data() || {};
  return {
    emOutraAcademia: true,
    academiaNome: outraAcademia.nome || "",
    contatoEmail: outraAcademia.email || "",
    contatoTelefone: outraAcademia.telefone || "",
    telefoneTentado: telefone,
  };
});

exports.completeMandatoryPasswordChange = onCall(IDENTITY_FUNCTION_OPTIONS, async (request) => {
  if (!request.auth || request.auth.token.firebase?.sign_in_provider === "anonymous") {
    throw new HttpsError("unauthenticated", "Sessão inválida.");
  }

  const accRef = db.collection("usuariosFirebase").doc(request.auth.uid);
  const accSnap = await accRef.get();
  await accRef.set(
    {
      must_change_password: false,
      must_change_password_completed_at: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );

  // Agora que a pessoa definiu a própria senha, some com a temporária das
  // fichas dos perfis vinculados — a academia deixa de ver aquela senha.
  const acc = accSnap.data() || {};
  const refs = Array.isArray(acc.profile_refs) && acc.profile_refs.length > 0
    ? acc.profile_refs
    : (acc.academiaId && acc.usuarioId
      ? [{ academiaId: acc.academiaId, colecao: acc.colecao || "usuarios", usuarioId: acc.usuarioId }]
      : []);
  await Promise.all(refs.map((ref) => {
    const colecao = ref.colecao === "funcionarios" ? "funcionarios" : "usuarios";
    return db
      .collection("academias").doc(String(ref.academiaId))
      .collection(colecao).doc(String(ref.usuarioId))
      .set({
        acesso_senha_temporaria: FieldValue.delete(),
        acesso_senha_temporaria_em: FieldValue.delete(),
        acesso_senha_temporaria_por: FieldValue.delete(),
      }, { merge: true })
      .catch(() => {});
  }));

  return { ok: true };
});

/**
 * Fluxo novo de "esqueci minha senha" do aluno: em vez de mandar e-mail (que
 * nunca chega pra quem loga por telefone, via e-mail sintético @sensei.app),
 * vira uma SOLICITAÇÃO que aparece no sino de notificações da academia. A
 * academia clica, cai na ficha do aluno e usa "Redefinir senha" (já existe).
 *
 * Pública de propósito (sem `request.auth`) — a pessoa ainda não tem sessão
 * nesse ponto, igual a `discoverAccessProfiles`. Nunca revela se o telefone/
 * e-mail existe: sempre responde `{ ok: true }`.
 */
exports.requestPasswordReset = onCall(IDENTITY_FUNCTION_OPTIONS, async (request) => {
  const identifier = String(request.data?.identifier ?? "").trim();
  if (!identifier) return { ok: true };

  let profiles = [];
  try {
    ({ profiles } = await findProfiles(identifier));
  } catch (error) {
    // Identificador não reconhecido (nem telefone nem e-mail válido) — não
    // é erro do ponto de vista de quem chamou, só não há o que notificar.
    if (error.code === "invalid-argument") return { ok: true };
    throw error;
  }

  // Só o público que hoje usa esse fluxo (login "aluno"): perfis de aluno na
  // coleção `usuarios`. Autoatendimento de Admin/Secretaria/Professor fica de
  // fora por ora — continuam com o link por e-mail já existente.
  const alunos = profiles.filter(
    (p) => p.colecao === "usuarios" && p.perfil_nome === "Aluno",
  );
  if (alunos.length === 0) return { ok: true };

  // Telefone/e-mail compartilhado por mais de um aluno (irmãos usando o
  // telefone dos pais, por exemplo) — agrupa numa única notificação por
  // academia em vez de uma por aluno, senão a academia via 3 alertas
  // separados pro mesmo pedido.
  const porAcademia = new Map();
  for (const perfil of alunos) {
    if (!porAcademia.has(perfil.academiaId)) porAcademia.set(perfil.academiaId, []);
    porAcademia.get(perfil.academiaId).push(perfil);
  }

  const hojeStr = new Date().toISOString().slice(0, 10);
  const identifierSafe = identifier.replace(/[^A-Za-z0-9_.@-]/g, "_");
  await Promise.all([...porAcademia.entries()].map(async ([academiaId, perfis]) => {
    const ref = db
      .collection("academias").doc(academiaId)
      .collection("notificacoes").doc(`senha_${identifierSafe}_${hojeStr}`);
    // ID determinístico por dia (por academia + identificador): se a pessoa
    // clicar várias vezes, não reabre/duplica a notificação nem desfaz um
    // "já li" que a academia já tenha dado — só a primeira solicitação do
    // dia gera o alerta.
    const existente = await ref.get();
    if (existente.exists) return;
    await ref.set({
      titulo: "Solicitação de nova senha",
      mensagem: buildSolicitacaoSenhaMensagem(perfis.map((p) => p.nome)),
      tipo: "solicitacao_senha",
      colecao: "usuarios",
      ...(perfis.length === 1
        ? { usuario_id: perfis[0].usuarioId }
        : { usuario_ids: perfis.map((p) => p.usuarioId) }),
      lida: false,
      criado_em: FieldValue.serverTimestamp(),
    });
  }));

  return { ok: true };
});

/**
 * Troca de telefone de um aluno que JÁ tem acesso ao app — ou remoção do
 * telefone, caso em que o login tem que cair pro e-mail real da ficha (se
 * houver), nunca continuar respondendo por um telefone que não existe mais
 * ali.
 *
 * O login por telefone é uma conta Auth com e-mail sintético `<E.164>@sensei.app`
 * criado com o telefone da época do cadastro. Editar (ou apagar) o telefone na
 * ficha só mudava o documento `usuarios` — a conta Auth continuava no número
 * antigo, então o aluno entrava com um número que já não estava mais
 * cadastrado, e não entrava com o número novo. Aqui a conta acompanha a
 * ficha.
 *
 * Retorna o diagnóstico da troca SEM gravar nada:
 *  - `sem_acesso`        aluno sem conta Auth (nada a fazer; o provisionamento cuida);
 *  - `sem_identificador` telefone foi removido e a ficha também não tem e-mail —
 *                        não há pra onde mover o login; a conta antiga fica como está;
 *  - `sem_mudanca`       a conta já está no identificador informado;
 *  - `livre`             ninguém usa o identificador novo — dá pra mover a conta;
 *  - `compartilhada`     a conta atual atende outros perfis (irmãos): mudar o
 *                        e-mail dela derrubaria o login dos outros;
 *  - `conflito`          o identificador novo já pertence a OUTRA conta.
 */
async function avaliarTrocaTelefoneAcesso({ academiaId, usuarioId, telefone }) {
  const alvoRef = db.collection("academias").doc(academiaId).collection("usuarios").doc(usuarioId);
  const alvoSnap = await alvoRef.get();
  if (!alvoSnap.exists) throw new HttpsError("not-found", "Aluno não encontrado.");
  const alvo = alvoSnap.data();

  const docUid = alvo.firebaseUid || alvo.firebase_uid || null;
  if (!docUid) return { status: "sem_acesso" };

  const telefoneRemovido = !String(telefone ?? "").trim();
  const novoCanon = telefoneRemovido ? null : canonicalizePhone(telefone);
  if (!telefoneRemovido && !novoCanon) throw new HttpsError("invalid-argument", "Telefone inválido.");

  const realEmail = canonicalizeEmail(alvo.email);
  const novoLoginEmail = telefoneRemovido ? realEmail : `${canonicalPhoneDigits(novoCanon)}@sensei.app`;
  if (!novoLoginEmail) return { status: "sem_identificador" };

  let authUser;
  try {
    authUser = await auth.getUser(docUid);
  } catch (error) {
    if (error.code === "auth/user-not-found") return { status: "sem_acesso" };
    throw error;
  }

  const contaSnap = await db.collection("usuariosFirebase").doc(docUid).get();
  const conta = contaSnap.data() || {};
  const emailSintetico = String(authUser.email || "").toLowerCase().endsWith("@sensei.app");
  const telefoneDaConta = conta.phone_canonical
    || (emailSintetico ? identityForAuthEmail(authUser.email) : null);

  const base = { alvoRef, alvo, docUid, novoCanon, novoLoginEmail, authUser, conta, emailSintetico };

  const contaJaEstaNoAlvo = telefoneRemovido
    ? String(authUser.email || "").toLowerCase() === novoLoginEmail
    : telefoneDaConta === novoCanon;
  if (!telefoneRemovido && !telefoneDaConta) return { status: "sem_mudanca", ...base };
  if (contaJaEstaNoAlvo) return { status: "sem_mudanca", ...base };

  // Outras contas que já respondem pelo identificador novo.
  const candidatos = new Set();
  const emailsParaChecar = telefoneRemovido ? [novoLoginEmail] : syntheticAuthEmails(novoCanon);
  for (const email of emailsParaChecar) {
    try {
      const user = await auth.getUserByEmail(email);
      if (user && user.uid !== docUid) candidatos.add(user.uid);
    } catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
    }
  }
  try {
    const { profiles } = await findProfiles(telefoneRemovido ? novoLoginEmail : novoCanon);
    for (const profile of profiles) {
      if (profile.firebaseUid && profile.firebaseUid !== docUid) candidatos.add(profile.firebaseUid);
    }
  } catch (error) {
    if (error.code !== "invalid-argument") throw error;
  }

  // Descarta uids mortos (conta Auth removida): não são conflito de verdade.
  const outrosUids = [];
  for (const uid of candidatos) {
    try {
      await auth.getUser(uid);
      outrosUids.push(uid);
    } catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
    }
  }
  if (outrosUids.length > 0) {
    // Cross-academia: nenhuma das contas conflitantes pode pertencer a outra
    // academia — mesmo bloqueio aplicado em executarAdminResetPassword. Sem
    // isso, "vincular" juntaria o login deste aluno com o de um estranho de
    // outra empresa (ex.: typo de 1 dígito no telefone).
    for (const uid of outrosUids) {
      const snap = await db.collection("usuariosFirebase").doc(uid).get();
      const refs = Array.isArray(snap.data()?.profile_refs) ? snap.data().profile_refs : [];
      const outraAcademiaId = refs.map((r) => r.academiaId).find((id) => id && id !== academiaId);
      if (outraAcademiaId) {
        const outraAcademiaSnap = await db.collection("academias").doc(outraAcademiaId).get();
        const outraAcademia = outraAcademiaSnap.data() || {};
        return {
          status: "outra_academia",
          academiaNome: outraAcademia.nome || "",
          contatoEmail: outraAcademia.email || "",
          contatoTelefone: outraAcademia.telefone || "",
          ...base,
        };
      }
    }
    return { status: "conflito", outrosUids, ...base };
  }

  const minhaChave = profileKey({ academiaId, colecao: "usuarios", usuarioId });
  const refs = Array.isArray(conta.profile_refs) ? conta.profile_refs : [];
  if (refs.some((ref) => ref && ref.key !== minhaChave)) return { status: "compartilhada", ...base };

  return { status: "livre", ...base };
}

exports.atualizarTelefoneAcessoAluno = onCall(IDENTITY_FUNCTION_OPTIONS, async (request) => {
  if (!request.auth || request.auth.token.firebase?.sign_in_provider === "anonymous") {
    throw new HttpsError("unauthenticated", "É necessário autenticar antes de alterar o acesso.");
  }

  const academiaId = String(request.data?.academiaId ?? "").trim();
  const usuarioId = String(request.data?.usuarioId ?? "").trim();
  // Telefone vazio é um valor válido aqui: significa que o telefone foi
  // removido da ficha, e o login precisa cair pro e-mail real (se houver).
  const telefone = String(request.data?.telefone ?? "").trim();
  const modo = String(request.data?.modo ?? "verificar");
  if (!academiaId || !usuarioId) {
    throw new HttpsError("invalid-argument", "Informe a academia e o aluno.");
  }
  if (!["verificar", "aplicar", "vincular"].includes(modo)) {
    throw new HttpsError("invalid-argument", "Modo inválido.");
  }

  const authority = await loadCallerAuthority(request.auth.uid, academiaId);
  if (!authority) {
    throw new HttpsError("permission-denied", "Você não tem permissão para alterar o acesso nesta academia.");
  }

  const avaliacao = await avaliarTrocaTelefoneAcesso({ academiaId, usuarioId, telefone });
  const { status } = avaliacao;

  if (modo === "verificar") {
    return {
      status,
      contas: avaliacao.outrosUids?.length ?? 0,
      ...(status === "outra_academia" && {
        academiaNome: avaliacao.academiaNome,
        contatoEmail: avaliacao.contatoEmail,
        contatoTelefone: avaliacao.contatoTelefone,
        telefoneTentado: telefone,
      }),
    };
  }

  if (status === "outra_academia") {
    throw new HttpsError(
      "failed-precondition",
      "Esse telefone já pertence a um cadastro de outra academia.",
      {
        code: "telefone_em_outra_academia",
        academiaNome: avaliacao.academiaNome,
        contatoEmail: avaliacao.contatoEmail,
        contatoTelefone: avaliacao.contatoTelefone,
        telefoneTentado: telefone,
      },
    );
  }

  const auditar = (tipo, extra = {}) => db
    .collection("academias").doc(academiaId)
    .collection("auditoria").add({
      tipo,
      alvo: { colecao: "usuarios", usuarioId, nome: avaliacao.alvo?.nome || "" },
      ...extra,
      realizado_por: {
        uid: request.auth.uid,
        usuarioId: authority.usuarioId,
        nome: authority.nome,
        perfil: authority.perfil,
      },
      criado_em: FieldValue.serverTimestamp(),
    });

  if (status === "sem_acesso" || status === "sem_mudanca" || status === "sem_identificador") {
    return { status };
  }

  const { alvoRef, alvo, docUid, novoCanon, novoLoginEmail, authUser } = avaliacao;

  if (modo === "aplicar") {
    if (status !== "livre") {
      throw new HttpsError(
        "failed-precondition",
        status === "conflito"
          ? "Esse identificador já pertence a outra conta de acesso."
          : "A conta de acesso deste aluno é compartilhada com outros perfis; o login não pode ser movido sozinho.",
        { code: status },
      );
    }
    try {
      await auth.updateUser(docUid, { email: novoLoginEmail });
    } catch (error) {
      if (error.code === "auth/email-already-exists") {
        throw new HttpsError("failed-precondition", "Esse identificador já pertence a outra conta de acesso.", { code: "conflito" });
      }
      throw error;
    }
    await db.collection("usuariosFirebase").doc(docUid).set({
      ...(novoCanon
        ? { phone_canonical: novoCanon }
        : { phone_canonical: FieldValue.delete(), email: novoLoginEmail, email_canonical: novoLoginEmail }),
      atualizado_em: FieldValue.serverTimestamp(),
    }, { merge: true });
    await auditar(
      "troca_telefone_acesso",
      novoCanon ? { telefone_novo: novoCanon } : { email_login_novo: novoLoginEmail },
    );
    logger.info("Acesso do aluno sincronizado com a ficha", { academiaId, usuarioId, realizadoPor: request.auth.uid });
    return { status: "atualizado" };
  }

  // modo === "vincular": move o aluno para a conta que já responde pelo número novo.
  if (status !== "conflito") {
    throw new HttpsError("failed-precondition", "Não há outra conta com esse telefone para vincular.", { code: status });
  }
  if (avaliacao.outrosUids.length !== 1) {
    throw new HttpsError(
      "failed-precondition",
      "Esse telefone está ligado a mais de uma conta. A academia precisa revisar esse acesso.",
      { code: "varias_contas" },
    );
  }
  const outroUid = avaliacao.outrosUids[0];
  const outraConta = await auth.getUser(outroUid);
  const minhaChave = profileKey({ academiaId, colecao: "usuarios", usuarioId });

  // Desfaz o vínculo com a conta antiga (a do número errado): sem isso o número
  // antigo continuaria entrando na ficha deste aluno.
  const contaAntigaRef = db.collection("usuariosFirebase").doc(docUid);
  const contaAntiga = (await contaAntigaRef.get()).data() || {};
  const refsRestantes = (Array.isArray(contaAntiga.profile_refs) ? contaAntiga.profile_refs : [])
    .filter((ref) => ref && ref.key !== minhaChave);
  await contaAntigaRef.set({
    profile_refs: refsRestantes,
    profile_keys: refsRestantes.map((ref) => ref.key),
    atualizado_em: FieldValue.serverTimestamp(),
  }, { merge: true });

  await alvoRef.set({
    firebaseUid: FieldValue.delete(),
    firebase_uid: FieldValue.delete(),
    conta_ativa: false,
    // A senha temporária mostrada na ficha era da conta antiga — não vale mais.
    acesso_senha_temporaria: FieldValue.delete(),
    acesso_senha_temporaria_em: FieldValue.delete(),
    acesso_senha_temporaria_por: FieldValue.delete(),
    atualizado_em: FieldValue.serverTimestamp(),
  }, { merge: true });

  await linkProfileToAccount({
    uid: outroUid,
    authUserEmail: outraConta.email,
    academiaId,
    colecao: "usuarios",
    usuarioId,
    targetData: alvo,
    realEmail: loginIdentifiers(alvo).realEmail,
    phoneCanonical: novoCanon,
  });

  // `upsertAccount` só vincula perfis cuja ficha já tem o telefone novo; se a
  // ficha ainda não foi salva, garante o vínculo mínimo aqui.
  const aposVinculo = (await alvoRef.get()).data() || {};
  if ((aposVinculo.firebaseUid || aposVinculo.firebase_uid) !== outroUid) {
    await alvoRef.set({
      firebaseUid: outroUid,
      conta_ativa: true,
      auth_account_schema_version: 2,
      atualizado_em: FieldValue.serverTimestamp(),
    }, { merge: true });
    const contaNovaRef = db.collection("usuariosFirebase").doc(outroUid);
    const contaNova = (await contaNovaRef.get()).data() || {};
    const refs = (Array.isArray(contaNova.profile_refs) ? contaNova.profile_refs : [])
      .filter((ref) => ref && ref.key !== minhaChave);
    refs.push({
      key: minhaChave, academiaId, colecao: "usuarios", usuarioId,
      perfil_nome: "Aluno", nome: String(alvo.nome || ""),
    });
    await contaNovaRef.set({
      profile_refs: refs,
      profile_keys: refs.map((ref) => ref.key),
      atualizado_em: FieldValue.serverTimestamp(),
    }, { merge: true });
  }

  await auditar("vinculo_telefone_acesso", { telefone_novo: novoCanon, conta_anterior: authUser.uid });
  logger.info("Aluno vinculado à conta existente do telefone novo", {
    academiaId, usuarioId, realizadoPor: request.auth.uid,
  });
  return { status: "vinculado" };
});

exports._test = {
  loadCallerAuthority,
  collectRelatedUids,
  provisionAccount,
  linkProfileToAccount,
  avaliarTrocaTelefoneAcesso,
};
