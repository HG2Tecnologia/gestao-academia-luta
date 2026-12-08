"use strict";

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { logger } = require("firebase-functions");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const {
  addBillingMonths,
  dueDateForPeriod,
  modalityChargeDocumentId,
  monthLabelPtBr,
  monthlyChargeDocumentId,
  parseBillingPeriod,
  resolveDuplicateGroup,
} = require("./domain/billing");

const db = admin.firestore();
const IDENTITY_FUNCTION_OPTIONS = {
  serviceAccount: "identity-functions@sensei-manager-d64c0.iam.gserviceaccount.com",
};

const FINANCE_ROLES = new Set(["Admin", "Secretaria"]);
const DEFAULT_DUE_DAY = 10;

/**
 * `dia_vencimento` nulo/ausente no aluno/matrícula significa "espelha o
 * plano": resolve sempre pelo `dia_vencimento_padrao` atual do plano (nunca
 * grava isso de volta) — é assim que uma edição no dia padrão do plano passa
 * a valer para quem ainda não tem override, sem precisar reescrever nada.
 * Um valor concreto é um override do aluno e tem prioridade sobre o plano.
 */
function resolverDiaVencimento(diaVencimentoAluno, plano) {
  if (Number.isInteger(diaVencimentoAluno)) return diaVencimentoAluno;
  if (Number.isInteger(plano?.dia_vencimento_padrao)) return plano.dia_vencimento_padrao;
  return DEFAULT_DUE_DAY;
}

async function loadFinanceAuthority(callerUid, academiaId) {
  const accountSnap = await db.collection("usuariosFirebase").doc(callerUid).get();
  const account = accountSnap.data();
  if (!account) return null;

  // O dono/gestor que criou a academia é Admin dentro de `usuarios`, não de
  // `funcionarios` — só quem é adicionado depois pela tela de Equipe vira
  // `funcionarios`. Financeiro não tem permissão granular (Admin ou
  // Secretaria, ponto), então nenhum dos dois fica restrito à coleção aqui.
  const refs = Array.isArray(account.profile_refs) ? account.profile_refs : [];
  const staffRef = refs.find(
    (ref) => ref.academiaId === academiaId && FINANCE_ROLES.has(ref.perfil_nome),
  );
  return staffRef ? { usuarioId: staffRef.usuarioId, nome: staffRef.nome, perfil: staffRef.perfil_nome } : null;
}

/**
 * Garante que todo aluno ativo com plano tenha a mensalidade da competência
 * dada — idempotente: um `pagamentos/{id}` já existente nunca é sobrescrito
 * ou duplicado, porque o ID é determinístico (`monthlyChargeDocumentId`) e a
 * criação é condicionada, dentro de uma transação, à ausência prévia do
 * documento. Chamar de novo para a mesma competência é sempre seguro.
 */
/**
 * Cria (se ainda não existir) o doc de cobrança em `pagamentos` + a
 * notificação correspondente, dentro de uma transação — mesmo mecanismo de
 * idempotência pros dois modos de cobrança (`chargeId` determinístico).
 */
async function criarCobrancaSeNecessario(academiaId, chargeId, chargeData) {
  const chargeRef = db.collection("academias").doc(academiaId).collection("pagamentos").doc(chargeId);

  const criado = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(chargeRef);
    if (snapshot.exists) return false;
    transaction.create(chargeRef, { id: chargeId, ...chargeData });
    return true;
  });

  if (criado) {
    await db
      .collection("academias").doc(academiaId)
      .collection("notificacoes").doc(`cobranca_${chargeId}`)
      .set({
        titulo: "Nova mensalidade gerada",
        mensagem: `Sua mensalidade de ${monthLabelPtBr(chargeData.mes_referencia)} (R$ ${Number(chargeData.valor).toFixed(2).replace(".", ",")}) já está disponível.`,
        tipo: "cobranca_gerada",
        aluno_id: chargeData.aluno_id,
        lida: false,
        criado_em: FieldValue.serverTimestamp(),
      });
  }
  return criado;
}

