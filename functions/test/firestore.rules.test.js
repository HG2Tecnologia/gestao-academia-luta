"use strict";

const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const firebase = require("firebase/compat/app");
require("firebase/compat/firestore");
const {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} = require("@firebase/rules-unit-testing");

const projectId = "sensei-manager-test";
let environment;

test.before(async () => {
  const rulesPath = path.join(__dirname, "..", "..", "scripts", "migrate-firestore", "firestore.rules");
  environment = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: "127.0.0.1",
      port: 8080,
      rules: fs.readFileSync(rulesPath, "utf8"),
    },
  });

  await environment.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc("academias/academy-fixture").set({ nome: "Academia Fixture" });
    await firestore.doc("academias/academy-secondary").set({ nome: "Academia Secondary" });
    await firestore.doc("academias/academy-fixture/usuarios/student-a").set({
      nome: "Maria Fixture",
      perfil: 3,
      telefone_digits: "21999999999",
    });
  });
});

test.after(async () => {
  await environment?.cleanup();
});

test.afterEach(async () => {
  await environment?.clearFirestore();
  await environment?.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc("academias/academy-fixture").set({ nome: "Academia Fixture" });
    await firestore.doc("academias/academy-secondary").set({ nome: "Academia Secondary" });
    await firestore.doc("academias/academy-fixture/usuarios/student-a").set({
      nome: "Maria Fixture",
      perfil: 3,
      telefone_digits: "21999999999",
    });
  });
});

test("sessão anônima não consegue ler perfil no Primeiro Acesso", async () => {
  const firestore = environment
    .authenticatedContext("anonymous-fixture", {
      firebase: { sign_in_provider: "anonymous" },
    })
    .firestore();

  await assertFails(
    firestore.doc("academias/academy-fixture/usuarios/student-a").get(),
  );
});

test("cliente não pode criar lookup próprio declarando perfil Admin", async () => {
  const firestore = environment
    .authenticatedContext("attacker-fixture", { email: "fixture@example.invalid" })
    .firestore();

  await assertFails(
    firestore.doc("usuariosFirebase/attacker-fixture").set({
      academiaId: "academy-fixture",
      usuarioId: "attacker-profile",
      perfil: "Admin",
      nome: "Fixture",
    }),
  );
});

test("conta v2 lê duas academias sem herdar Admin para o segundo tenant", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("usuariosFirebase/account-v2").set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Admin",
      academy_ids: ["academy-fixture", "academy-secondary"],
      roles_by_academy: {
        "academy-fixture": ["Admin"],
        "academy-secondary": ["Aluno"],
      },
    });
  });
  const firestore = environment.authenticatedContext("account-v2").firestore();

  await assertSucceeds(firestore.doc("academias/academy-secondary").get());
  await assertSucceeds(
    firestore.doc("academias/academy-fixture/turmas/class-a").set({ nome: "Permitida" }),
  );
  await assertFails(
    firestore.doc("academias/academy-secondary/turmas/class-b").set({ nome: "Negada" }),
  );
});

test("cadastro da academia cria apenas o próprio Admin em batch validado", async () => {
  const uid = "new-academy-owner";
  const firestore = environment.authenticatedContext(uid, {
    email: "owner@example.invalid",
  }).firestore();
  const academyId = "new-academy";
  const userId = "new-admin";
  const key = `${academyId}|usuarios|${userId}`;
  const batch = firestore.batch();
  batch.set(firestore.doc(`academias/${academyId}`), {
    nome: "Nova Academia",
    created_by_uid: uid,
  });
  batch.set(firestore.doc(`academias/${academyId}/usuarios/${userId}`), {
    nome: "Novo Admin",
    perfil: 0,
    firebase_uid: uid,
  });
  batch.set(firestore.doc(`usuariosFirebase/${uid}`), {
    schemaVersion: 2,
    uid,
    status: "active",
    academiaId: academyId,
    usuarioId: userId,
    perfil: "Admin",
    academy_ids: [academyId],
    profile_keys: [key],
    roles_by_academy: { [academyId]: ["Admin"] },
  });

  await assertSucceeds(batch.commit());
});