/**
 * Modelo legado: 1 plano escalar por aluno (`aluno.plano_id`), 1 cobrança
 * por mês. Continua sendo o único caminho pra qualquer academia que não
 * tenha ativado `cobranca_por_modalidade_ativa` — nada aqui muda.
 */
async function ensureChargesLegado(academiaId, period, alunosSnap) {
  const planosSnap = await db.collection("academias").doc(academiaId).collection("planos").get();
  const planosPorId = new Map(planosSnap.docs.map((doc) => [doc.id, doc.data()]));

  let criadas = 0;
  let ignoradas = 0;

  for (const alunoDoc of alunosSnap.docs) {
    const aluno = alunoDoc.data();
    const planoId = String(aluno.plano_id ?? "").trim();
    if (!planoId) continue; // sem plano: nada a cobrar automaticamente.
    const plano = planosPorId.get(planoId);
    if (!plano) continue;

    const alunoId = alunoDoc.id;
    const diaVencimento = resolverDiaVencimento(aluno.dia_vencimento, plano);
    const valor = Number(plano.valor_mensal ?? 0);
    const chargeId = monthlyChargeDocumentId(alunoId, period);

    const criado = await criarCobrancaSeNecessario(academiaId, chargeId, {
      aluno_id: alunoId,
      aluno_nome: aluno.nome || "",
      plano_id: planoId,
      plano_nome: plano.nome || "",
      tipo: "Mensalidade",
      valor,
      data_vencimento: dueDateForPeriod(period, diaVencimento),
      status: 0,
      mes_referencia: period,
      origem: "auto",
      criado_em: FieldValue.serverTimestamp(),
    });
    criado ? criadas++ : ignoradas++;
  }

  return { criadas, ignoradas };
}

/**
 * Modelo opt-in (`cobranca_por_modalidade_ativa == true`): 1 cobrança por
 * modalidade matriculada em `planos_modalidade`, cada uma com seu próprio
 * plano/valor/vencimento — nunca lê `aluno.plano_id` nesse modo, pra não
 * gerar cobrança duplicada combinando os dois modelos.
 */
async function ensureChargesPorModalidade(academiaId, period, alunosSnap) {
  const alunosPorId = new Map(alunosSnap.docs.map((doc) => [doc.id, doc.data()]));

  const [planosSnap, planosModalidadeSnap, modalidadesSnap] = await Promise.all([
    db.collection("academias").doc(academiaId).collection("planos").get(),
    db.collection("academias").doc(academiaId).collection("planos_modalidade")
      .where("ativo", "==", true).get(),
    db.collection("academias").doc(academiaId).collection("modalidades").get(),
  ]);
  const planosPorId = new Map(planosSnap.docs.map((doc) => [doc.id, doc.data()]));
  const modalidadesPorId = new Map(modalidadesSnap.docs.map((doc) => [doc.id, doc.data()]));

  let criadas = 0;
  let ignoradas = 0;

  for (const doc of planosModalidadeSnap.docs) {
    const matricula = doc.data();
    const alunoId = String(matricula.aluno_id ?? "").trim();
    const modalidadeId = String(matricula.modalidade_id ?? "").trim();
    const planoId = String(matricula.plano_id ?? "").trim();
    if (!alunoId || !modalidadeId || !planoId) continue;

    const aluno = alunosPorId.get(alunoId);
    if (!aluno) continue; // aluno inativo/inexistente: não cobra.
    const plano = planosPorId.get(planoId);
    if (!plano) continue;

    const diaVencimento = resolverDiaVencimento(matricula.dia_vencimento, plano);
    const valor = Number(plano.valor_mensal ?? 0);
    const chargeId = modalityChargeDocumentId(alunoId, modalidadeId, period);
    const modalidadeNome = modalidadesPorId.get(modalidadeId)?.nome || "";

    const criado = await criarCobrancaSeNecessario(academiaId, chargeId, {
      aluno_id: alunoId,
      aluno_nome: aluno.nome || "",
      modalidade_id: modalidadeId,
      modalidade_nome: modalidadeNome,
      plano_id: planoId,
      plano_nome: plano.nome || "",
      tipo: "Mensalidade",
      valor,
      data_vencimento: dueDateForPeriod(period, diaVencimento),
      status: 0,
      mes_referencia: period,
      origem: "auto",
      criado_em: FieldValue.serverTimestamp(),
    });
    criado ? criadas++ : ignoradas++;
  }

  return { criadas, ignoradas };
}