test("nem o Admin da academia lê ou escreve a subcoleção _atribuicao pelo cliente", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("usuariosFirebase/admin-fixture").set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Admin",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Admin"] },
    });
    await context.firestore().doc("academias/academy-fixture/_atribuicao/dados").set({
      classificacao: "identificada",
      utm_source: "google",
    });
  });
  const firestore = environment.authenticatedContext("admin-fixture").firestore();

  await assertFails(
    firestore.doc("academias/academy-fixture/_atribuicao/dados").get(),
  );
  await assertFails(
    firestore.doc("academias/academy-fixture/_atribuicao/dados").set({ utm_source: "forjado" }),
  );
});

test("nem o Admin da academia lê ou escreve o log automático de auditoria (logs_auditoria) pelo cliente", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("usuariosFirebase/admin-logs-fixture").set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Admin",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Admin"] },
    });
    await context.firestore().doc("academias/academy-fixture/logs_auditoria/log-1").set({
      colecao: "pagamentos",
      documento_id: "pagamento-1",
      tipo_mudanca: "update",
    });
  });
  const firestore = environment.authenticatedContext("admin-logs-fixture").firestore();

  await assertFails(
    firestore.doc("academias/academy-fixture/logs_auditoria/log-1").get(),
  );
  await assertFails(
    firestore.doc("academias/academy-fixture/logs_auditoria/log-1").set({ tipo_mudanca: "forjado" }),
  );
});

test("Admin não consegue se auto-conceder o plano Pro escrevendo plano_tipo direto na academia", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("usuariosFirebase/admin-plano-fixture").set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Admin",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Admin"] },
    });
  });
  const firestore = environment.authenticatedContext("admin-plano-fixture").firestore();

  await assertFails(
    firestore.doc("academias/academy-fixture").update({ plano_tipo: 1 }),
  );
  await assertFails(
    firestore.doc("academias/academy-fixture").update({
      plano_tipo: 1,
      plano_expiracao: "2099-01-01T00:00:00.000Z",
      plano_plataforma: "ios",
    }),
  );
  // Mistura um campo legítimo com um protegido — ainda tem que barrar, não
  // basta escrever todos os campos legítimos que quiser desde que nenhum
  // protegido esteja junto.
  await assertFails(
    firestore.doc("academias/academy-fixture").update({
      nome: "Nome Novo",
      plano_ambiente: "production",
    }),
  );
  // academia_parceira também é protegido: é só a HG2 quem decide quem é
  // parceiro (e, via trigger, quem ganha Pro de cortesia por isso) — não o
  // Admin da própria academia.
  await assertFails(
    firestore.doc("academias/academy-fixture").update({ academia_parceira: true }),
  );
});

test("Admin não consegue liberar o próprio acesso nem estender o teste", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("usuariosFirebase/admin-acesso").set({
      academiaId: "academy-fixture", academy_ids: ["academy-fixture"], perfil: "Admin",
    });
  });
  const academia = environment.authenticatedContext("admin-acesso")
    .firestore().doc("academias/academy-fixture");
  await assertFails(academia.update({ acesso_liberado: true }));
  await assertFails(academia.update({ criado_em: new Date() }));
  await assertSucceeds(academia.update({ nome: "Novo nome" }));
});

test("Admin continua editando normalmente os outros campos da academia (não regride)", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("usuariosFirebase/admin-plano-fixture-2").set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Admin",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Admin"] },
    });
  });
  const firestore = environment.authenticatedContext("admin-plano-fixture-2").firestore();

  await assertSucceeds(
    firestore.doc("academias/academy-fixture").update({
      nome: "Nome Atualizado",
      telefone: "21999998888",
    }),
  );
});

test("plano gratuito: Admin cria a 1ª turma mas a 2ª é barrada pelo limite", async () => {
  // O emulador deste teste só roda Firestore/Auth, não as Cloud Functions —
  // então o contador não incrementa sozinho como incrementaria em produção
  // (manterContagemTurmasAtivas). Simula o resultado dessa function direto
  // via withSecurityRulesDisabled, igual já fazemos pro teste de alunos.
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("usuariosFirebase/admin-limite-turmas").set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Admin",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Admin"] },
    });
  });
  const firestore = environment.authenticatedContext("admin-limite-turmas").firestore();

  await assertSucceeds(
    firestore.doc("academias/academy-fixture/turmas/turma-1").set({ nome: "Turma 1", ativo: true }),
  );
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("academias/academy-fixture").update({ turmas_ativas_contagem: 1 });
  });
  await assertFails(
    firestore.doc("academias/academy-fixture/turmas/turma-2").set({ nome: "Turma 2", ativo: true }),
  );
});

test("plano gratuito: turma extra é permitida quando academia é Pro", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("academias/academy-fixture").update({ plano_tipo: 1 });
    await context.firestore().doc("usuariosFirebase/admin-pro-turmas").set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Admin",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Admin"] },
    });
  });
  const firestore = environment.authenticatedContext("admin-pro-turmas").firestore();

  await assertSucceeds(
    firestore.doc("academias/academy-fixture/turmas/turma-1").set({ nome: "Turma 1", ativo: true }),
  );
  await assertSucceeds(
    firestore.doc("academias/academy-fixture/turmas/turma-2").set({ nome: "Turma 2", ativo: true }),
  );
});

test("plano gratuito: 6º aluno é barrado pelo limite de 5", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("academias/academy-fixture").update({ alunos_ativos_contagem: 5 });
    await context.firestore().doc("usuariosFirebase/admin-limite-alunos").set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Admin",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Admin"] },
    });
  });
  const firestore = environment.authenticatedContext("admin-limite-alunos").firestore();

  await assertFails(
    firestore.doc("academias/academy-fixture/usuarios/aluno-6").set({
      nome: "Aluno 6",
      perfil: 3,
      ativo: true,
    }),
  );
});

test("plano gratuito: funcionário extra é barrado pelo limite de 1", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("usuariosFirebase/admin-limite-equipe").set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Admin",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Admin"] },
    });
  });
  const firestore = environment.authenticatedContext("admin-limite-equipe").firestore();

  await assertSucceeds(
    firestore.doc("academias/academy-fixture/funcionarios/func-1").set({ nome: "Func 1" }),
  );
  // Mesmo motivo do teste de turmas: simula aqui o que
  // manterContagemFuncionarios faria em produção.
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("academias/academy-fixture").update({ funcionarios_contagem: 1 });
  });
  await assertFails(
    firestore.doc("academias/academy-fixture/funcionarios/func-2").set({ nome: "Func 2" }),
  );
});

test("Admin não consegue zerar os contadores de limite de plano direto na academia", async () => {
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc("academias/academy-fixture").update({ turmas_ativas_contagem: 1 });
    await context.firestore().doc("usuariosFirebase/admin-contador-fixture").set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Admin",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Admin"] },
    });
  });
  const firestore = environment.authenticatedContext("admin-contador-fixture").firestore();

  await assertFails(
    firestore.doc("academias/academy-fixture").update({ turmas_ativas_contagem: 0 }),
  );
});