async function ensureChargesForPeriodCore(academiaId, periodValue) {
  const period = parseBillingPeriod(periodValue).value;

  const [academiaSnap, alunosSnap] = await Promise.all([
    db.collection("academias").doc(academiaId).get(),
    db.collection("academias").doc(academiaId).collection("usuarios").where("ativo", "==", true).get(),
  ]);

  const cobrancaPorModalidadeAtiva = academiaSnap.data()?.cobranca_por_modalidade_ativa === true;
  const resultado = cobrancaPorModalidadeAtiva
    ? await ensureChargesPorModalidade(academiaId, period, alunosSnap)
    : await ensureChargesLegado(academiaId, period, alunosSnap);

  return { period, ...resultado };
}

exports.ensureChargesForPeriod = onCall(IDENTITY_FUNCTION_OPTIONS, async (request) => {
  if (!request.auth || request.auth.token.firebase?.sign_in_provider === "anonymous") {
    throw new HttpsError("unauthenticated", "É necessário autenticar antes de gerar cobranças.");
  }

  const academiaId = String(request.data?.academiaId ?? "").trim();
  const periodValue = String(request.data?.period ?? "").trim();
  if (!academiaId || !periodValue) {
    throw new HttpsError("invalid-argument", "Informe a academia e a competência (YYYY-MM).");
  }

  const authority = await loadFinanceAuthority(request.auth.uid, academiaId);
  if (!authority) {
    throw new HttpsError("permission-denied", "Você não tem permissão para gerenciar o financeiro desta academia.");
  }

  let result;
  try {
    result = await ensureChargesForPeriodCore(academiaId, periodValue);
  } catch (error) {
    if (error instanceof TypeError) throw new HttpsError("invalid-argument", error.message);
    throw error;
  }

  logger.info("Mensalidades garantidas", { academiaId, ...result, chamadoPor: request.auth.uid });
  return { ok: true, ...result };
});

/**
 * Versão "um clique" chamada pelo botão "Gerar cobranças" do app: garante a
 * competência atual + 12 meses seguintes de uma vez, pra todos os alunos com
 * plano vinculado — mesma regra de elegibilidade e mesma função usada pelo
 * job diário, só que disparada na hora, sob demanda.
 */
exports.ensureChargesForNextMonths = onCall(IDENTITY_FUNCTION_OPTIONS, async (request) => {
  if (!request.auth || request.auth.token.firebase?.sign_in_provider === "anonymous") {
    throw new HttpsError("unauthenticated", "É necessário autenticar antes de gerar cobranças.");
  }

  const academiaId = String(request.data?.academiaId ?? "").trim();
  if (!academiaId) {
    throw new HttpsError("invalid-argument", "Informe a academia.");
  }

  const authority = await loadFinanceAuthority(request.auth.uid, academiaId);
  if (!authority) {
    throw new HttpsError("permission-denied", "Você não tem permissão para gerenciar o financeiro desta academia.");
  }

  const result = await ensureChargesForNextMonths(academiaId);

  logger.info("Mensalidades garantidas (atual+12 meses)", {
    academiaId,
    ...result,
    chamadoPor: request.auth.uid,
  });
  return { ok: true, ...result };
});

const MESES_GERACAO_ANTECIPADA = 12;

function periodoAtualHoje() {
  const hoje = new Date();
  return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * Garante a competência atual + `mesesAFrente` competências seguintes para
 * UMA academia — usado tanto pelo job diário (todas as academias) quanto
 * pelos gatilhos que reagem a aluno novo/plano atribuído/matrícula nova
 * (uma academia só, na hora, sem esperar o job do dia seguinte).
 */
async function ensureChargesForNextMonths(academiaId, mesesAFrente = MESES_GERACAO_ANTECIPADA) {
  const periodoBase = periodoAtualHoje();
  let totalCriadas = 0;
  for (let i = 0; i <= mesesAFrente; i++) {
    const period = addBillingMonths(periodoBase, i);
    const resultado = await ensureChargesForPeriodCore(academiaId, period);
    totalCriadas += resultado.criadas;
  }
  return { totalCriadas };
}

/**
 * Roda todo dia às 06:00 (horário de Brasília) e garante a competência atual
 * + as próximas 12 para todas as academias — assim um aluno com plano já
 * aparece cobrado em todos os meses futuros visíveis no Financeiro, sem
 * precisar que alguém abra cada mês e clique em "Gerar".
 */
exports.gerarMensalidadesAutomaticas = onSchedule(
  { schedule: "0 6 * * *", timeZone: "America/Sao_Paulo" },
  async () => {
    const academiasSnap = await db.collection("academias").get();
    let totalCriadas = 0;
    for (const academiaDoc of academiasSnap.docs) {
      try {
        const resultado = await ensureChargesForNextMonths(academiaDoc.id);
        totalCriadas += resultado.totalCriadas;
        // Rede de segurança: cobrança legada que sobrou ao lado da por
        // modalidade nunca chega a ficar visível pro usuário.
        const limpeza = await desconsiderarLegadasComModalidadeCore(academiaDoc.id);
        if (limpeza.legadasDesconsideradas > 0) {
          logger.info("Cobranças legadas desconsideradas", {
            academiaId: academiaDoc.id,
            ...limpeza,
          });
        }
      } catch (error) {
        logger.error("Falha ao gerar mensalidades automáticas", {
          academiaId: academiaDoc.id,
          error: String(error),
        });
      }
    }
    logger.info(`Mensalidades automáticas processadas: ${totalCriadas} cobrança(s) criada(s).`);
  },
);

/**
 * Reage a alunos novos ou a um plano atribuído a um aluno existente (modelo
 * legado): gera na hora a competência atual + 12 meses seguintes, em vez de
 * esperar o job diário das 06:00. Só dispara quando `plano_id` passa a ter
 * um valor que não tinha antes — editar nome/telefone/outros campos do
 * aluno não aciona nada.
 */
exports.gerarCobrancasAoAtribuirPlano = onDocumentWritten(
  "academias/{academiaId}/usuarios/{alunoId}",
  async (event) => {
    const antes = event.data?.before?.exists ? event.data.before.data() : null;
    const depois = event.data?.after?.exists ? event.data.after.data() : null;
    if (!depois || depois.ativo !== true) return;

    const planoIdAntes = String(antes?.plano_id ?? "").trim();
    const planoIdDepois = String(depois.plano_id ?? "").trim();
    if (!planoIdDepois || planoIdDepois === planoIdAntes) return;

    try {
      await ensureChargesForNextMonths(event.params.academiaId);
    } catch (error) {
      logger.error("Falha ao gerar cobranças ao atribuir plano", {
        academiaId: event.params.academiaId,
        alunoId: event.params.alunoId,
        error: String(error),
      });
    }
  },
);

/**
 * Reage a uma matrícula nova/reativada em `planos_modalidade` (modelo por
 * modalidade): mesma lógica do gatilho acima, pro caminho de cobrança por
 * modalidade.
 */
exports.gerarCobrancasAoMatricular = onDocumentWritten(
  "academias/{academiaId}/planos_modalidade/{matriculaId}",
  async (event) => {
    const antes = event.data?.before?.exists ? event.data.before.data() : null;
    const depois = event.data?.after?.exists ? event.data.after.data() : null;
    if (!depois || depois.ativo !== true) return;
    if (antes?.ativo === true) return; // já estava ativa: nada novo a gerar.

    try {
      await ensureChargesForNextMonths(event.params.academiaId);
    } catch (error) {
      logger.error("Falha ao gerar cobranças ao matricular aluno em modalidade", {
        academiaId: event.params.academiaId,
        matriculaId: event.params.matriculaId,
        error: String(error),
      });
    }
  },
);

/**
 * Desconsidera (nunca exclui, nunca marca como paga) toda cobrança com
 * competência ANTERIOR a `periodValue` — usado para "limpar" pendências
 * retroativas geradas por engano (ex.: bug de geração de mensalidade para
 * meses em que o aluno nem estava com o plano ativo). Cobrança já paga
 * (status 1) ou já desconsiderada (status 4) nunca é tocada — preserva
 * histórico de receita e é idempotente para reprocessamento.
 */
async function disregardChargesBeforePeriodCore(academiaId, periodValue) {
  const period = parseBillingPeriod(periodValue).value;

  const snap = await db
    .collection("academias")
    .doc(academiaId)
    .collection("pagamentos")
    .where("mes_referencia", "<", period)
    .get();

  let desconsideradas = 0;
  let ignoradas = 0;
  let batch = db.batch();
  let opsNoBatch = 0;
  const TAMANHO_LOTE = 400; // margem sob o limite de 500 do Firestore

  for (const doc of snap.docs) {
    const status = doc.data().status;
    if (status === 1 || status === 4) {
      ignoradas++;
      continue;
    }
    batch.update(doc.ref, {
      status: 4,
      desconsiderado_em: FieldValue.serverTimestamp(),
      desconsiderado_motivo: "limpeza_retroativa",
    });
    desconsideradas++;
    opsNoBatch++;
    if (opsNoBatch >= TAMANHO_LOTE) {
      await batch.commit();
      batch = db.batch();
      opsNoBatch = 0;
    }
  }
  if (opsNoBatch > 0) await batch.commit();

  return { period, desconsideradas, ignoradas };
}

exports.disregardChargesBeforePeriod = onCall(IDENTITY_FUNCTION_OPTIONS, async (request) => {
  if (!request.auth || request.auth.token.firebase?.sign_in_provider === "anonymous") {
    throw new HttpsError("unauthenticated", "É necessário autenticar antes de limpar cobranças.");
  }

  const academiaId = String(request.data?.academiaId ?? "").trim();
  const periodValue = String(request.data?.period ?? "").trim();
  if (!academiaId || !periodValue) {
    throw new HttpsError("invalid-argument", "Informe a academia e a competência de corte (YYYY-MM).");
  }

  const authority = await loadFinanceAuthority(request.auth.uid, academiaId);
  if (!authority) {
    throw new HttpsError("permission-denied", "Você não tem permissão para gerenciar o financeiro desta academia.");
  }

  let result;
  try {
    result = await disregardChargesBeforePeriodCore(academiaId, periodValue);
  } catch (error) {
    if (error instanceof TypeError) throw new HttpsError("invalid-argument", error.message);
    throw error;
  }

  logger.info("Cobranças retroativas desconsideradas", { academiaId, ...result, chamadoPor: request.auth.uid });
  return { ok: true, ...result };
});

function mesReferenciaEfetiva(pagamento) {
  const direto = String(pagamento.mes_referencia ?? "").trim();
  if (/^\d{4}-\d{2}$/.test(direto)) return direto;
  const venc = String(pagamento.data_vencimento ?? "");
  const match = /^(\d{4}-\d{2})/.exec(venc);
  return match ? match[1] : null;
}

// Mensalidade "de verdade" — o que pode duplicar por engano. Cobrança avulsa
// (`tipo` como "Taxa de Matrícula") ou taxa de graduação (`tipo` numérico)
// legitimamente coexiste com a mensalidade no mesmo mês; nunca é considerada
// duplicata. Documentos antigos, gerados pelo caminho ad-hoc já removido do
// app (sem `tipo` nenhum), são tratados como mensalidade — é exatamente o
// formato do bug que gerou as duplicatas reais em produção.
function eMensalidade(pagamento) {
  const tipo = pagamento.tipo;
  return tipo === undefined || tipo === null || tipo === "Mensalidade";
}

/**
 * Acha grupos de mensalidade duplicada (mesmo aluno + mesma competência, mais
 * de um documento ativo) e resolve automaticamente os casos inequívocos,
 * mantendo sempre UM documento por aluno/mês e desconsiderando (nunca
 * excluindo, nunca marcando como paga) os demais:
 *
 *  * Se exatamente um dos duplicados está `Pago`, esse é o que fica — os
 *    outros (nunca pagos de verdade) viram Desconsiderado.
 *  * Se nenhum está pago, fica o de ID determinístico
 *    (`mensalidade__{aluno}__{mês}`, o gerado pelo caminho oficial) ou, na
 *    falta desse, o mais antigo — os demais viram Desconsiderado.
 *  * Se DOIS OU MAIS estão `Pago`, o grupo é ignorado (fica para revisão
 *    manual) — decidir sozinho ali apagaria receita já recebida de verdade,
 *    o que exige critério humano, não automação.
 */
async function mergeDuplicateChargesCore(academiaId) {
  const snap = await db.collection("academias").doc(academiaId).collection("pagamentos").get();

  const grupos = new Map(); // "alunoId|mes[|modalidadeId]" -> [{ref, data}]
  for (const doc of snap.docs) {
    const data = doc.data();
    if (data.status === 4) continue; // já desconsiderada: não conta pra duplicidade
    if (!eMensalidade(data)) continue;
    const alunoId = String(data.aluno_id ?? "").trim();
    const mes = mesReferenciaEfetiva(data);
    if (!alunoId || !mes) continue;
    // Com cobrança por modalidade ativa, o mesmo aluno pode ter várias
    // cobranças legítimas no mesmo mês (uma por modalidade) — sem o segmento
    // de modalidade na chave, elas seriam tratadas como duplicata uma da
    // outra e uma delas seria desconsiderada por engano.
    const modalidadeId = String(data.modalidade_id ?? "").trim();
    const chave = modalidadeId ? `${alunoId}|${mes}|${modalidadeId}` : `${alunoId}|${mes}`;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push({ ref: doc.ref, data });
  }

  let gruposComDuplicata = 0;
  let resolvidasAutomaticamente = 0;
  let ignoradasRevisaoManual = 0;
  let batch = db.batch();
  let opsNoBatch = 0;
  const TAMANHO_LOTE = 400;

  for (const docs of grupos.values()) {
    if (docs.length < 2) continue;
    gruposComDuplicata++;

    const refPorId = new Map(docs.map((d) => [d.ref.id, d.ref]));
    const decisao = resolveDuplicateGroup(
      docs.map((d) => ({
        id: d.ref.id,
        status: d.data.status,
        criadoEmMillis: d.data.criado_em?.toMillis?.() ?? 0,
      })),
    );

    if (decisao.ignorar) {
      ignoradasRevisaoManual++;
      continue;
    }

    for (const id of decisao.desconsiderarIds) {
      batch.update(refPorId.get(id), {
        status: 4,
        desconsiderado_em: FieldValue.serverTimestamp(),
        desconsiderado_motivo: "duplicata_mensalidade",
      });
      resolvidasAutomaticamente++;
      opsNoBatch++;
      if (opsNoBatch >= TAMANHO_LOTE) {
        await batch.commit();
        batch = db.batch();
        opsNoBatch = 0;
      }
    }
  }
  if (opsNoBatch > 0) await batch.commit();

  return { gruposComDuplicata, resolvidasAutomaticamente, ignoradasRevisaoManual };
}

/**
 * Varre cobranças ainda PENDENTES (`status === 0`, inclui as já vencidas —
 * "Atrasado" é só um estado derivado, nunca persistido) e desconsidera as
 * que ficaram órfãs:
 *
 *  * `plano_id` preenchido mas o plano foi excluído (`ativo !== true` ou o
 *    doc nem existe mais).
 *  * `modalidade_id` preenchido mas o aluno não tem mais um
 *    `planos_modalidade` ativo pra essa modalidade (foi desvinculado).
 *
 * Nunca toca em cobrança paga, prevista, desconsiderada, ou em cobrança
 * avulsa sem plano (`tipo === "Taxa de Matrícula"`) — só mensalidade
 * pendente realmente travada num plano/vínculo que não existe mais.
 */
async function limparCobrancasOrfasCore(academiaId) {
  const academiaRef = db.collection("academias").doc(academiaId);
  const [pagamentosSnap, planosSnap, planosModalidadeSnap] = await Promise.all([
    academiaRef.collection("pagamentos").where("status", "==", 0).get(),
    academiaRef.collection("planos").get(),
    academiaRef.collection("planos_modalidade").where("ativo", "==", true).get(),
  ]);

  const planosAtivos = new Set(
    planosSnap.docs.filter((d) => d.data().ativo === true).map((d) => d.id),
  );
  const vinculosAtivos = new Set(
    planosModalidadeSnap.docs.map(
      (d) => `${String(d.data().aluno_id ?? "")}|${String(d.data().modalidade_id ?? "")}`,
    ),
  );

  let analisadas = 0;
  let canceladas = 0;
  let batch = db.batch();
  let opsNoBatch = 0;
  const TAMANHO_LOTE = 400;

  for (const doc of pagamentosSnap.docs) {
    const data = doc.data();
    if (!eMensalidade(data)) continue;
    analisadas++;

    const planoId = String(data.plano_id ?? "").trim();
    const modalidadeId = String(data.modalidade_id ?? "").trim();
    const alunoId = String(data.aluno_id ?? "").trim();

    let motivo = null;
    if (planoId && !planosAtivos.has(planoId)) {
      motivo = "plano_removido";
    } else if (modalidadeId && alunoId && !vinculosAtivos.has(`${alunoId}|${modalidadeId}`)) {
      motivo = "aluno_desvinculado_modalidade";
    }
    if (!motivo) continue;

    batch.update(doc.ref, {
      status: 4,
      desconsiderado_em: FieldValue.serverTimestamp(),
      desconsiderado_motivo: motivo,
    });
    canceladas++;
    opsNoBatch++;
    if (opsNoBatch >= TAMANHO_LOTE) {
      await batch.commit();
      batch = db.batch();
      opsNoBatch = 0;
    }
  }
  if (opsNoBatch > 0) await batch.commit();

  return { cobrancasAnalisadas: analisadas, cobrancasCanceladas: canceladas };
}

/**
 * Academia com `cobranca_por_modalidade_ativa`: desconsidera a mensalidade
 * LEGADA (sem `modalidade_id`, ainda Pendente ou Prevista) quando o mesmo
 * aluno já tem, na mesma competência, uma cobrança POR MODALIDADE ativa
 * (qualquer status diferente de Desconsiderado).
 *
 * Contexto: ao virar a academia para cobrança por modalidade, as cobranças
 * legadas já geradas (inclusive os 12 meses antecipados) continuam no banco
 * ao lado das novas — e `mergeDuplicateChargesCore` não as vê como duplicata,
 * pois agrupa por modalidade. Resultado: 2 cards pro mesmo aluno/mês.
 *
 * Seguro por construção:
 *  * só roda com a flag ligada (no modelo legado, sem modalidade é o normal);
 *  * só mexe em legada Pendente (0) / Prevista (3) — nunca Paga (1);
 *  * só desconsidera se existir a cobrança por modalidade correspondente,
 *    então aluno que só tem legada continua cobrado;
 *  * nunca exclui documento — marca `status: 4` com motivo registrado.
 */
async function desconsiderarLegadasComModalidadeCore(academiaId) {
  const academiaRef = db.collection("academias").doc(academiaId);
  const academiaSnap = await academiaRef.get();
  if (academiaSnap.data()?.cobranca_por_modalidade_ativa !== true) {
    return { legadasDesconsideradas: 0, aplicavel: false };
  }

  const snap = await academiaRef.collection("pagamentos").get();

  const comModalidade = new Set(); // "alunoId|mes"
  const legadas = []; // { ref, chave }
  for (const doc of snap.docs) {
    const data = doc.data();
    if (data.status === 4) continue;
    if (!eMensalidade(data)) continue;
    const alunoId = String(data.aluno_id ?? "").trim();
    const mes = mesReferenciaEfetiva(data);
    if (!alunoId || !mes) continue;
    const chave = `${alunoId}|${mes}`;

    if (String(data.modalidade_id ?? "").trim()) {
      comModalidade.add(chave);
    } else if (data.status === 0 || data.status === 3) {
      legadas.push({ ref: doc.ref, chave });
    }
  }

  let desconsideradas = 0;
  let batch = db.batch();
  let opsNoBatch = 0;
  const TAMANHO_LOTE = 400;
  for (const { ref, chave } of legadas) {
    if (!comModalidade.has(chave)) continue;
    batch.update(ref, {
      status: 4,
      desconsiderado_em: FieldValue.serverTimestamp(),
      desconsiderado_motivo: "legada_com_cobranca_por_modalidade",
    });
    desconsideradas++;
    opsNoBatch++;
    if (opsNoBatch >= TAMANHO_LOTE) {
      await batch.commit();
      batch = db.batch();
      opsNoBatch = 0;
    }
  }
  if (opsNoBatch > 0) await batch.commit();

  return { legadasDesconsideradas: desconsideradas, aplicavel: true };
}

exports.limparCobrancasOrfas = onCall(IDENTITY_FUNCTION_OPTIONS, async (request) => {
  if (!request.auth || request.auth.token.firebase?.sign_in_provider === "anonymous") {
    throw new HttpsError("unauthenticated", "É necessário autenticar antes de limpar cobranças.");
  }

  const academiaId = String(request.data?.academiaId ?? "").trim();
  if (!academiaId) {
    throw new HttpsError("invalid-argument", "Informe a academia.");
  }

  const authority = await loadFinanceAuthority(request.auth.uid, academiaId);
  if (!authority) {
    throw new HttpsError("permission-denied", "Você não tem permissão para gerenciar o financeiro desta academia.");
  }

  const result = await limparCobrancasOrfasCore(academiaId);

  logger.info("Cobranças órfãs limpas", { academiaId, ...result, chamadoPor: request.auth.uid });
  return { ok: true, ...result };
});

exports.mergeDuplicateCharges = onCall(IDENTITY_FUNCTION_OPTIONS, async (request) => {
  if (!request.auth || request.auth.token.firebase?.sign_in_provider === "anonymous") {
    throw new HttpsError("unauthenticated", "É necessário autenticar antes de corrigir duplicatas.");
  }

  const academiaId = String(request.data?.academiaId ?? "").trim();
  if (!academiaId) {
    throw new HttpsError("invalid-argument", "Informe a academia.");
  }

  const authority = await loadFinanceAuthority(request.auth.uid, academiaId);
  if (!authority) {
    throw new HttpsError("permission-denied", "Você não tem permissão para gerenciar o financeiro desta academia.");
  }

  const result = await mergeDuplicateChargesCore(academiaId);
  // Legadas que ficaram ao lado das cobranças por modalidade contam como
  // duplicata resolvida pro usuário (mesmo botão, mesma mensagem de sucesso).
  const legadas = await desconsiderarLegadasComModalidadeCore(academiaId);
  result.resolvidasAutomaticamente += legadas.legadasDesconsideradas;

  logger.info("Mensalidades duplicadas corrigidas", { academiaId, ...result, chamadoPor: request.auth.uid });
  return { ok: true, ...result };
});

exports._test = {
  ensureChargesForPeriodCore,
  ensureChargesForNextMonths,
  disregardChargesBeforePeriodCore,
  mergeDuplicateChargesCore,
  limparCobrancasOrfasCore,
  desconsiderarLegadasComModalidadeCore,
  loadFinanceAuthority,
};