test("regressão: se a proteção dos campos de plano sumir da regra, a escrita REABRE (prova que ela é necessária)", async () => {
  // Mesmo espírito do teste de regressão de `_atribuicao` acima: aplica uma
  // cópia DELIBERADAMENTE REGREDIDA das regras (remove só a condição extra
  // de `camposPlanoProtegidos()`, voltando ao `allow update` original) pra
  // provar que, sem ela, qualquer Admin volta a conseguir se auto-conceder
  // o plano Pro.
  const rulesPath = path.join(__dirname, "..", "..", "scripts", "migrate-firestore", "firestore.rules");
  // Normaliza CRLF (checkout no Windows), senão os trechos substituídos abaixo não casam.
  const rulesOriginais = fs.readFileSync(rulesPath, "utf8").replace(/\r\n/g, "\n");
  const rulesRegredidas = rulesOriginais.replace(
    "allow update: if isAdminOuSecretaria(academiaId) &&\n        !request.resource.data.diff(resource.data).affectedKeys()\n          .hasAny(camposPlanoProtegidos());",
    "allow update: if isAdminOuSecretaria(academiaId);",
  );

  if (rulesRegredidas === rulesOriginais) {
    throw new Error("A regressão simulada não alterou o arquivo de regras — teste inválido.");
  }

  const projectIdRegressao = "sensei-manager-test-regressao-plano";
  const ambienteRegredido = await initializeTestEnvironment({
    projectId: projectIdRegressao,
    firestore: {
      host: "127.0.0.1",
      port: 8080,
      rules: rulesRegredidas,
    },
  });

  try {
    await ambienteRegredido.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc("academias/academy-fixture").set({ nome: "Academia Fixture" });
      await context.firestore().doc("usuariosFirebase/admin-regressao-plano").set({
        schemaVersion: 2,
        academiaId: "academy-fixture",
        perfil: "Admin",
        academy_ids: ["academy-fixture"],
        roles_by_academy: { "academy-fixture": ["Admin"] },
      });
    });
    const firestore = ambienteRegredido.authenticatedContext("admin-regressao-plano").firestore();

    await assertSucceeds(
      firestore.doc("academias/academy-fixture").update({ plano_tipo: 1 }),
    );
  } finally {
    await ambienteRegredido.cleanup();
  }
});

test("regressão: se a exclusão de _atribuicao sumir do match genérico, o acesso REABRE (prova que a proteção depende dos dois blocos)", async () => {
  // Isto não testa o `firestore.rules` real do projeto — testa uma cópia
  // DELIBERADAMENTE REGREDIDA (remove só a exclusão de '_atribuicao' do
  // match genérico "resto", mantendo o match específico com
  // `allow read, write: if false` intacto) pra provar que, SOZINHO, o
  // bloco específico não basta. Isso é a demonstração concreta do aviso
  // escrito no topo do bloco `_atribuicao` do arquivo real: um rollback
  // que restaure só metade da proteção reabre o acesso.
  const rulesPath = path.join(__dirname, "..", "..", "scripts", "migrate-firestore", "firestore.rules");
  // Normaliza CRLF (checkout no Windows), senão os trechos substituídos abaixo não casam.
  const rulesOriginais = fs.readFileSync(rulesPath, "utf8").replace(/\r\n/g, "\n");
  const rulesRegredidas = rulesOriginais
    .replace(
      "colecao != '_atribuicao' && colecao != 'logs_auditoria' && pertenceAcademia(academiaId)",
      "colecao != 'logs_auditoria' && pertenceAcademia(academiaId)",
    )
    .replace("colecao in ['usuarios', 'funcionarios', '_atribuicao']", "colecao in ['usuarios', 'funcionarios']");

  // Confirma que a substituição realmente mudou o texto (senão o teste
  // passaria por engano, sem provar nada).
  if (rulesRegredidas === rulesOriginais) {
    throw new Error("A regressão simulada não alterou o arquivo de regras — teste inválido.");
  }

  const projectIdRegressao = "sensei-manager-test-regressao";
  const ambienteRegredido = await initializeTestEnvironment({
    projectId: projectIdRegressao,
    firestore: {
      host: "127.0.0.1",
      port: 8080,
      rules: rulesRegredidas,
    },
  });

  try {
    await ambienteRegredido.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc("usuariosFirebase/admin-regressao").set({
        schemaVersion: 2,
        academiaId: "academy-fixture",
        perfil: "Admin",
        academy_ids: ["academy-fixture"],
        roles_by_academy: { "academy-fixture": ["Admin"] },
      });
      await context.firestore().doc("academias/academy-fixture/_atribuicao/dados").set({
        classificacao: "identificada",
      });
    });
    const firestore = ambienteRegredido.authenticatedContext("admin-regressao").firestore();

    // Com a regressão, a leitura TEM que suceder — é isso que prova que a
    // exclusão no match genérico é indispensável, não redundante.
    await assertSucceeds(firestore.doc("academias/academy-fixture/_atribuicao/dados").get());
  } finally {
    await ambienteRegredido.cleanup();
  }
});

test("regressão: se a exclusão de logs_auditoria sumir do match genérico, o acesso REABRE", async () => {
  // Mesmo espírito dos dois testes de regressão de `_atribuicao` acima —
  // prova que o bloco específico `allow read, write: if false` de
  // `logs_auditoria`, sozinho, não basta sem a exclusão no match genérico.
  const rulesPath = path.join(__dirname, "..", "..", "scripts", "migrate-firestore", "firestore.rules");
  const rulesOriginais = fs.readFileSync(rulesPath, "utf8").replace(/\r\n/g, "\n");
  const rulesRegredidas = rulesOriginais
    .replace(
      "colecao != '_atribuicao' && colecao != 'logs_auditoria' && pertenceAcademia(academiaId)",
      "colecao != '_atribuicao' && pertenceAcademia(academiaId)",
    )
    .replace(
      "colecao in ['usuarios', 'funcionarios', 'turmas', '_atribuicao', 'logs_auditoria']",
      "colecao in ['usuarios', 'funcionarios', 'turmas', '_atribuicao']",
    );

  if (rulesRegredidas === rulesOriginais) {
    throw new Error("A regressão simulada não alterou o arquivo de regras — teste inválido.");
  }

  const projectIdRegressao = "sensei-manager-test-regressao-logs";
  const ambienteRegredido = await initializeTestEnvironment({
    projectId: projectIdRegressao,
    firestore: {
      host: "127.0.0.1",
      port: 8080,
      rules: rulesRegredidas,
    },
  });

  try {
    await ambienteRegredido.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc("usuariosFirebase/admin-regressao-logs").set({
        schemaVersion: 2,
        academiaId: "academy-fixture",
        perfil: "Admin",
        academy_ids: ["academy-fixture"],
        roles_by_academy: { "academy-fixture": ["Admin"] },
      });
      await context.firestore().doc("academias/academy-fixture/logs_auditoria/log-1").set({
        colecao: "pagamentos",
      });
    });
    const firestore = ambienteRegredido.authenticatedContext("admin-regressao-logs").firestore();

    await assertSucceeds(firestore.doc("academias/academy-fixture/logs_auditoria/log-1").get());
  } finally {
    await ambienteRegredido.cleanup();
  }
});

async function adminDaFixture(uid) {
  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(`usuariosFirebase/${uid}`).set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Admin",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Admin"] },
    });
  });
  return environment.authenticatedContext(uid).firestore();
}

test("academia nova só nasce sem plano", async () => {
  const uid = "creator-fixture";
  const firestore = environment.authenticatedContext(uid).firestore();
  const base = { nome: "Nova", created_by_uid: uid };

  await assertSucceeds(firestore.doc("academias/nova-zero").set({ ...base, plano_tipo: 0 }));
  await assertSucceeds(firestore.doc("academias/nova-sem-campo").set(base));

  const proibidos = [
    { plano_tipo: 1 },
    { plano_tipo: 0, plano_status: "periodo_carencia" },
    { plano_tipo: 0, plano_origem: "cortesia" },
    { plano_tipo: 0, plano_expiracao: "2099-01-01T00:00:00.000Z" },
    { plano_tipo: 0, plano_original_transaction_id: "alheia" },
    { plano_tipo: 0, acesso_web: true },
    { plano_tipo: 0, alunos_ativos_contagem: -100 },
  ];
  for (const [i, extra] of proibidos.entries()) {
    await assertFails(firestore.doc(`academias/nova-proibida-${i}`).set({ ...base, ...extra }));
  }
});

test("Admin não altera situação, origem, renovação nem acesso ao web", async () => {
  const firestore = await adminDaFixture("admin-campos-novos");
  for (const campos of [
    { plano_status: "periodo_carencia" },
    { plano_origem: "cortesia" },
    { plano_renovacao_automatica: true },
    { acesso_web: true },
  ]) {
    await assertFails(firestore.doc("academias/academy-fixture").update(campos));
  }
  await assertSucceeds(firestore.doc("academias/academy-fixture").update({ nome: "Novo nome" }));
});

test("cliente não lê nem grava o vínculo de assinaturas", async () => {
  const firestore = await adminDaFixture("admin-vinculo");
  await assertFails(firestore.doc("vinculos_assinatura/x").get());
  await assertFails(firestore.doc("vinculos_assinatura/x").set({ academiaId: "academy-fixture" }));
});

// ── Teste de 30 dias ────────────────────────────────────────────────────────

const DIA = 24 * 60 * 60 * 1000;

async function academiaNoLimite(criadaHaDias, trialDias) {
  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc("academias/academy-fixture").update({
      criado_em: new Date(Date.now() - criadaHaDias * DIA),
      alunos_ativos_contagem: 5,
      turmas_ativas_contagem: 1,
      funcionarios_contagem: 1,
    });
    if (trialDias !== undefined) {
      await db.doc("config/geral").set({ trial_dias: trialDias });
    }
  });
  const db = await adminDaFixture(`admin-teste-${criadaHaDias}-${trialDias}`);
  return [
    () => db.doc("academias/academy-fixture/usuarios/aluno-extra").set({ perfil: 3, ativo: true }),
    () => db.doc("academias/academy-fixture/turmas/turma-extra").set({ ativo: true }),
    () => db.doc("academias/academy-fixture/funcionarios/func-extra").set({ nome: "Extra" }),
  ];
}

test("durante o teste não há limite de alunos, turmas ou funcionários", async () => {
  for (const criar of await academiaNoLimite(10)) await assertSucceeds(criar());
});

test("terminado o teste, os limites do grátis voltam a valer", async () => {
  for (const criar of await academiaNoLimite(31)) await assertFails(criar());
});

test("config/geral.trial_dias aumenta o prazo do teste", async () => {
  for (const criar of await academiaNoLimite(40, 60)) await assertSucceeds(criar());
});

test("config/geral.trial_dias inválido volta aos 30 dias", async () => {
  for (const criar of await academiaNoLimite(31, 0)) await assertFails(criar());
});

test("cliente não escolhe a data de criação da academia", async () => {
  const uid = "creator-data";
  const db = environment.authenticatedContext(uid).firestore();
  const base = { nome: "Nova", created_by_uid: uid, plano_tipo: 0 };
  await assertSucceeds(
    db.doc("academias/nova-hora-servidor").set({
      ...base, criado_em: firebase.firestore.FieldValue.serverTimestamp(),
    })
  );
  await assertFails(
    db.doc("academias/nova-data-futura").set({ ...base, criado_em: new Date(Date.now() + 365 * DIA) })
  );

  const admin = await adminDaFixture("admin-criado-em");
  await assertFails(admin.doc("academias/academy-fixture").update({ criado_em: new Date() }));
  await assertFails(admin.doc("academias/academy-fixture").update({ web_cortesia_ate: new Date() }));
});

test("Professor marca o próprio progresso do onboarding, mas não altera outros campos do próprio doc", async () => {
  const uid = "prof-onboarding";
  await environment.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc(`usuariosFirebase/${uid}`).set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Professor",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Professor"] },
    });
    await firestore.doc("academias/academy-fixture/funcionarios/prof-doc").set({
      nome: "Professor Fixture",
      perfil: "Professor",
      firebaseUid: uid,
      permissoes: { tela_turmas: true },
    });
  });
  const db = environment.authenticatedContext(uid).firestore();

  await assertSucceeds(
    db.doc("academias/academy-fixture/funcionarios/prof-doc").update({
      onboarding_estado: { versao: "2026-01-01T00:00:00.000Z", concluido: true },
    }),
  );
  await assertFails(
    db.doc("academias/academy-fixture/funcionarios/prof-doc").update({
      permissoes: { tela_turmas: false },
    }),
  );
});

test("Aluno marca o próprio progresso do onboarding no doc de usuarios", async () => {
  const uid = "aluno-onboarding";
  await environment.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc(`usuariosFirebase/${uid}`).set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Aluno",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Aluno"] },
    });
    await firestore.doc("academias/academy-fixture/usuarios/aluno-onboarding-doc").set({
      nome: "Aluno Fixture",
      perfil: 3,
      firebaseUid: uid,
    });
  });
  const db = environment.authenticatedContext(uid).firestore();

  await assertSucceeds(
    db.doc("academias/academy-fixture/usuarios/aluno-onboarding-doc").update({
      onboarding_estado: { versao: "2026-01-01T00:00:00.000Z", concluido: true },
    }),
  );
});

test("Professor sem professorPodeLancar é bloqueado ao lançar ponto de ranking", async () => {
  const uid = "prof-ranking-sem-permissao";
  await environment.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc(`usuariosFirebase/${uid}`).set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Professor",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Professor"] },
    });
    await firestore.doc("academias/academy-fixture/rankings_custom/rk-fechado").set({
      nome: "Ranking fechado",
      ativo: true,
      professorPodeLancar: false,
    });
  });
  const db = environment.authenticatedContext(uid).firestore();

  await assertFails(
    db.collection("academias/academy-fixture/lancamentos_ponto").add({
      ranking_id: "rk-fechado",
      aluno_id: "aluno-x",
      pontos: 5,
      tipo: "manual",
    }),
  );
});

test("Professor com professorPodeLancar lança ponto de ranking normalmente", async () => {
  const uid = "prof-ranking-com-permissao";
  await environment.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc(`usuariosFirebase/${uid}`).set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Professor",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Professor"] },
    });
    await firestore.doc("academias/academy-fixture/rankings_custom/rk-aberto").set({
      nome: "Ranking aberto",
      ativo: true,
      professorPodeLancar: true,
    });
  });
  const db = environment.authenticatedContext(uid).firestore();

  await assertSucceeds(
    db.collection("academias/academy-fixture/lancamentos_ponto").add({
      ranking_id: "rk-aberto",
      aluno_id: "aluno-x",
      pontos: 5,
      tipo: "manual",
    }),
  );
});

test("Aluno não escreve em rankings_custom nem lançamentos manuais, só lê", async () => {
  const uid = "aluno-ranking-leitor";
  await environment.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await firestore.doc(`usuariosFirebase/${uid}`).set({
      schemaVersion: 2,
      academiaId: "academy-fixture",
      perfil: "Aluno",
      academy_ids: ["academy-fixture"],
      roles_by_academy: { "academy-fixture": ["Aluno"] },
    });
    await firestore.doc("academias/academy-fixture/rankings_custom/rk-aluno").set({
      nome: "Ranking aluno",
      ativo: true,
      visivelParaAluno: true,
    });
  });
  const db = environment.authenticatedContext(uid).firestore();

  await assertSucceeds(db.doc("academias/academy-fixture/rankings_custom/rk-aluno").get());
  await assertFails(
    db.doc("academias/academy-fixture/rankings_custom/rk-aluno").update({ ativo: false }),
  );
  await assertFails(
    db.collection("academias/academy-fixture/lancamentos_ponto").add({
      ranking_id: "rk-aluno",
      aluno_id: uid,
      pontos: 100,
      tipo: "manual",
    }),
  );
});
