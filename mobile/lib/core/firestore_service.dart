import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'academia_seeds.dart';
import 'grau_colorido.dart';
import 'permissoes.dart';

class CheckinBloqueadoException implements Exception {
  const CheckinBloqueadoException(this.mensagem);
  final String mensagem;

  @override
  String toString() => mensagem;
}

class _LimiteDiasSemanaResultado {
  const _LimiteDiasSemanaResultado({required this.modo, required this.mensagem});
  final String modo;
  final String mensagem;
}

/// Substitui todas as chamadas de API REST ao backend Render.
/// Todos os dados vêm diretamente do Firebase Firestore.
class FirestoreService {
  // `late` — só toca no Firebase de verdade quando algum método é chamado.
  // Isso permite criar uma subclasse fake em teste (que sobrescreve todos os
  // métodos usados pela tela sob teste) sem precisar inicializar o Firebase.
  late final _db = FirebaseFirestore.instance;

  CollectionReference _col(String academiaId, String sub) =>
      _db.collection('academias').doc(academiaId).collection(sub);

  DocumentReference _doc(String academiaId, String sub, String id) =>
      _col(academiaId, sub).doc(id);

  // Converte Timestamp Firestore → String ISO para compatibilidade com a UI existente
  Map<String, dynamic> _convertDoc(DocumentSnapshot doc) {
    final data = doc.data() as Map<String, dynamic>? ?? {};
    return _convertMap({'id': doc.id, ...data});
  }

  Map<String, dynamic> _convertMap(Map<String, dynamic> map) {
    return map.map((k, v) {
      if (v is Timestamp) return MapEntry(k, v.toDate().toIso8601String());
      if (v is Map<String, dynamic>) return MapEntry(k, _convertMap(v));
      return MapEntry(k, v);
    });
  }

  // ─── LOOKUP / AUTH ─────────────────────────────────────────────────────────

  /// Retorna {academiaId, usuarioId, perfil, nome, email, permissoes, perfis?} para o UID Firebase atual.
  Future<Map<String, dynamic>?> getUserByFirebaseUid(String uid) async {
    final doc = await _db.collection('usuariosFirebase').doc(uid).get();
    if (!doc.exists) return null;
    final data = Map<String, dynamic>.from(doc.data() as Map<String, dynamic>);

    final colecao = data['colecao'] as String? ?? 'usuarios';
    final usuarioId = data['usuarioId'] as String?;
    final academiaId = data['academiaId'] as String?;
    var perfil = data['perfil'] as String? ?? '';
    Map<String, bool> permissoes = permissoesParaPerfil(perfil);
    String? telefoneBusca;
    var emailBusca = data['email'] as String?;

    if (usuarioId != null && academiaId != null) {
      try {
        final ownDoc = await _doc(academiaId, colecao, usuarioId).get();
        final ownData = ownDoc.data() as Map<String, dynamic>?;
        if (ownData != null) {
          // Sempre reflete o perfil ATUAL do funcionário/aluno, não o
          // congelado neste doc (que só é atualizado na ativação da conta).
          final perfilAtual = ownData['perfil'] as String?;
          if (perfilAtual != null && perfilAtual.isNotEmpty)
            perfil = perfilAtual;
          telefoneBusca = ownData['telefone'] as String?;
          if (emailBusca == null || emailBusca.isEmpty) {
            emailBusca = ownData['email'] as String?;
          }
          if (colecao == 'funcionarios') {
            final rawPerm = ownData['permissoes'];
            permissoes = rawPerm is Map
                ? rawPerm.map((k, v) => MapEntry(k.toString(), v == true))
                : permissoesParaPerfil(perfil);
          }
        }
      } catch (_) {}
    }

    // Schema v2: os vínculos foram validados e persistidos server-side.
    var perfis = <Map<String, dynamic>>[];
    final schemaVersion = data['schemaVersion'] as int? ?? 1;
    final rawProfileRefs = data['profile_refs'];
    if (schemaVersion >= 2 && rawProfileRefs is List) {
      perfis = rawProfileRefs
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();
    }

    // Compatibilidade com contas v1 durante a janela de rollout. Contas v2
    // nunca inferem autorização no cliente a partir de telefone/e-mail.
    // Recalcula o multi-perfil dinamicamente a cada login/sessão em vez de
    // confiar só no array `perfis` congelado na ativação da conta — assim um
    // vínculo criado DEPOIS (ex: Professor que passou a ser também Aluno em
    // outra modalidade) aparece no seletor sem precisar reativar a conta.
    var buscaDinamicaConcluida = false;
    final chavesBusca = <String>{
      if (telefoneBusca != null && telefoneBusca.isNotEmpty) telefoneBusca,
      if (emailBusca != null && emailBusca.isNotEmpty) emailBusca,
    };
    if (schemaVersion < 2 && chavesBusca.isNotEmpty && academiaId != null) {
      try {
        final encontradosPorId = <String, Map<String, dynamic>>{};
        for (final chave in chavesBusca) {
          final encontrados = await buscarPerfisMesmaAcademia(
            academiaId,
            chave,
          );
          for (final encontrado in encontrados) {
            final id = '${encontrado['_colecao']}:${encontrado['usuarioId']}';
            encontradosPorId[id] = encontrado;
          }
        }
        buscaDinamicaConcluida = true;
        if (encontradosPorId.length > 1) {
          perfis = encontradosPorId.values
              .map(
                (e) => {
                  'usuarioId': e['usuarioId'],
                  'nome': e['nome'] ?? '',
                  'colecao': e['_colecao'] ?? 'usuarios',
                  'academiaId': e['academiaId'],
                  'perfil_nome': e['perfil_nome'] ?? 'Aluno',
                },
              )
              .toList();
        }
      } catch (_) {}
    }
    if (schemaVersion < 2 && perfis.isEmpty && !buscaDinamicaConcluida) {
      final rawPerfis = data['perfis'];
      if (rawPerfis is List) {
        perfis = rawPerfis
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList();
      }
    }

    data['perfil'] = perfil;
    data['perfis'] = perfis;
    return {...data, 'permissoes': permissoes};
  }

  /// Busca vínculos (Professor/Secretaria/Admin em `funcionarios` e Aluno em
  /// `usuarios`) por e-mail ou telefone, mas restrito a UMA academia — ao
  /// contrário de [buscarUsuariosPorEmailOuTelefone], que varre todas as
  /// academias e só funciona em sessão anônima (Primeiro Acesso). Esta versão
  /// é segura para ser chamada por qualquer usuário autenticado normal, pois
  /// as Firestore Rules já permitem leitura de `funcionarios`/`usuarios`
  /// dentro da própria academia (`pertenceAcademia`).
  Future<List<Map<String, dynamic>>> buscarPerfisMesmaAcademia(
    String academiaId,
    String telefoneOuEmail,
  ) async {
    final isEmail = telefoneOuEmail.contains('@');
    final digits = telefoneOuEmail.replaceAll(RegExp(r'\D'), '');
    final results = <Map<String, dynamic>>[];
    if (!isEmail && digits.isEmpty) return results;

    // As consultas são independentes, então rodam em paralelo (antes eram
    // 2 a 4 idas e voltas em sequência). A ordem do resultado é preservada.
    Future<List<Map<String, dynamic>>> buscarEm(
      String colecao, {
      required bool isAluno,
    }) async {
      final col = _col(academiaId, colecao);
      final docs = <String, QueryDocumentSnapshot>{};
      final saida = <Map<String, dynamic>>[];

      Future<QuerySnapshot?> consultar(String campo, String valor) async {
        if (valor.isEmpty) return null;
        return col.where(campo, isEqualTo: valor).get();
      }

      final consultas = <Future<QuerySnapshot?>>[];
      if (isEmail) {
        consultas.add(consultar('email', telefoneOuEmail.toLowerCase().trim()));
        if (telefoneOuEmail.trim() != telefoneOuEmail.toLowerCase().trim()) {
          consultas.add(consultar('email', telefoneOuEmail.trim()));
        }
      } else {
        consultas.add(consultar('telefone_digits', digits));
        // Compatibilidade com cadastros antigos editados antes da criação de
        // telefone_digits. A edição atual passa a manter ambos sincronizados.
        consultas.add(consultar('telefone', telefoneOuEmail.trim()));
      }
      for (final snap in await Future.wait(consultas)) {
        if (snap == null) continue;
        for (final doc in snap.docs) {
          docs[doc.id] = doc;
        }
      }

      for (final d in docs.values) {
        final item = _convertDoc(d);
        if (isAluno && (item['perfil'] as int?) != 3) continue;
        saida.add({
          ...item,
          'academiaId': academiaId,
          'usuarioId': item['id'],
          'perfil_nome': isAluno
              ? 'Aluno'
              : (item['perfil'] as String? ?? 'Professor'),
          '_colecao': colecao,
        });
      }
      return saida;
    }

    final porColecao = await Future.wait([
      buscarEm('funcionarios', isAluno: false),
      buscarEm('usuarios', isAluno: true),
    ]);
    for (final lista in porColecao) {
      results.addAll(lista);
    }
    return results;
  }

  /// Busca todos os usuários que correspondem ao e-mail ou telefone em todas as academias.
  /// Procura tanto em `funcionarios` (professor/secretaria/admin) quanto em `usuarios` (alunos).
  /// Cada resultado inclui `_colecao` ('funcionarios' ou 'usuarios') e `perfil_nome`.
  Future<List<Map<String, dynamic>>> buscarUsuariosPorEmailOuTelefone(
    String valor,
  ) async {
    final valorLower = valor.toLowerCase().trim();
    final isEmail = valor.contains('@');
    final digits = valor.replaceAll(RegExp(r'\D'), '');

    final academiasSnap = await _db.collection('academias').get();
    final results = <Map<String, dynamic>>[];

    for (final acadDoc in academiasSnap.docs) {
      final academiaId = acadDoc.id;

      // 1. Funcionários (professor, secretaria, admin)
      {
        final col = _col(academiaId, 'funcionarios');
        QuerySnapshot snap;
        if (isEmail) {
          snap = await col.where('email', isEqualTo: valorLower).get();
        } else {
          snap = await col.where('telefone_digits', isEqualTo: digits).get();
          if (snap.docs.isEmpty) {
            snap = await col.where('telefone', isEqualTo: valor.trim()).get();
          }
        }
        for (final d in snap.docs) {
          final data = _convertDoc(d);
          final perfilNome = data['perfil'] as String? ?? 'Professor';
          results.add({
            ...data,
            'academiaId': academiaId,
            'usuarioId': data['id'],
            'perfil_nome': perfilNome,
            '_colecao': 'funcionarios',
          });
        }
      }

      // 2. Alunos (usuarios com perfil=3)
      // Não usa query composta (evita necessidade de índice composto no Firestore).
      // Filtra perfil=3 no cliente.
      {
        final col = _col(academiaId, 'usuarios');
        QuerySnapshot snap;
        if (isEmail) {
          snap = await col.where('email', isEqualTo: valorLower).get();
        } else {
          snap = await col.where('telefone_digits', isEqualTo: digits).get();
          if (snap.docs.isEmpty) {
            snap = await col.where('telefone', isEqualTo: valor.trim()).get();
          }
        }
        for (final d in snap.docs) {
          final data = _convertDoc(d);
          // Filtra apenas alunos (perfil=3); outros perfis em usuarios são ignorados
          if ((data['perfil'] as int?) != 3) continue;
          results.add({
            ...data,
            'academiaId': academiaId,
            'usuarioId': data['id'],
            'perfil_nome': 'Aluno',
            '_colecao': 'usuarios',
          });
        }
      }
    }
    return results;
  }

  /// Verifica se já existe um aluno com o mesmo e-mail na academia.
  /// Telefone NÃO é considerado duplicidade: é comum um mesmo responsável
  /// (contato/telefone) ter mais de um filho matriculado.
  Future<Map<String, dynamic>?> verificarDuplicadoAluno(
    String academiaId, {
    String? email,
  }) async {
    if (email != null && email.isNotEmpty) {
      final snap = await _col(academiaId, 'usuarios')
          .where('email', isEqualTo: email.toLowerCase())
          .where('perfil', isEqualTo: 3)
          .limit(1)
          .get();
      if (snap.docs.isNotEmpty) return _convertDoc(snap.docs.first);
    }
    return null;
  }

  // ─── ACADEMIA ──────────────────────────────────────────────────────────────

  Future<Map<String, dynamic>?> getAcademia(String academiaId) async {
    final doc = await _db.collection('academias').doc(academiaId).get();
    if (!doc.exists) return null;
    return _convertDoc(doc);
  }

  Future<void> updateAcademia(String academiaId, Map<String, dynamic> data) =>
      _db.collection('academias').doc(academiaId).update(data);

  // ─── USUÁRIOS ──────────────────────────────────────────────────────────────

  Future<Map<String, dynamic>?> getUsuario(String academiaId, String id) async {
    final doc = await _doc(academiaId, 'usuarios', id).get();
    if (!doc.exists) return null;
    return _convertDoc(doc);
  }

  Future<void> updateUsuario(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(academiaId, 'usuarios', id).update(data);

  // ─── ALUNOS ────────────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getAlunos(
    String academiaId, {
    bool ativosOnly = false,
  }) async {
    Query q = _col(academiaId, 'usuarios').where('perfil', isEqualTo: 3);
    if (ativosOnly) q = q.where('ativo', isEqualTo: true);
    final snap = await q.get();
    final result = snap.docs.map(_convertDoc).toList();
    result.sort(
      (a, b) => (a['nome'] as String? ?? '').toLowerCase().compareTo(
        (b['nome'] as String? ?? '').toLowerCase(),
      ),
    );
    return result;
  }

  Future<Map<String, dynamic>?> getAluno(String academiaId, String id) =>
      getUsuario(academiaId, id);

  Future<String> addAluno(String academiaId, Map<String, dynamic> data) async {
    final ref = _col(academiaId, 'usuarios').doc();
    final alunoId = ref.id;
    final planoId = data['plano_id'] as String?;
    final diaVenc = data['dia_vencimento'] as int?;
    // A leitura do plano não depende da gravação do aluno: dispara junto.
    final planoFuture = (planoId != null && diaVenc != null)
        ? _doc(academiaId, 'planos', planoId).get()
        : null;
    // Evita erro não tratado caso a gravação falhe antes de aguardarmos o plano.
    planoFuture?.then((_) {}, onError: (_) {});

    await ref.set({
      ...data,
      'id': alunoId,
      'perfil': 3,
      'perfil_nome': 'Aluno',
      'ativo': true,
      'xp_total': 0,
      'xp_mensal': 0,
      'nivel': 0,
      'criado_em': FieldValue.serverTimestamp(),
    });

    // Auto-gera cobrança do mês corrente se plano e dia de vencimento foram informados
    if (planoFuture != null) {
      try {
        final planoDoc = await planoFuture;
        if (planoDoc.exists) {
          final plano = planoDoc.data() as Map<String, dynamic>;
          final valor = (plano['valor_mensal'] as num?)?.toDouble() ?? 0.0;
          final now = DateTime.now();
          final dia = diaVenc!.clamp(1, 28);
          final vencStr =
              '${now.year.toString().padLeft(4, '0')}-'
              '${now.month.toString().padLeft(2, '0')}-'
              '${dia.toString().padLeft(2, '0')}';
          final pagRef = _col(academiaId, 'pagamentos').doc();
          await pagRef.set({
            'id': pagRef.id,
            'aluno_id': alunoId,
            'aluno_nome': data['nome'] ?? '',
            'plano_id': planoId,
            'plano_nome': plano['nome'] ?? '',
            'valor': valor,
            'data_vencimento': vencStr,
            'status': 0, // Pendente
            'mes_referencia':
                '${now.year.toString().padLeft(4, '0')}-${now.month.toString().padLeft(2, '0')}',
            'criado_em': FieldValue.serverTimestamp(),
          });
        }
      } catch (_) {}
    }

    return alunoId;
  }

  Future<void> updateAluno(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) async {
    final normalizado = <String, dynamic>{...data};
    if (data.containsKey('email')) {
      final email = data['email']?.toString().trim() ?? '';
      normalizado['email'] = email.isEmpty ? null : email.toLowerCase();
    }
    if (data.containsKey('telefone')) {
      final telefone = data['telefone']?.toString().trim() ?? '';
      normalizado['telefone'] = telefone;
      normalizado['telefone_digits'] = telefone.replaceAll(RegExp(r'\D'), '');
    }
    await _doc(
      academiaId,
      'usuarios',
      id,
    ).update({...normalizado, 'atualizado_em': FieldValue.serverTimestamp()});
  }

  /// Grava o embedding de referência inicial do aluno (gerado a partir da
  /// foto de perfil). Sobrescreve o anterior — é o ponto de partida do
  /// reconhecimento, antes de qualquer chamada por foto confirmada existir.
  Future<void> salvarEmbeddingRostoInicial(
    String academiaId,
    String alunoId,
    List<double> embedding,
  ) => _doc(academiaId, 'usuarios', alunoId).update({
    'rosto_embedding': embedding,
  });

  /// Adiciona mais uma referência de rosto confirmada pelo professor numa
  /// chamada por foto real (fotos da academia tendem a acertar mais do que
  /// a foto de perfil sozinha). Mantém só as mais recentes (`maxExtras`)
  /// pra não deixar o documento crescendo sem limite.
  Future<void> adicionarEmbeddingRostoConfirmado(
    String academiaId,
    String alunoId,
    List<double> embedding, {
    int maxExtras = 5,
  }) async {
    final ref = _doc(academiaId, 'usuarios', alunoId);
    final snap = await ref.get();
    final data = snap.data() as Map<String, dynamic>?;
    final extras = _lerEmbeddingsExtras(
      data?['rosto_embeddings_extra'] as List?,
    );
    extras.add(embedding);
    while (extras.length > maxExtras) {
      extras.removeAt(0);
    }
    // Cada embedding fica dentro de um mapa (`{'v': [...]}`) porque o
    // Firestore não aceita array-dentro-de-array — gravar a lista de listas
    // direto derruba o app na hora (NSException nativa no iOS, antes de
    // chegar no try/catch do Dart).
    await ref.update({
      'rosto_embeddings_extra': extras.map((e) => {'v': e}).toList(),
    });
  }

  /// Todas as referências de rosto conhecidas de um aluno (embedding
  /// inicial + confirmações acumuladas), prontas pra comparar na "chamada
  /// por foto". Lista vazia quando o aluno nunca teve rosto reconhecido.
  List<List<double>> referenciasRostoDoAluno(Map<String, dynamic> aluno) {
    final referencias = <List<double>>[];
    final inicial = aluno['rosto_embedding'] as List?;
    if (inicial != null) {
      referencias.add(inicial.map((v) => (v as num).toDouble()).toList());
    }
    referencias.addAll(
      _lerEmbeddingsExtras(aluno['rosto_embeddings_extra'] as List?),
    );
    return referencias;
  }

  /// Aceita tanto o formato atual (lista de mapas `{'v': [...]}`) quanto o
  /// formato antigo (lista de listas aninhadas) — esse antigo nunca deveria
  /// ter sido gravado de verdade (o Firestore rejeita), mas a leitura fica
  /// tolerante por segurança.
  List<List<double>> _lerEmbeddingsExtras(List? raw) {
    if (raw == null) return [];
    return raw.map((e) {
      final lista = e is Map ? (e['v'] as List? ?? const []) : (e as List);
      return lista.map((v) => (v as num).toDouble()).toList();
    }).toList();
  }

  Future<void> salvarConsentimentoReconhecimentoFacial(
    String academiaId,
    String alunoId,
    bool consentiu,
  ) => _doc(academiaId, 'usuarios', alunoId).update({
    'consentimento_reconhecimento_facial': consentiu,
  });

  /// Registra, na "chamada por foto", que um ADMIN/professor confirmou ter
  /// autorização (verbal ou por contrato) pra usar o rosto de um aluno que
  /// nunca ativou o consentimento pelo próprio app — ex.: aluno que não usa
  /// o app ou nunca mexeu nesse toggle. Fica registrado quem confirmou e
  /// quando, pra servir de rastro em caso de dúvida depois (LGPD, art. 11).
  Future<void> confirmarConsentimentoReconhecimentoFacialPeloAdmin(
    String academiaId,
    String alunoId, {
    required String confirmadoPorId,
    required String confirmadoPorNome,
  }) => _doc(academiaId, 'usuarios', alunoId).update({
    'consentimento_reconhecimento_facial': true,
    'consentimento_reconhecimento_facial_origem': 'confirmado_pelo_admin',
    'consentimento_reconhecimento_facial_confirmado_por_id': confirmadoPorId,
    'consentimento_reconhecimento_facial_confirmado_por_nome': confirmadoPorNome,
    'consentimento_reconhecimento_facial_confirmado_em':
        FieldValue.serverTimestamp(),
  });

  Future<List<Map<String, dynamic>>> getAniversariantes(
    String academiaId,
  ) async {
    final mes = DateTime.now().month;
    // Firestore não suporta filtro por mês diretamente; filtra no cliente
    final snap = await _col(
      academiaId,
      'usuarios',
    ).where('perfil', isEqualTo: 3).where('ativo', isEqualTo: true).get();
    return snap.docs.map(_convertDoc).where((u) {
      final dn = u['data_nascimento'];
      if (dn == null) return false;
      try {
        return DateTime.parse(dn).month == mes;
      } catch (_) {
        return false;
      }
    }).toList();
  }

  // ─── FUNCIONÁRIOS ──────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getFuncionarios(String academiaId) async {
    final snap = await _col(
      academiaId,
      'funcionarios',
    ).orderBy('criado_em').get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<Map<String, dynamic>?> getFuncionario(
    String academiaId,
    String id,
  ) async {
    final doc = await _doc(academiaId, 'funcionarios', id).get();
    if (!doc.exists) return null;
    return _convertDoc(doc);
  }

  Future<String> addFuncionario(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'funcionarios').doc();
    final perfil = data['perfil'] as String? ?? 'Professor';
    await ref.set({
      ...data,
      'id': ref.id,
      'perfil_nome': perfil, // normaliza igual ao campo de alunos
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updateFuncionario(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) async {
    final ref = _doc(academiaId, 'funcionarios', id);
    await ref.update({...data, 'atualizado_em': FieldValue.serverTimestamp()});
    // A conta v2 é recalculada pela refreshAccessAccount no próximo login ou
    // abertura do app. O cliente nunca altera papéis de autorização no lookup.
  }

  Future<void> deleteFuncionario(String academiaId, String id) =>
      _doc(academiaId, 'funcionarios', id).delete();

  // ─── SEED PADRÃO ──────────────────────────────────────────────────────────

  /// Popula uma nova academia com modalidades e faixas padrão.
  /// Idempotente: se já existirem modalidades, não faz nada.
  Future<void> popularModalidadesDefault(String academiaId) async {
    final existentes = await _col(academiaId, 'modalidades').limit(1).get();
    if (existentes.docs.isNotEmpty) return;

    // Uma única gravação em lote (antes eram ~60 `set` sequenciais, cada um
    // com uma ida e volta à rede — deixava o cadastro da academia lento).
    // Cabe no limite de 500 operações por batch.
    final batch = _db.batch();
    for (final mod in kModalidadesDefault) {
      final modRef = _col(academiaId, 'modalidades').doc();
      final modId = modRef.id;
      batch.set(modRef, {
        'id': modId,
        'nome': mod['nome'],
        'cor': mod['cor'],
        'ativo': true,
        'criado_em': FieldValue.serverTimestamp(),
      });

      final faixas = mod['faixas'] as List<Map<String, dynamic>>;
      for (final f in faixas) {
        final fRef = _col(academiaId, 'faixas').doc();
        batch.set(fRef, {
          'id': fRef.id,
          'modalidadeId': modId,
          'nome': f['nome'],
          'cor': f['cor'],
          'ordem': f['ordem'],
          'tem_graus': f['tem_graus'],
          'max_graus': f['max_graus'],
          'criado_em': FieldValue.serverTimestamp(),
        });
      }
    }
    await batch.commit();
  }

  // ─── MODALIDADES ───────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getModalidades(String academiaId) async {
    final snap = await _col(academiaId, 'modalidades').orderBy('nome').get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<String> addModalidade(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'modalidades').doc();
    await ref.set({
      'ativo': true,
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> toggleModalidadeAtivo(String academiaId, String id) async {
    final doc = await _doc(academiaId, 'modalidades', id).get();
    final atual = (doc.data() as Map?)?['ativo'] as bool? ?? true;
    await _doc(academiaId, 'modalidades', id).update({'ativo': !atual});
  }

  Future<void> updateModalidade(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(
    academiaId,
    'modalidades',
    id,
  ).update({...data, 'atualizado_em': FieldValue.serverTimestamp()});

  Future<void> deleteModalidade(String academiaId, String id) =>
      _doc(academiaId, 'modalidades', id).delete();

  // ─── FAIXAS ────────────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getFaixas(
    String academiaId, {
    String? modalidadeId,
  }) async {
    Query q;
    if (modalidadeId != null) {
      q = _col(
        academiaId,
        'faixas',
      ).where('modalidadeId', isEqualTo: modalidadeId);
    } else {
      q = _col(academiaId, 'faixas');
    }
    final snap = await q.get();
    final result = snap.docs.map(_convertDoc).toList();
    result.sort((a, b) {
      final modCmp = (a['modalidadeId'] as String? ?? '').compareTo(
        b['modalidadeId'] as String? ?? '',
      );
      if (modCmp != 0) return modCmp;
      return (a['ordem'] as int? ?? 0).compareTo(b['ordem'] as int? ?? 0);
    });
    return result;
  }

  Future<String> addFaixa(String academiaId, Map<String, dynamic> data) async {
    final ref = _col(academiaId, 'faixas').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updateFaixa(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(
    academiaId,
    'faixas',
    id,
  ).update({...data, 'atualizado_em': FieldValue.serverTimestamp()});

  Future<void> deleteFaixa(String academiaId, String id) =>
      _doc(academiaId, 'faixas', id).delete();

  // ─── TURMAS ────────────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getTurmas(
    String academiaId, {
    String? professorId,
    bool ativasOnly = false,
  }) async {
    // Quando filtra por professorId, não usa orderBy para evitar índice composto.
    // Ordenação é feita client-side.
    Query q = _col(academiaId, 'turmas');
    if (professorId != null) {
      q = q.where('professorId', isEqualTo: professorId);
    } else {
      q = q.orderBy('nome');
    }
    if (ativasOnly) q = q.where('ativo', isEqualTo: true);
    final snap = await q.get();
    final list = snap.docs.map(_convertDoc).toList();
    if (professorId != null) {
      list.sort(
        (a, b) =>
            (a['nome'] as String? ?? '').compareTo(b['nome'] as String? ?? ''),
      );
    }
    return list;
  }

  Future<Map<String, dynamic>?> getTurma(String academiaId, String id) async {
    final doc = await _doc(academiaId, 'turmas', id).get();
    if (!doc.exists) return null;
    return _convertDoc(doc);
  }

  /// Próxima aula de [alunoId] pra check-in manual sem QR
  /// (`checkin_manual_ativo`) — a ocorrência cronologicamente mais próxima
  /// (hoje ou nos próximos 7 dias) entre todas as turmas matriculadas, com a
  /// janela de liberação configurada pela academia
  /// (`checkin_manual_antes_minutos`/`checkin_manual_depois_minutos`,
  /// default 60min antes / 0min depois do início). Qualquer um dos dois pode
  /// vir `-1`, que significa "sem limite" daquele lado (sempre liberado
  /// antes da aula, ou liberado indefinidamente depois dela).
  ///
  /// Retorna `null` se o aluno não tem nenhuma turma com horário cadastrado.
  /// Caso contrário, `{turmaId, horarioId, nomeTurma, inicio,
  /// disponivelEm, indisponivelApos}` — a UI decide se já está "dentro da
  /// janela" comparando `DateTime.now()` com `disponivelEm`/`indisponivelApos`.
  Future<Map<String, dynamic>?> proximaAulaCheckinManual(
    String academiaId,
    String alunoId,
  ) async {
    final academia = await getAcademia(academiaId);
    final antesMin =
        (academia?['checkin_manual_antes_minutos'] as num?)?.toInt() ?? 60;
    final depoisMin =
        (academia?['checkin_manual_depois_minutos'] as num?)?.toInt() ?? 0;
    // Sentinela -1 = "sem limite" daquele lado da janela.
    final semLimiteAntes = antesMin < 0;
    final semLimiteDepois = depoisMin < 0;

    final matriculas = await getMatriculas(
      academiaId,
      alunoId: alunoId,
      ativasOnly: true,
    );
    final turmaIds = matriculas
        .map((m) => m['turma_id'] as String?)
        .whereType<String>()
        .where((id) => id.isNotEmpty)
        .toSet();
    if (turmaIds.isEmpty) return null;

    int parseTime(String t) {
      final partes = t.split(':');
      if (partes.length < 2) return 0;
      return (int.tryParse(partes[0]) ?? 0) * 60 + (int.tryParse(partes[1]) ?? 0);
    }

    final agora = DateTime.now();
    final hoje = DateTime(agora.year, agora.month, agora.day);

    Map<String, dynamic>? melhor;
    DateTime? melhorInicio;

    for (final turmaId in turmaIds) {
      final horarios = await getHorarios(academiaId, turmaId: turmaId);
      for (final h in horarios) {
        final diaSemana = h['dia_semana'] as int?;
        if (diaSemana == null) continue;
        final minutosInicio = parseTime(h['hora_inicio']?.toString() ?? '');

        // Procura a próxima ocorrência desse dia da semana, de hoje até 7
        // dias à frente — a primeira cuja janela ainda não fechou.
        for (var offset = 0; offset <= 7; offset++) {
          final dia = hoje.add(Duration(days: offset));
          if (dia.weekday % 7 != diaSemana) continue;
          final inicio = dia.add(Duration(minutes: minutosInicio));
          final indisponivelApos = semLimiteDepois
              ? DateTime(9999)
              : inicio.add(Duration(minutes: depoisMin));
          if (indisponivelApos.isBefore(agora)) continue;

          if (melhorInicio == null || inicio.isBefore(melhorInicio)) {
            melhorInicio = inicio;
            final turma = await getTurma(academiaId, turmaId);
            melhor = {
              'turmaId': turmaId,
              'horarioId': (h['id'] ?? '').toString(),
              'nomeTurma': turma?['nome']?.toString() ?? '',
              'inicio': inicio,
              'disponivelEm': semLimiteAntes
                  ? DateTime(0)
                  : inicio.subtract(Duration(minutes: antesMin)),
              'indisponivelApos': indisponivelApos,
            };
          }
          break; // já achou a próxima ocorrência desse horário específico
        }
      }
    }
    return melhor;
  }

  Future<String> addTurma(String academiaId, Map<String, dynamic> data) async {
    final ref = _col(academiaId, 'turmas').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'ativo': true,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updateTurma(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(
    academiaId,
    'turmas',
    id,
  ).update({...data, 'atualizado_em': FieldValue.serverTimestamp()});

  // Exclusão de turma é sempre lógica (soft delete) via Cloud Function
  // `arquivarTurma` — ver GraduacaoService/TurmaService equivalente em
  // `turma_service.dart`. Hard delete client-side foi removido de propósito
  // (as regras do Firestore também bloqueiam `delete` nesta coleção).

  // ─── HORÁRIOS ──────────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getHorarios(
    String academiaId, {
    String? turmaId,
  }) async {
    Query q = _col(academiaId, 'horarios');
    if (turmaId != null) q = q.where('turma_id', isEqualTo: turmaId);
    final snap = await q.get();
    return snap.docs.map(_convertDoc).toList();
  }

  /// Horários de um aluno: busca matrículas ativas e depois horários de cada turma.
  Future<List<Map<String, dynamic>>> getMeusHorarios(
    String academiaId,
    String alunoId,
  ) async {
    final matrSnap = await _col(academiaId, 'matriculas')
        .where('aluno_id', isEqualTo: alunoId)
        .where('ativo', isEqualTo: true)
        .get();
    final turmaIds = matrSnap.docs
        .map((d) => (d.data() as Map)['turma_id'] as String?)
        .whereType<String>()
        .toSet()
        .toList();
    if (turmaIds.isEmpty) return [];

    final horarios = <Map<String, dynamic>>[];
    // Firestore whereIn suporta até 30 valores
    for (var i = 0; i < turmaIds.length; i += 30) {
      final chunk = turmaIds.sublist(i, (i + 30).clamp(0, turmaIds.length));
      final snap = await _col(
        academiaId,
        'horarios',
      ).where('turma_id', whereIn: chunk).get();
      horarios.addAll(snap.docs.map(_convertDoc));
    }
    return horarios;
  }

  Future<String> addHorario(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'horarios').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updateHorario(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(
    academiaId,
    'horarios',
    id,
  ).update({...data, 'atualizado_em': FieldValue.serverTimestamp()});

  Future<void> deleteHorario(String academiaId, String id) =>
      _doc(academiaId, 'horarios', id).delete();

  // ─── MATRÍCULAS ────────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getMatriculas(
    String academiaId, {
    String? alunoId,
    String? turmaId,
    bool ativasOnly = false,
  }) async {
    Query q = _col(academiaId, 'matriculas');
    if (alunoId != null) q = q.where('aluno_id', isEqualTo: alunoId);
    if (turmaId != null) q = q.where('turma_id', isEqualTo: turmaId);
    if (ativasOnly) q = q.where('ativo', isEqualTo: true);
    final snap = await q.get();
    return snap.docs.map(_convertDoc).toList();
  }

  /// Todas as matrículas ATIVAS de `planos_modalidade` da academia inteira
  /// (sem filtrar por aluno) — usado pra descobrir quais alunos têm algum
  /// plano vinculado no modo de cobrança por modalidade.
  Future<List<Map<String, dynamic>>> getPlanosModalidadeAtivos(
    String academiaId,
  ) async {
    final snap = await _col(
      academiaId,
      'planos_modalidade',
    ).where('ativo', isEqualTo: true).get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<String> addMatricula(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'matriculas').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'ativo': true,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> deleteMatricula(String academiaId, String id) =>
      _doc(academiaId, 'matriculas', id).delete();

  /// Desvincula o aluno de UMA turma (encerra só aquela matrícula). Se essa
  /// era a ÚLTIMA turma dele naquela modalidade, também cancela as
  /// cobranças pendentes e desativa o vínculo de plano daquela
  /// modalidade — ele não deve continuar sendo cobrado por uma modalidade
  /// que não frequenta mais. Se ainda tiver outra turma da MESMA
  /// modalidade (ex.: duas turmas de Jiu-Jitsu em horários diferentes), a
  /// cobrança continua normal, intocada.
  Future<void> desvincularTurmaDoAluno(
    String academiaId, {
    required String matriculaId,
    required String alunoId,
    required String modalidadeId,
  }) async {
    await deleteMatricula(academiaId, matriculaId);
    if (modalidadeId.isEmpty) return;

    final outrasMatriculas = await _col(academiaId, 'matriculas')
        .where('aluno_id', isEqualTo: alunoId)
        .where('ativo', isEqualTo: true)
        .get();
    for (final doc in outrasMatriculas.docs) {
      final docData = doc.data() as Map<String, dynamic>;
      final turmaId = docData['turma_id']?.toString();
      if (turmaId == null || turmaId.isEmpty) continue;
      final turmaDoc = await _doc(academiaId, 'turmas', turmaId).get();
      final turmaData = turmaDoc.data() as Map<String, dynamic>?;
      if (turmaData?['modalidadeId']?.toString() == modalidadeId) {
        // Ainda matriculado em outra turma da mesma modalidade — a
        // cobrança continua válida, não mexe em nada.
        return;
      }
    }

    await _cancelarCobrancasPendentesDoPlano(
      academiaId,
      alunoId: alunoId,
      modalidadeId: modalidadeId,
    );

    final vinculos = await _col(academiaId, 'planos_modalidade')
        .where('aluno_id', isEqualTo: alunoId)
        .where('modalidade_id', isEqualTo: modalidadeId)
        .where('ativo', isEqualTo: true)
        .get();
    if (vinculos.docs.isEmpty) return;
    final batch = _db.batch();
    for (final doc in vinculos.docs) {
      batch.update(doc.reference, {
        'ativo': false,
        'atualizado_em': FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
  }

  /// Se a turma tiver um plano padrão configurado (`planoPadraoId`), vincula
  /// automaticamente o aluno recém-matriculado a esse plano — evita o
  /// admin/professor ter que ir até o perfil do aluno vincular o plano à
  /// mão. Nunca sobrescreve um plano já existente pro aluno naquela
  /// modalidade (ou, no modelo legado, um `plano_id` já definido).
  Future<void> vincularPlanoPadraoDaTurma(
    String academiaId, {
    required String alunoId,
    required String turmaId,
  }) async {
    try {
      final turmaDoc = await _doc(academiaId, 'turmas', turmaId).get();
      final turma = turmaDoc.data() as Map<String, dynamic>?;
      final planoPadraoId = turma?['planoPadraoId']?.toString();
      if (planoPadraoId == null || planoPadraoId.isEmpty) return;
      final modalidadeId = turma?['modalidadeId']?.toString();

      final plano = await getPlano(academiaId, planoPadraoId);
      final diaVencimentoPadrao = (plano?['dia_vencimento_padrao'] as num?)
          ?.toInt();

      final academia = await getAcademia(academiaId);
      final porModalidade =
          academia?['cobranca_por_modalidade_ativa'] as bool? ?? false;

      if (porModalidade) {
        if (modalidadeId == null || modalidadeId.isEmpty) return;
        final existentes = await _col(academiaId, 'planos_modalidade')
            .where('aluno_id', isEqualTo: alunoId)
            .where('modalidade_id', isEqualTo: modalidadeId)
            .where('ativo', isEqualTo: true)
            .limit(1)
            .get();
        if (existentes.docs.isNotEmpty) return;
        // Plano com dia padrão: aluno nasce espelhando (null) — segue o
        // plano automaticamente daqui pra frente. Só cai no fallback do dia
        // corrente quando o plano não tem dia padrão configurado.
        final diaVencimento = diaVencimentoPadrao == null
            ? (DateTime.now().day > 28 ? 28 : DateTime.now().day)
            : null;
        await addPlanoModalidade(academiaId, {
          'aluno_id': alunoId,
          'modalidade_id': modalidadeId,
          'plano_id': planoPadraoId,
          'dia_vencimento': diaVencimento,
        });
      } else {
        final alunoDoc = await _doc(academiaId, 'usuarios', alunoId).get();
        final aluno = alunoDoc.data() as Map<String, dynamic>?;
        final planoAtual = aluno?['plano_id']?.toString();
        if (planoAtual != null && planoAtual.isNotEmpty) return;
        await _doc(academiaId, 'usuarios', alunoId).update({
          'plano_id': planoPadraoId,
          // Espelha o plano (null) quando ele tem dia padrão; sem padrão,
          // não mexe no dia_vencimento do aluno (comportamento anterior).
          if (diaVencimentoPadrao != null) 'dia_vencimento': null,
          'atualizado_em': FieldValue.serverTimestamp(),
        });
      }
    } catch (_) {
      // Matrícula já foi criada com sucesso — vincular o plano padrão é um
      // atalho de conveniência, não deve impedir/reportar erro na matrícula.
    }
  }

  /// Executa `acao` em lotes de até [chunkSize] operações de `WriteBatch`,
  /// commitando cada lote separadamente — o Firestore limita um batch a 500
  /// operações; 400 dá margem de segurança.
  Future<void> _commitEmChunks(
    List<String> ids,
    void Function(List<String> chunk, WriteBatch batch) acao, {
    int chunkSize = 400,
  }) async {
    for (var i = 0; i < ids.length; i += chunkSize) {
      final chunk = ids.sublist(i, (i + chunkSize).clamp(0, ids.length));
      final batch = _db.batch();
      acao(chunk, batch);
      await batch.commit();
    }
  }

  /// Aplica um plano a TODOS os alunos com matrícula ativa na turma —
  /// sempre sobrescreve `plano_id`, diferente de [vincularPlanoPadraoDaTurma]
  /// (que só preenche quem ainda não tem plano). Ação explícita, disparada
  /// só quando o admin confirma a propagação em massa ao trocar o plano
  /// padrão da turma.
  ///
  /// Nunca mexe em `dia_vencimento`: quem já espelha o plano (valor `null`)
  /// continua espelhando — automaticamente o novo plano, sem escrita
  /// nenhuma — e quem tem um override continua com o valor próprio. Ver
  /// também `resolverDiaVencimento` em `functions/finance-functions.js`.
  Future<void> aplicarPlanoATurma(
    String academiaId, {
    required String turmaId,
    required String planoId,
  }) async {
    final matriculas = await getMatriculas(
      academiaId,
      turmaId: turmaId,
      ativasOnly: true,
    );
    final alunoIds = matriculas
        .map((m) => m['aluno_id']?.toString())
        .whereType<String>()
        .where((id) => id.isNotEmpty)
        .toSet()
        .toList();
    if (alunoIds.isEmpty) return;

    final academia = await getAcademia(academiaId);
    final porModalidade =
        academia?['cobranca_por_modalidade_ativa'] as bool? ?? false;

    if (porModalidade) {
      final turmaDoc = await _doc(academiaId, 'turmas', turmaId).get();
      final modalidadeId = (turmaDoc.data() as Map<String, dynamic>?)?['modalidadeId']
          ?.toString();
      if (modalidadeId == null || modalidadeId.isEmpty) return;

      // Busca vínculos planos_modalidade EXISTENTES (ativos) desses alunos
      // nessa modalidade, em chunks de 30 (limite de whereIn), pra decidir
      // update (já tem vínculo) vs create (ainda não tem).
      final existentesPorAluno = <String, String>{};
      for (var i = 0; i < alunoIds.length; i += 30) {
        final chunk = alunoIds.sublist(i, (i + 30).clamp(0, alunoIds.length));
        final snap = await _col(academiaId, 'planos_modalidade')
            .where('aluno_id', whereIn: chunk)
            .where('modalidade_id', isEqualTo: modalidadeId)
            .where('ativo', isEqualTo: true)
            .get();
        for (final doc in snap.docs) {
          final alunoId = (doc.data() as Map<String, dynamic>)['aluno_id']
              ?.toString();
          if (alunoId != null) existentesPorAluno[alunoId] = doc.id;
        }
      }

      await _commitEmChunks(alunoIds, (chunk, batch) {
        for (final alunoId in chunk) {
          final payload = {
            'plano_id': planoId,
            'atualizado_em': FieldValue.serverTimestamp(),
          };
          final existenteId = existentesPorAluno[alunoId];
          if (existenteId != null) {
            batch.update(
              _doc(academiaId, 'planos_modalidade', existenteId),
              payload,
            );
          } else {
            final ref = _col(academiaId, 'planos_modalidade').doc();
            batch.set(ref, {
              ...payload,
              'id': ref.id,
              'aluno_id': alunoId,
              'modalidade_id': modalidadeId,
              'dia_vencimento': null,
              'ativo': true,
              'criado_em': FieldValue.serverTimestamp(),
            });
          }
        }
      });
    } else {
      await _commitEmChunks(alunoIds, (chunk, batch) {
        for (final alunoId in chunk) {
          batch.update(_doc(academiaId, 'usuarios', alunoId), {
            'plano_id': planoId,
            'atualizado_em': FieldValue.serverTimestamp(),
          });
        }
      });
    }
  }

  Future<void> updateMatricula(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(academiaId, 'matriculas', id).update(data);

  /// Persiste a ordem manual dos alunos de uma turma gravando o índice
  /// `ordem` em cada matrícula, na sequência informada.
  Future<void> salvarOrdemMatriculas(
    String academiaId,
    List<String> matriculaIdsOrdenados,
  ) async {
    final batch = _db.batch();
    for (var i = 0; i < matriculaIdsOrdenados.length; i++) {
      batch.update(_doc(academiaId, 'matriculas', matriculaIdsOrdenados[i]), {
        'ordem': i,
      });
    }
    await batch.commit();
  }

  // ─── PRESENÇAS ─────────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getPresencas(
    String academiaId, {
    String? alunoId,
    String? horarioId,
    String? turmaId,
    String? dataStr,
  }) async {
    if (turmaId != null) {
      // Query directly by turma_id (manual check-ins from admin screen)
      final byTurmaSnap = await _col(
        academiaId,
        'presencas',
      ).where('turma_id', isEqualTo: turmaId).get();
      final results = byTurmaSnap.docs.map(_convertDoc).toList();
      final seenIds = results.map((p) => p['id']?.toString() ?? '').toSet();

      // Also query via horario_id (QR code check-ins linked to a horario)
      final horariosSnap = await _col(
        academiaId,
        'horarios',
      ).where('turma_id', isEqualTo: turmaId).get();
      final ids = horariosSnap.docs.map((d) => d.id).toList();
      for (var i = 0; i < ids.length; i += 30) {
        final chunk = ids.sublist(i, (i + 30).clamp(0, ids.length));
        final snap = await _col(academiaId, 'presencas')
            .where('horario_id', whereIn: chunk)
            .orderBy('criado_em', descending: true)
            .get();
        for (final doc in snap.docs) {
          final p = _convertDoc(doc);
          final pid = p['id']?.toString() ?? '';
          if (pid.isNotEmpty && !seenIds.contains(pid)) {
            results.add(p);
            seenIds.add(pid);
          }
        }
      }
      return results;
    }
    Query q = _col(
      academiaId,
      'presencas',
    ).orderBy('criado_em', descending: true);
    if (alunoId != null) q = q.where('aluno_id', isEqualTo: alunoId);
    if (horarioId != null) q = q.where('horario_id', isEqualTo: horarioId);
    if (dataStr != null) q = q.where('data', isEqualTo: dataStr);
    final snap = await q.get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<String> addPresenca(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final alunoId = data['aluno_id']?.toString() ?? '';
    if (alunoId.isEmpty) {
      throw const CheckinBloqueadoException(
        'Não foi possível identificar o aluno.',
      );
    }
    final bloqueio = await motivoBloqueioCheckin(academiaId, alunoId);
    if (bloqueio != null) throw CheckinBloqueadoException(bloqueio);

    var presenca = data;
    // Alguns check-ins (ex.: professor escaneando o QR do aluno) só gravam
    // horario_id. Sem turma_id o cálculo de frequência não sabe pra qual
    // turma essa presença conta — resolve aqui, no único funil de escrita,
    // pra cobrir todos os pontos de check-in de uma vez.
    var turmaId = data['turma_id']?.toString() ?? '';
    final horarioId = data['horario_id']?.toString() ?? '';
    if (turmaId.isEmpty && horarioId.isNotEmpty) {
      final horarioDoc = await _doc(academiaId, 'horarios', horarioId).get();
      final horarioTurmaId =
          (horarioDoc.data() as Map<String, dynamic>?)?['turma_id']
              ?.toString();
      if (horarioTurmaId != null && horarioTurmaId.isNotEmpty) {
        turmaId = horarioTurmaId;
        presenca = {...data, 'turma_id': horarioTurmaId};
      }
    }

    // Config opt-in da academia (padrão 'off' = sem custo extra de leitura
    // pra quem não usa): só bloqueia check-in por limite semanal do plano
    // quando o modo é explicitamente 'bloqueio'. Modo 'aviso' é decisão da
    // UI (ver [avisoLimiteDiasSemana]), nunca impede o check-in aqui.
    final limite = await _verificarLimiteDiasSemana(academiaId, alunoId, turmaId);
    if (limite != null && limite.modo == 'bloqueio') {
      throw CheckinBloqueadoException(limite.mensagem);
    }

    final ref = _col(academiaId, 'presencas').doc();
    await ref.set({
      ...presenca,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    await _integrarPresencaComRanking(academiaId, alunoId, turmaId);
    return ref.id;
  }

  /// Credita XP do Ranking Geral (se a academia tiver ativado) e lança
  /// pontos automáticos em qualquer Ranking Personalizado com um modelo de
  /// pontuação vinculado à presença — best-effort: um erro aqui nunca deve
  /// impedir o check-in, que já foi gravado com sucesso antes desta chamada.
  Future<void> _integrarPresencaComRanking(
    String academiaId,
    String alunoId,
    String turmaId,
  ) async {
    try {
      final academiaDoc = await _db
          .collection('academias')
          .doc(academiaId)
          .get();
      final academia = academiaDoc.data() ?? {};
      final rankingGeralAtivo = academia['rankingGeralPresencaAtivo'] == true;
      final pontosGeral =
          (academia['rankingGeralPontosPorPresenca'] as num?)?.toInt() ?? 0;

      final rankings = await getRankingsCustom(academiaId);
      final rankingsComVinculo = rankings.where((r) {
        if (r['ativo'] == false) return false;
        final modelos = (r['modelosPontuacao'] as List?) ?? const [];
        final temVinculo = modelos.any(
          (m) => m is Map && m['vinculadoPresenca'] == true,
        );
        if (!temVinculo) return false;
        final turmasAlvo = (r['turmasAlvo'] as List?) ?? const [];
        return turmasAlvo.isEmpty || turmasAlvo.contains(turmaId);
      }).toList();

      if (!rankingGeralAtivo && rankingsComVinculo.isEmpty) return;

      String nomeAluno = '';
      if (rankingsComVinculo.isNotEmpty) {
        final aluno = await getUsuario(academiaId, alunoId);
        nomeAluno = aluno?['nome']?.toString() ?? '';
      }

      if (rankingGeralAtivo && pontosGeral > 0) {
        await adicionarXp(academiaId, alunoId, pontosGeral);
      }

      for (final ranking in rankingsComVinculo) {
        final modelos = (ranking['modelosPontuacao'] as List?) ?? const [];
        final modelo = modelos.cast<Map?>().firstWhere(
          (m) => m?['vinculadoPresenca'] == true,
          orElse: () => null,
        );
        if (modelo == null) continue;
        final pontos = (modelo['pontos'] as num?)?.toInt() ?? 0;
        if (pontos <= 0) continue;
        await lancarPontoRanking(
          academiaId,
          rankingId: ranking['id'].toString(),
          alunoId: alunoId,
          nomeAluno: nomeAluno,
          pontos: pontos,
          descricao: modelo['nome']?.toString(),
          tipo: 'presenca',
          registradoPor: 'sistema',
          nomeRegistradoPor: 'Sistema',
        );
      }
    } catch (_) {
      // Best-effort: presença já foi gravada, nunca falha o check-in por isso.
    }
  }

  /// Retorna null quando o aluno pode fazer check-in.
  /// Respeita a configuração da academia (bloqueio_checkin_ativo + bloqueio_checkin_carencia_dias).
  Future<String?> motivoBloqueioCheckin(
    String academiaId,
    String alunoId,
  ) async {
    // Aluno e academia são leituras independentes: buscam juntas.
    final (alunoDoc, academiaDoc) = await (
      _doc(academiaId, 'usuarios', alunoId).get(),
      _db.collection('academias').doc(academiaId).get(),
    ).wait;
    if (!alunoDoc.exists) return 'Aluno não encontrado.';
    final aluno = alunoDoc.data() as Map<String, dynamic>? ?? {};
    if (aluno['ativo'] == false) {
      return 'Cadastro inativo. Procure a secretaria da academia.';
    }

    final academia = academiaDoc.data() as Map<String, dynamic>? ?? {};
    if (academia['bloqueio_checkin_ativo'] != true) return null;

    final carenciaDias =
        (academia['bloqueio_checkin_carencia_dias'] as num?)?.toInt() ?? 0;
    final agora = DateTime.now();
    final limiteBloquio = DateTime(
      agora.year,
      agora.month,
      agora.day,
    ).subtract(Duration(days: carenciaDias));

    final snap = await _col(
      academiaId,
      'pagamentos',
    ).where('aluno_id', isEqualTo: alunoId).get();
    for (final doc in snap.docs) {
      final pagamento = doc.data() as Map<String, dynamic>? ?? {};
      final rawStatus = pagamento['status'];
      final status = rawStatus is num
          ? rawStatus.toInt()
          : int.tryParse(rawStatus?.toString() ?? '');
      if (status == 1) continue;
      final rawVencimento =
          pagamento['data_vencimento'] ?? pagamento['dataVencimento'];
      DateTime? vencimento;
      if (rawVencimento is Timestamp) {
        vencimento = rawVencimento.toDate();
      } else if (rawVencimento != null) {
        vencimento = DateTime.tryParse(rawVencimento.toString());
      }
      if (vencimento == null) continue;
      final dataVenc = DateTime(
        vencimento.year,
        vencimento.month,
        vencimento.day,
      );
      if (dataVenc.isBefore(limiteBloquio)) {
        final diasAtraso =
            limiteBloquio.difference(dataVenc).inDays + carenciaDias;
        return 'Check-in bloqueado: mensalidade vencida há $diasAtraso dias. Procure a secretaria.';
      }
    }
    return null;
  }

  /// Resultado da verificação de limite semanal do plano: `modo` vem da
  /// config da academia (`limite_dias_semana_modo`) — quem chama decide o
  /// que fazer com isso ('bloqueio' impede o check-in, 'aviso' só informa).
  Future<_LimiteDiasSemanaResultado?> _verificarLimiteDiasSemana(
    String academiaId,
    String alunoId,
    String turmaId,
  ) async {
    if (turmaId.isEmpty) return null;

    final academiaDoc = await _db.collection('academias').doc(academiaId).get();
    final academia = academiaDoc.data() as Map<String, dynamic>? ?? {};
    final modo = academia['limite_dias_semana_modo'] as String? ?? 'off';
    if (modo == 'off') return null; // custo zero pra quem não usa a feature.

    final turmaDoc = await _doc(academiaId, 'turmas', turmaId).get();
    final turmaData = turmaDoc.data() as Map<String, dynamic>? ?? {};
    final modalidadeId =
        (turmaData['modalidadeId'] ?? turmaData['modalidade_id'])?.toString();
    final cobrancaPorModalidade = academia['cobranca_por_modalidade_ativa'] == true;

    Map<String, dynamic>? plano;
    if (cobrancaPorModalidade && modalidadeId != null && modalidadeId.isNotEmpty) {
      final matriculaSnap = await _col(academiaId, 'planos_modalidade')
          .where('aluno_id', isEqualTo: alunoId)
          .where('modalidade_id', isEqualTo: modalidadeId)
          .where('ativo', isEqualTo: true)
          .limit(1)
          .get();
      if (matriculaSnap.docs.isEmpty) return null;
      final planoId =
          (matriculaSnap.docs.first.data() as Map<String, dynamic>)['plano_id']
              ?.toString();
      if (planoId == null || planoId.isEmpty) return null;
      plano = await getPlano(academiaId, planoId);
    } else {
      final alunoDoc = await _doc(academiaId, 'usuarios', alunoId).get();
      final planoId =
          (alunoDoc.data() as Map<String, dynamic>?)?['plano_id']?.toString();
      if (planoId == null || planoId.isEmpty) return null;
      plano = await getPlano(academiaId, planoId);
    }

    final limite = (plano?['limite_dias_semana'] as num?)?.toInt();
    if (limite == null || limite <= 0) return null;

    final agora = DateTime.now();
    final hoje = DateTime(agora.year, agora.month, agora.day);
    // weekday: 1=segunda..7=domingo -> volta pra segunda-feira da semana.
    final inicioSemana = hoje.subtract(Duration(days: hoje.weekday - 1));
    String fmt(DateTime d) =>
        '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

    final presencasSnap = await _col(academiaId, 'presencas')
        .where('aluno_id', isEqualTo: alunoId)
        .where('data', isGreaterThanOrEqualTo: fmt(inicioSemana))
        .where('data', isLessThanOrEqualTo: fmt(hoje))
        .get();

    Set<String> diasContados;
    if (modalidadeId == null || modalidadeId.isEmpty) {
      // Modelo legado (1 plano só): toda presença da semana conta.
      diasContados = {
        for (final doc in presencasSnap.docs)
          (doc.data() as Map<String, dynamic>)['data']?.toString() ?? '',
      }..removeWhere((d) => d.isEmpty);
    } else {
      // Multi-modalidade: só conta presença de turma da MESMA modalidade,
      // pra não misturar o limite de jiujitsu com o de judô, por exemplo.
      final turmaIds = {
        for (final doc in presencasSnap.docs)
          (doc.data() as Map<String, dynamic>)['turma_id']?.toString() ?? '',
      }..removeWhere((id) => id.isEmpty);
      final modalidadePorTurma = <String, String?>{};
      for (var i = 0; i < turmaIds.length; i += 30) {
        final chunk = turmaIds.toList().sublist(
          i,
          (i + 30).clamp(0, turmaIds.length),
        );
        if (chunk.isEmpty) continue;
        final turmasSnap = await _col(
          academiaId,
          'turmas',
        ).where(FieldPath.documentId, whereIn: chunk).get();
        for (final t in turmasSnap.docs) {
          final td = t.data() as Map<String, dynamic>;
          modalidadePorTurma[t.id] =
              (td['modalidadeId'] ?? td['modalidade_id'])?.toString();
        }
      }
      diasContados = {
        for (final doc in presencasSnap.docs)
          if (modalidadePorTurma[(doc.data() as Map<String, dynamic>)['turma_id']
                  ?.toString() ??
              ''] ==
              modalidadeId)
            (doc.data() as Map<String, dynamic>)['data']?.toString() ?? '',
      }..removeWhere((d) => d.isEmpty);
    }

    if (diasContados.length < limite) return null;
    return _LimiteDiasSemanaResultado(
      modo: modo,
      mensagem:
          'Limite semanal do plano atingido ($limite dia${limite == 1 ? '' : 's'}/semana). '
          'Procure a secretaria da academia.',
    );
  }

  /// Monta `turmaId -> limite semanal de dias` do plano aplicável a cada
  /// turma em que o aluno está matriculado — usado por [calcularFrequencia]
  /// (em `frequencia_treino.dart`) pra não gerar falta em dia que o plano do
  /// aluno não cobre. Mapa vazio (custo: só a leitura da academia) quando a
  /// academia não usa a feature ou nenhum plano tem limite configurado —
  /// zero impacto pra quem não usa.
  Future<Map<String, int>> getLimitesDiasSemanaPorTurma(
    String academiaId,
    List<Map<String, dynamic>> matriculasAtivas,
  ) async {
    final academiaDoc = await _db.collection('academias').doc(academiaId).get();
    final academia = academiaDoc.data() as Map<String, dynamic>? ?? {};
    final cobrancaPorModalidade = academia['cobranca_por_modalidade_ativa'] == true;

    final turmaIds = {
      for (final m in matriculasAtivas) (m['turma_id'] ?? '').toString(),
    }..removeWhere((id) => id.isEmpty);
    if (turmaIds.isEmpty) return {};

    final alunoId = matriculasAtivas.first['aluno_id']?.toString() ?? '';
    final limites = <String, int>{};

    if (!cobrancaPorModalidade) {
      // Modelo legado: 1 plano só, vale pra toda turma matriculada.
      if (alunoId.isEmpty) return {};
      final alunoDoc = await _doc(academiaId, 'usuarios', alunoId).get();
      final planoId =
          (alunoDoc.data() as Map<String, dynamic>?)?['plano_id']?.toString();
      if (planoId == null || planoId.isEmpty) return {};
      final plano = await getPlano(academiaId, planoId);
      final limite = (plano?['limite_dias_semana'] as num?)?.toInt();
      if (limite == null || limite <= 0) return {};
      for (final turmaId in turmaIds) {
        limites[turmaId] = limite;
      }
      return limites;
    }

    // Multi-modalidade: cada turma pode ter um plano/limite diferente,
    // dependendo da modalidade dela.
    final turmasSnap = await _col(
      academiaId,
      'turmas',
    ).where(FieldPath.documentId, whereIn: turmaIds.toList()).get();
    final modalidadePorTurma = <String, String?>{
      for (final t in turmasSnap.docs)
        t.id: ((t.data() as Map<String, dynamic>)['modalidadeId'] ??
                (t.data() as Map<String, dynamic>)['modalidade_id'])
            ?.toString(),
    };

    final planosModalidadeSnap = await _col(academiaId, 'planos_modalidade')
        .where('aluno_id', isEqualTo: alunoId)
        .where('ativo', isEqualTo: true)
        .get();
    final planoIdPorModalidade = <String, String>{
      for (final doc in planosModalidadeSnap.docs)
        (doc.data() as Map<String, dynamic>)['modalidade_id']?.toString() ??
            '': (doc.data() as Map<String, dynamic>)['plano_id']?.toString() ??
            '',
    }..removeWhere((k, v) => k.isEmpty || v.isEmpty);

    final planoIds = planoIdPorModalidade.values.toSet();
    final limitePorPlano = <String, int>{};
    for (final planoId in planoIds) {
      final plano = await getPlano(academiaId, planoId);
      final limite = (plano?['limite_dias_semana'] as num?)?.toInt();
      if (limite != null && limite > 0) limitePorPlano[planoId] = limite;
    }

    for (final turmaId in turmaIds) {
      final modalidadeId = modalidadePorTurma[turmaId];
      final planoId = planoIdPorModalidade[modalidadeId];
      final limite = limitePorPlano[planoId];
      if (limite != null) limites[turmaId] = limite;
    }
    return limites;
  }

  /// Versão não-bloqueante de [_verificarLimiteDiasSemana]: telas de
  /// check-in chamam isto ANTES de registrar a presença pra exibir um aviso
  /// (modo 'aviso') sem impedir o check-in — o bloqueio de verdade (modo
  /// 'bloqueio') já acontece dentro de [addPresenca].
  Future<String?> avisoLimiteDiasSemana(
    String academiaId,
    String alunoId,
    String turmaId,
  ) async {
    final resultado = await _verificarLimiteDiasSemana(
      academiaId,
      alunoId,
      turmaId,
    );
    if (resultado == null || resultado.modo != 'aviso') return null;
    return resultado.mensagem;
  }

  /// Retorna os aluno_ids que já têm presença registrada para turmaId+data.
  Future<Set<String>> getAlunosComPresenca(
    String academiaId,
    String turmaId,
    String dataStr,
  ) async {
    final snap = await _col(academiaId, 'presencas')
        .where('turma_id', isEqualTo: turmaId)
        .where('data', isEqualTo: dataStr)
        .get();
    return snap.docs
        .map((d) => (d.data() as Map)['aluno_id']?.toString() ?? '')
        .where((id) => id.isNotEmpty)
        .toSet();
  }

  Future<Map<String, String>> getPresencasPorAluno(
    String academiaId,
    String turmaId,
    String dataStr,
  ) async {
    final snap = await _col(academiaId, 'presencas')
        .where('turma_id', isEqualTo: turmaId)
        .where('data', isEqualTo: dataStr)
        .get();
    final result = <String, String>{};
    for (final doc in snap.docs) {
      final data = doc.data() as Map<String, dynamic>? ?? {};
      final alunoId = data['aluno_id']?.toString() ?? '';
      if (alunoId.isNotEmpty) result[alunoId] = doc.id;
    }
    return result;
  }

  Future<void> deletePresenca(String academiaId, String presencaId) async {
    await _col(academiaId, 'presencas').doc(presencaId).delete();
  }

  // ─── GRADUAÇÕES ────────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getGraduacoes(
    String academiaId, {
    String? alunoId,
    bool detalhadas = false,
  }) async {
    Query q = _col(
      academiaId,
      'graduacoes',
    ).orderBy('data_exame', descending: true);
    if (alunoId != null) q = q.where('aluno_id', isEqualTo: alunoId);
    final snap = await q.get();
    final graduacoes = snap.docs.map(_convertDoc).toList();
    if (graduacoes.isEmpty || !detalhadas) return graduacoes;
    final faixas = await getFaixas(academiaId);
    final modalidades = await getModalidades(academiaId);
    final faixaMap = {for (final f in faixas) f['id'].toString(): f};
    final modalidadeMap = {for (final m in modalidades) m['id'].toString(): m};
    // Elegibilidade de graus coloridos por aluno+modalidade (ver
    // core/grau_colorido.dart) — só busca turmas/matrículas se pelo menos
    // uma faixa tem `grau_cores` configurado, pra não pagar o custo dessas
    // 2 leituras extras em academias que nunca usam o recurso.
    final algumaFaixaTemGrauCores = faixas.any(
      (f) => f['grau_cores'] is List && (f['grau_cores'] as List).isNotEmpty,
    );
    var elegibilidade = const <String, Set<String>>{};
    if (algumaFaixaTemGrauCores) {
      final academia = await getAcademia(academiaId);
      final grausColoridosDisponivel =
          academia?['graus_coloridos_disponivel'] as bool? ?? false;
      final turmas = await getTurmas(academiaId);
      final turmasPorId = {for (final t in turmas) t['id'].toString(): t};
      final matriculas = await getMatriculas(academiaId);
      elegibilidade = montarElegibilidadeGrausColoridosPorAluno(
        matriculas: matriculas,
        turmasPorId: turmasPorId,
        grausColoridosDisponivelNaAcademia: grausColoridosDisponivel,
      );
    }
    return graduacoes.map((g) {
      final faixa = faixaMap[g['faixa_id']?.toString() ?? ''] ?? const {};
      final modalidadeId =
          (g['modalidade_id'] ??
                  faixa['modalidadeId'] ??
                  faixa['modalidade_id'])
              ?.toString() ??
          '';
      final modalidade = modalidadeMap[modalidadeId] ?? const {};
      final alunoId = (g['aluno_id'] ?? '').toString();
      final elegivel =
          elegibilidade[alunoId]?.contains(modalidadeId) ?? false;
      final temGrauCoresConfigurado =
          faixa['grau_cores'] is List && (faixa['grau_cores'] as List).isNotEmpty;
      final maxGrausConfigurado =
          (faixa['max_graus'] as num?)?.toInt() ??
          (g['faixaMaxGraus'] as num?)?.toInt() ??
          0;
      return <String, dynamic>{
        ...g,
        'dataExame': g['data_exame'] ?? g['dataExame'] ?? '',
        'faixaId': g['faixa_id'] ?? g['faixaId'] ?? '',
        'modalidadeId': modalidadeId,
        'nomeModalidade':
            modalidade['nome'] ?? faixa['modalidade_nome'] ?? 'Modalidade',
        'nomeFaixa': faixa['nome'] ?? g['nomeFaixa'] ?? '',
        'corFaixa': faixa['cor'] ?? g['corFaixa'] ?? '#FFFFFF',
        'corBarraFaixa': faixa['cor_barra'] ?? g['corBarraFaixa'] ?? '#000000',
        'faixaOrdem':
            (faixa['ordem'] as num?)?.toInt() ??
            (g['faixaOrdem'] as num?)?.toInt() ??
            0,
        'faixaTemGraus':
            faixa['tem_graus'] == true || g['faixaTemGraus'] == true,
        // Faixa configurada pro sistema colorido (ex.: 12 graus) mas aluno
        // não elegível (turma sem o recurso, ou academia com o switch
        // desligado) cai pro padrão "normal" de 4 graus — ver
        // core/grau_colorido.dart. Faixa que nunca teve `grau_cores` (ex.:
        // graus de faixa preta) não é afetada, o valor configurado é real.
        'faixaMaxGraus': maxGrausEfetivo(
          maxGrausConfigurado: maxGrausConfigurado,
          temGrauCoresConfigurado: temGrauCoresConfigurado,
          elegivelGrauColorido: elegivel,
        ),
        // Graus coloridos (opcional) — prefere a cor ATUAL da faixa (igual
        // já acontece com corFaixa/corBarraFaixa acima); cai pro valor
        // congelado no doc da graduação (gravado por `editarGraduacao`)
        // quando a faixa não tem mais `grau_cores`, e pra lista vazia
        // quando nenhum dos dois existe — aí a UI usa o visual de sempre.
        // SÓ é exposto se o aluno estiver numa turma dessa modalidade que
        // ligou o recurso (`usa_graus_coloridos`) E a academia tiver o
        // switch "pai" ativo — a faixa pode ter cores configuradas e mesmo
        // assim não aparecer pra um aluno de uma turma que não optou por
        // isso (ex.: turma Adulto vs. turma Kids na mesma modalidade
        // "Jiu-Jitsu"), ou quando a academia desligou o recurso todo.
        'grauCoresFaixa': elegivel
            ? (faixa['grau_cores'] is List
                  ? faixa['grau_cores']
                  : (g['grauCoresFaixa'] is List
                        ? g['grauCoresFaixa']
                        : const []))
            : const [],
      };
    }).toList();
  }

  Future<void> deleteGraduacao(String academiaId, String graduacaoId) =>
      _doc(academiaId, 'graduacoes', graduacaoId).delete();

  Future<String> addGraduacao(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'graduacoes').doc();
    final faixaId = data['faixa_id']?.toString() ?? '';
    final faixa = faixaId.isEmpty
        ? null
        : await _doc(academiaId, 'faixas', faixaId).get();
    final faixaData = faixa?.data() as Map<String, dynamic>?;
    final modalidadeId =
        (data['modalidade_id'] ??
                faixaData?['modalidadeId'] ??
                faixaData?['modalidade_id'])
            ?.toString();
    await ref.set({
      ...data,
      if (modalidadeId != null && modalidadeId.isNotEmpty)
        'modalidade_id': modalidadeId,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  /// Alunos aptos a graduar: não têm graduação nos últimos 90 dias (simplificado).
  Future<List<Map<String, dynamic>>> getAptosGraduacao(
    String academiaId,
  ) async {
    final alunos = await getAlunos(academiaId, ativosOnly: true);
    return alunos; // lógica simplificada — UI pode refinar
  }

  // ─── FINANCEIRO ────────────────────────────────────────────────────────────

  /// Usado só para decidir se mostra o aviso "vale a partir do próximo mês"
  /// ao editar o dia de vencimento padrão de um plano — não bloqueia nem
  /// desfaz nada, só informa. `plano_id` é gravado em `pagamentos` tanto no
  /// modo legado quanto no por-modalidade (ver `functions/finance-functions.js`).
  Future<bool> existeCobrancaDoMesAtualParaPlano(
    String academiaId,
    String planoId,
  ) async {
    final now = DateTime.now();
    final mesRef =
        '${now.year.toString().padLeft(4, '0')}-${now.month.toString().padLeft(2, '0')}';
    final snap = await _col(academiaId, 'pagamentos')
        .where('plano_id', isEqualTo: planoId)
        .where('mes_referencia', isEqualTo: mesRef)
        .limit(1)
        .get();
    return snap.docs.isNotEmpty;
  }

  Future<List<Map<String, dynamic>>> getPagamentos(
    String academiaId, {
    String? alunoId,
  }) async {
    Query q = _col(
      academiaId,
      'pagamentos',
    ).orderBy('data_vencimento', descending: true);
    if (alunoId != null) q = q.where('aluno_id', isEqualTo: alunoId);
    final snap = await q.get();
    return snap.docs.map(_convertDoc).toList();
  }

  /// Gera pagamento do mês corrente para o aluno se não existir ainda.
  ///
  /// NÃO USAR em telas novas: o ID gerado aqui é aleatório e não é
  /// reconhecido pelo gerador idempotente do servidor
  /// (`FinanceService.ensureChargesForPeriod`, ID determinístico
  /// `mensalidade__{alunoId}__{periodo}`) — usar os dois caminhos juntos
  /// já causou cobrança duplicada em produção. Mantido só por compatibilidade
  /// histórica; sem chamadores no app atualmente.
  Future<void> gerarPagamentoMesSeNecessario(
    String academiaId,
    String alunoId,
    String alunoNome,
    String planoId,
    int diaVenc,
  ) async {
    final now = DateTime.now();
    final mesRef =
        '${now.year.toString().padLeft(4, '0')}-${now.month.toString().padLeft(2, '0')}';
    final existing = await _col(academiaId, 'pagamentos')
        .where('aluno_id', isEqualTo: alunoId)
        .where('mes_referencia', isEqualTo: mesRef)
        .limit(1)
        .get();
    if (existing.docs.isNotEmpty) return;
    final planoDoc = await _doc(academiaId, 'planos', planoId).get();
    if (!planoDoc.exists) return;
    final plano = planoDoc.data() as Map<String, dynamic>;
    final valor = (plano['valor_mensal'] as num?)?.toDouble() ?? 0.0;
    final dia = diaVenc!.clamp(1, 28);
    final vencStr =
        '${now.year.toString().padLeft(4, '0')}-${now.month.toString().padLeft(2, '0')}-${dia.toString().padLeft(2, '0')}';
    final pagRef = _col(academiaId, 'pagamentos').doc();
    await pagRef.set({
      'id': pagRef.id,
      'aluno_id': alunoId,
      'aluno_nome': alunoNome,
      'plano_id': planoId,
      'plano_nome': plano['nome'] ?? '',
      'valor': valor,
      'data_vencimento': vencStr,
      'status': 0,
      'mes_referencia': mesRef,
      'criado_em': FieldValue.serverTimestamp(),
    });
  }

  Future<String> addPagamento(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'pagamentos').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updatePagamento(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(
    academiaId,
    'pagamentos',
    id,
  ).update({...data, 'atualizado_em': FieldValue.serverTimestamp()});

  Future<void> deletePagamento(String academiaId, String id) =>
      _doc(academiaId, 'pagamentos', id).delete();

  // ─── PLANOS ────────────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getPlanos(String academiaId) async {
    final snap = await _col(
      academiaId,
      'planos',
    ).where('ativo', isEqualTo: true).get();
    return snap.docs.map(_convertDoc).toList();
  }

  /// Todos os planos (ativos e inativos/apagados) — usado para resolver o
  /// nome do plano ao vivo nas cobranças do Financeiro, mesmo quando o
  /// plano já foi excluído (nesse caso o nome não é encontrado aqui e a
  /// tela cai de volta no `plano_nome` em cache da própria cobrança).
  Future<List<Map<String, dynamic>>> getTodosPlanos(String academiaId) async {
    final snap = await _col(academiaId, 'planos').get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<Map<String, dynamic>?> getPlano(String academiaId, String id) async {
    final doc = await _doc(academiaId, 'planos', id).get();
    if (!doc.exists) return null;
    return _convertDoc(doc);
  }

  Future<String> addPlano(String academiaId, Map<String, dynamic> data) async {
    final ref = _col(academiaId, 'planos').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'ativo': true,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updatePlano(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(
    academiaId,
    'planos',
    id,
  ).update({...data, 'atualizado_em': FieldValue.serverTimestamp()});

  Future<void> deletePlano(String academiaId, String id) async {
    await _doc(
      academiaId,
      'planos',
      id,
    ).update({'ativo': false, 'atualizado_em': FieldValue.serverTimestamp()});
    await _cancelarCobrancasPendentesDoPlano(academiaId, planoId: id);
    await _desvincularPlanoExcluido(academiaId, id);
  }

  /// Desfaz qualquer vínculo ativo apontando pro plano recém-excluído —
  /// sem isso, o aluno continuava "preso" ao plano apagado: em
  /// `planos_modalidade` (desativa o vínculo) e no modelo legado
  /// (`usuarios.plano_id`, limpa o campo). Evita o card órfão mostrando o
  /// ID do plano em vez do nome.
  Future<void> _desvincularPlanoExcluido(
    String academiaId,
    String planoId,
  ) async {
    final vinculos = await _col(academiaId, 'planos_modalidade')
        .where('plano_id', isEqualTo: planoId)
        .where('ativo', isEqualTo: true)
        .get();
    final alunosLegado = await _col(academiaId, 'usuarios')
        .where('plano_id', isEqualTo: planoId)
        .get();
    if (vinculos.docs.isEmpty && alunosLegado.docs.isEmpty) return;
    final batch = _db.batch();
    for (final doc in vinculos.docs) {
      batch.update(doc.reference, {
        'ativo': false,
        'atualizado_em': FieldValue.serverTimestamp(),
      });
    }
    for (final doc in alunosLegado.docs) {
      batch.update(doc.reference, {
        'plano_id': null,
        'atualizado_em': FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
  }

  // ─── PLANOS POR MODALIDADE (opt-in via academia.cobranca_por_modalidade_ativa) ─
  //
  // Um doc por (aluno, modalidade): {aluno_id, modalidade_id, plano_id,
  // dia_vencimento, ativo}. Nunca usado se a academia não tiver ativado a
  // flag — o modelo legado (aluno.plano_id escalar) continua sendo o único
  // caminho nesse caso.

  Future<List<Map<String, dynamic>>> getPlanosModalidadeDoAluno(
    String academiaId,
    String alunoId,
  ) async {
    final snap = await _col(academiaId, 'planos_modalidade')
        .where('aluno_id', isEqualTo: alunoId)
        .where('ativo', isEqualTo: true)
        .get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<String> addPlanoModalidade(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'planos_modalidade').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'ativo': true,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  /// Atualiza o vínculo aluno+modalidade e, quando `plano_id` está no
  /// payload, propaga o plano (nome + valor) pra qualquer cobrança dessa
  /// modalidade ainda pendente — sem isso a cobrança do mês continuava
  /// mostrando o plano antigo até ser paga.
  Future<void> updatePlanoModalidade(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) async {
    await _doc(
      academiaId,
      'planos_modalidade',
      id,
    ).update({...data, 'atualizado_em': FieldValue.serverTimestamp()});
    final novoPlanoId = data['plano_id']?.toString();
    if (novoPlanoId == null || novoPlanoId.isEmpty) return;
    final doc = await _doc(academiaId, 'planos_modalidade', id).get();
    final vinculo = doc.data() as Map<String, dynamic>?;
    final alunoId = vinculo?['aluno_id']?.toString();
    final modalidadeId = vinculo?['modalidade_id']?.toString();
    if (alunoId == null || modalidadeId == null) return;
    await _atualizarPlanoEmCobrancasPendentes(
      academiaId,
      alunoId: alunoId,
      modalidadeId: modalidadeId,
      novoPlanoId: novoPlanoId,
    );
  }

  /// Atualiza `plano_id`/`plano_nome`/`valor` das cobranças ainda
  /// **pendentes** (status 0) de um aluno+modalidade pro plano atualmente
  /// vinculado. Nunca toca em cobrança paga, prevista ou desconsiderada —
  /// preserva o que já foi cobrado/recebido.
  Future<void> _atualizarPlanoEmCobrancasPendentes(
    String academiaId, {
    required String alunoId,
    required String modalidadeId,
    required String novoPlanoId,
  }) async {
    final plano = await getPlano(academiaId, novoPlanoId);
    if (plano == null) return;
    final snap = await _col(academiaId, 'pagamentos')
        .where('status', isEqualTo: 0)
        .where('aluno_id', isEqualTo: alunoId)
        .where('modalidade_id', isEqualTo: modalidadeId)
        .get();
    if (snap.docs.isEmpty) return;
    final batch = _db.batch();
    var houveMudanca = false;
    for (final doc in snap.docs) {
      final atual = doc.data() as Map<String, dynamic>;
      final mesmoPlano = atual['plano_id']?.toString() == novoPlanoId;
      final mesmoValor =
          (atual['valor'] as num?)?.toDouble() ==
          (plano['valor_mensal'] as num?)?.toDouble();
      final mesmoNome = atual['plano_nome']?.toString() == plano['nome'];
      if (mesmoPlano && mesmoValor && mesmoNome) continue;
      houveMudanca = true;
      batch.update(doc.reference, {
        'plano_id': novoPlanoId,
        'plano_nome': plano['nome'],
        'valor': (plano['valor_mensal'] as num?)?.toDouble() ?? atual['valor'],
        'atualizado_em': FieldValue.serverTimestamp(),
      });
    }
    if (houveMudanca) await batch.commit();
  }

  /// Encerra a matrícula naquela modalidade (soft delete, mesmo padrão de
  /// `deletePlano`) — para de gerar cobrança dali em diante, e cancela
  /// (desconsidera) cobranças dessa modalidade que ainda estejam pendentes,
  /// sem apagar o histórico de cobranças já pagas.
  Future<void> deletePlanoModalidade(String academiaId, String id) async {
    final doc = await _doc(academiaId, 'planos_modalidade', id).get();
    final data = doc.data() as Map<String, dynamic>?;
    await _doc(
      academiaId,
      'planos_modalidade',
      id,
    ).update({'ativo': false, 'atualizado_em': FieldValue.serverTimestamp()});
    if (data != null) {
      await _cancelarCobrancasPendentesDoPlano(
        academiaId,
        alunoId: data['aluno_id']?.toString(),
        modalidadeId: data['modalidade_id']?.toString(),
      );
    }
  }

  /// Cancela (status 4 = Desconsiderado) cobranças ainda **pendentes**
  /// (status 0 — inclui as já vencidas, "Atrasado" é só um estado derivado)
  /// vinculadas a um plano ou a uma modalidade que acabou de ser
  /// desativada. Nunca toca em cobranças pagas, previstas ou já
  /// desconsideradas — evita que a cobrança do plano antigo continue
  /// aparecendo "duplicada" ao lado da nova, sem mexer no histórico
  /// financeiro já consolidado.
  Future<void> _cancelarCobrancasPendentesDoPlano(
    String academiaId, {
    String? planoId,
    String? alunoId,
    String? modalidadeId,
  }) async {
    if (planoId == null && modalidadeId == null) return;
    Query q = _col(academiaId, 'pagamentos').where('status', isEqualTo: 0);
    if (alunoId != null) {
      q = q.where('aluno_id', isEqualTo: alunoId);
    }
    if (modalidadeId != null) {
      q = q.where('modalidade_id', isEqualTo: modalidadeId);
    } else if (planoId != null) {
      q = q.where('plano_id', isEqualTo: planoId);
    }
    final snap = await q.get();
    if (snap.docs.isEmpty) return;
    final batch = _db.batch();
    for (final doc in snap.docs) {
      batch.update(doc.reference, {
        'status': 4,
        'atualizado_em': FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
  }

  // ─── NOTÍCIAS ──────────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getNoticias(
    String academiaId, {
    bool publicadasOnly = true,
  }) async {
    Query q = _col(
      academiaId,
      'noticias',
    ).orderBy('criado_em', descending: true);
    if (publicadasOnly) q = q.where('publicada', isEqualTo: true);
    final snap = await q.get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<String> addNoticia(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'noticias').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updateNoticia(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(
    academiaId,
    'noticias',
    id,
  ).update({...data, 'atualizado_em': FieldValue.serverTimestamp()});

  Future<void> deleteNoticia(String academiaId, String id) =>
      _doc(academiaId, 'noticias', id).delete();

  // ─── NOTIFICAÇÕES ──────────────────────────────────────────────────────────

  /// Feed da ACADEMIA (conta vencida, solicitação de senha etc.) — nunca
  /// inclui notificações PESSOAIS de aluno (essas têm `aluno_id` e só
  /// aparecem no sino dele, via [getNotificacoesAluno]).
  Future<List<Map<String, dynamic>>> getNotificacoes(String academiaId) async {
    final snap = await _col(
      academiaId,
      'notificacoes',
    ).orderBy('criado_em', descending: true).limit(50).get();
    return snap.docs
        .map(_convertDoc)
        .where((n) => n['aluno_id'] == null)
        .toList();
  }

  /// Notificações PESSOAIS de um aluno (cobrança gerada, graduação) — nunca
  /// inclui as da academia (essas não têm `aluno_id`). Sem `orderBy` na query
  /// de propósito (evita exigir índice composto novo); ordena no cliente.
  Future<List<Map<String, dynamic>>> getNotificacoesAluno(
    String academiaId,
    String alunoId,
  ) async {
    final snap = await _col(
      academiaId,
      'notificacoes',
    ).where('aluno_id', isEqualTo: alunoId).limit(50).get();
    // `_convertDoc` já converte Timestamp -> String ISO8601.
    final list = snap.docs.map(_convertDoc).toList();
    list.sort((a, b) {
      final da =
          DateTime.tryParse(a['criado_em']?.toString() ?? '') ??
          DateTime.fromMillisecondsSinceEpoch(0);
      final dbb =
          DateTime.tryParse(b['criado_em']?.toString() ?? '') ??
          DateTime.fromMillisecondsSinceEpoch(0);
      return dbb.compareTo(da);
    });
    return list;
  }

  Future<String> addNotificacao(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'notificacoes').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> marcarNotificacaoLida(String academiaId, String id) =>
      _doc(academiaId, 'notificacoes', id).update({'lida': true});

  Future<void> deleteNotificacao(String academiaId, String id) =>
      _doc(academiaId, 'notificacoes', id).delete();

  // ─── CONTAS DA ACADEMIA (luz, água, aluguel etc.) ─────────────────────────

  Future<List<Map<String, dynamic>>> getContasAcademia(
    String academiaId,
  ) async {
    final snap = await _col(
      academiaId,
      'contas_academia',
    ).orderBy('data_vencimento', descending: false).get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<String> addContaAcademia(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'contas_academia').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'status': data['status'] ?? 'pendente',
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updateContaAcademia(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(
    academiaId,
    'contas_academia',
    id,
  ).update({...data, 'atualizado_em': FieldValue.serverTimestamp()});

  Future<void> deleteContaAcademia(String academiaId, String id) =>
      _doc(academiaId, 'contas_academia', id).delete();

  // ─── PUSH NOTIFICATIONS (FCM) ──────────────────────────────────────────────

  /// Salva o token FCM do dispositivo no documento do usuário/funcionário logado,
  /// para que a Cloud Function de vencimentos consiga notificar esse celular.
  Future<void> salvarFcmToken({
    required String academiaId,
    required String usuarioId,
    required String colecao,
    required String token,
  }) async {
    await _doc(academiaId, colecao, usuarioId).update({
      'fcm_tokens': FieldValue.arrayUnion([token]),
    });
  }

  Future<void> removerFcmToken({
    required String academiaId,
    required String usuarioId,
    required String colecao,
    required String token,
  }) async {
    await _doc(academiaId, colecao, usuarioId).update({
      'fcm_tokens': FieldValue.arrayRemove([token]),
    });
  }

  Future<void> marcarTodasNotificacoesLidas(String academiaId) async {
    final snap = await _col(
      academiaId,
      'notificacoes',
    ).where('lida', isEqualTo: false).get();
    final batch = _db.batch();
    for (final doc in snap.docs) {
      batch.update(doc.reference, {'lida': true});
    }
    await batch.commit();
  }

  // ─── RANKING ───────────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getLeaderboard(
    String academiaId, {
    int limit = 50,
  }) async {
    final snap = await _col(academiaId, 'usuarios')
        .where('perfil', isEqualTo: 3)
        .where('ativo', isEqualTo: true)
        .orderBy('xp_total', descending: true)
        .limit(limit)
        .get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<Map<String, dynamic>?> getPerfilRanking(
    String academiaId,
    String userId,
  ) => getUsuario(academiaId, userId);

  Future<List<Map<String, dynamic>>> getRankingsCustom(
    String academiaId,
  ) async {
    final snap = await _col(
      academiaId,
      'rankings_custom',
    ).orderBy('criado_em', descending: true).get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<String> addRankingCustom(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'rankings_custom').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updateRankingCustom(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(academiaId, 'rankings_custom', id).update(data);

  Future<void> deleteRankingCustom(String academiaId, String id) =>
      _doc(academiaId, 'rankings_custom', id).delete();

  Future<List<Map<String, dynamic>>> getLancamentosPonto(
    String academiaId,
    String rankingId,
  ) async {
    final snap = await _col(academiaId, 'lancamentos_ponto')
        .where('ranking_id', isEqualTo: rankingId)
        .orderBy('data', descending: true)
        .get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<String> addLancamentoPonto(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'lancamentos_ponto').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> deleteLancamentoPonto(String academiaId, String id) =>
      _doc(academiaId, 'lancamentos_ponto', id).delete();

  /// Ponto único de lançamento de pontos de ranking — usado pelo admin, pelo
  /// professor e pelo lançamento automático via presença. Antes disso havia
  /// 3 implementações cruas e inconsistentes (cada uma gravando um
  /// subconjunto diferente de campos), o que quebrava a agregação por
  /// `tipo` no leaderboard.
  Future<String> lancarPontoRanking(
    String academiaId, {
    required String rankingId,
    required String alunoId,
    required String nomeAluno,
    required int pontos,
    String? descricao,
    String tipo = 'manual',
    String registradoPor = '',
    String nomeRegistradoPor = '',
  }) {
    return addLancamentoPonto(academiaId, {
      'ranking_id': rankingId,
      'aluno_id': alunoId,
      'nome_aluno': nomeAluno,
      'pontos': pontos,
      if (descricao != null && descricao.isNotEmpty) 'descricao': descricao,
      'tipo': tipo,
      'registrado_por': registradoPor,
      'nome_registrado_por': nomeRegistradoPor,
      'data': DateTime.now().toUtc().toIso8601String(),
      'academia_id': academiaId,
    });
  }

  Future<List<Map<String, dynamic>>> getConquistasAluno(
    String academiaId,
    String userId,
  ) async {
    final snap = await _col(
      academiaId,
      'conquistas_aluno',
    ).where('aluno_id', isEqualTo: userId).get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<void> marcarConquistasVistas(String academiaId, String userId) async {
    final snap = await _col(academiaId, 'conquistas_aluno')
        .where('aluno_id', isEqualTo: userId)
        .where('vista_pelo_aluno', isEqualTo: false)
        .get();
    final batch = _db.batch();
    for (final doc in snap.docs) {
      batch.update(doc.reference, {'vista_pelo_aluno': true});
    }
    await batch.commit();
  }

  // ─── ATESTADOS MÉDICOS ─────────────────────────────────────────────────────

  Future<Map<String, dynamic>?> getAtestadoAluno(
    String academiaId,
    String alunoId,
  ) async {
    final snap = await _col(academiaId, 'atestados')
        .where('aluno_id', isEqualTo: alunoId)
        .orderBy('data_upload', descending: true)
        .limit(1)
        .get();
    if (snap.docs.isEmpty) return null;
    return _convertDoc(snap.docs.first);
  }

  Future<String> addAtestado(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'atestados').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'status': 0, // Pendente
      'data_upload': FieldValue.serverTimestamp(),
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> avaliarAtestado(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(
    academiaId,
    'atestados',
    id,
  ).update({...data, 'atualizado_em': FieldValue.serverTimestamp()});

  // ─── PAR-Q ─────────────────────────────────────────────────────────────────

  Future<Map<String, dynamic>?> getParQ(
    String academiaId,
    String alunoId,
  ) async {
    final snap = await _col(
      academiaId,
      'par_qs',
    ).where('aluno_id', isEqualTo: alunoId).limit(1).get();
    if (snap.docs.isEmpty) return null;
    return _convertDoc(snap.docs.first);
  }

  Future<String> addParQ(String academiaId, Map<String, dynamic> data) async {
    final ref = _col(academiaId, 'par_qs').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'data_preenchimento': FieldValue.serverTimestamp(),
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  // ─── CONTRATOS ─────────────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getContratos(
    String academiaId, {
    String? alunoId,
  }) async {
    Query q = _col(
      academiaId,
      'contratos',
    ).orderBy('criado_em', descending: true);
    if (alunoId != null) q = q.where('aluno_id', isEqualTo: alunoId);
    final snap = await q.get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<Map<String, dynamic>?> getContrato(
    String academiaId,
    String id,
  ) async {
    final doc = await _doc(academiaId, 'contratos', id).get();
    if (!doc.exists) return null;
    return _convertDoc(doc);
  }

  Future<void> assinarContrato(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(academiaId, 'contratos', id).update({
    ...data,
    'status': 1, // Assinado
    'data_assinatura': FieldValue.serverTimestamp(),
  });

  Future<List<Map<String, dynamic>>> getModelosContrato(
    String academiaId,
  ) async {
    final snap = await _col(academiaId, 'modelos_contrato').get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<String> addModeloContrato(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'modelos_contrato').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updateModeloContrato(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(academiaId, 'modelos_contrato', id).update(data);

  Future<void> deleteModeloContrato(String academiaId, String id) =>
      _doc(academiaId, 'modelos_contrato', id).delete();

  // ─── GRUPOS FAMILIARES ─────────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getGruposFamiliares(
    String academiaId,
  ) async {
    final snap = await _col(
      academiaId,
      'grupos_familiares',
    ).orderBy('nome').get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<String> addGrupoFamiliar(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'grupos_familiares').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updateGrupoFamiliar(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) => _doc(academiaId, 'grupos_familiares', id).update(data);

  Future<void> deleteGrupoFamiliar(String academiaId, String id) =>
      _doc(academiaId, 'grupos_familiares', id).delete();

  /// Retorna todos os alunos cujo grupo_familiar_id == grupoId (fonte de verdade).
  Future<List<Map<String, dynamic>>> getMembrosGrupo(
    String academiaId,
    String grupoId,
  ) async {
    final snap = await _col(academiaId, 'usuarios')
        .where('grupo_familiar_id', isEqualTo: grupoId)
        .where('perfil', isEqualTo: 3)
        .get();
    return snap.docs.map(_convertDoc).toList()..sort(
      (a, b) =>
          (a['nome'] as String? ?? '').compareTo(b['nome'] as String? ?? ''),
    );
  }

  Future<void> adicionarMembroGrupo(
    String academiaId,
    String grupoId,
    String alunoId,
  ) async {
    final alunoSnap = await _doc(academiaId, 'usuarios', alunoId).get();
    final nome =
        (alunoSnap.data() as Map<String, dynamic>?)?['nome'] as String? ?? '';
    await Future.wait([
      _doc(
        academiaId,
        'usuarios',
        alunoId,
      ).update({'grupo_familiar_id': grupoId}),
      _doc(academiaId, 'grupos_familiares', grupoId).update({
        'membros': FieldValue.arrayUnion([
          {'id': alunoId, 'nome': nome},
        ]),
      }),
    ]);
  }

  Future<void> removerMembroGrupo(
    String academiaId,
    String grupoId,
    String membroId,
  ) async {
    final grupoSnap = await _doc(
      academiaId,
      'grupos_familiares',
      grupoId,
    ).get();
    final membros =
        (grupoSnap.data() as Map<String, dynamic>?)?['membros'] as List? ?? [];
    final membro = membros.cast<Object?>().firstWhere(
      (m) => m is Map && m['id']?.toString() == membroId,
      orElse: () => null,
    );
    final futures = <Future>[
      _doc(
        academiaId,
        'usuarios',
        membroId,
      ).update({'grupo_familiar_id': FieldValue.delete()}),
    ];
    if (membro != null) {
      futures.add(
        _doc(academiaId, 'grupos_familiares', grupoId).update({
          'membros': FieldValue.arrayRemove([membro]),
        }),
      );
    }
    await Future.wait(futures);
  }

  Future<void> definirResponsavelGrupo(
    String academiaId,
    String grupoId,
    String alunoId,
  ) => _doc(
    academiaId,
    'grupos_familiares',
    grupoId,
  ).update({'responsavel_id': alunoId});

  // ─── DASHBOARD ─────────────────────────────────────────────────────────────

  /// Resumo para o dashboard admin: conta alunos, pagamentos em dia, etc.
  Future<Map<String, dynamic>> getDashboardResumo(String academiaId) async {
    final now = DateTime.now();
    final mesStr = '${now.year}-${now.month.toString().padLeft(2, '0')}';

    final alunosSnap = await _col(
      academiaId,
      'usuarios',
    ).where('perfil', isEqualTo: 3).where('ativo', isEqualTo: true).get();
    final totalAlunos = alunosSnap.docs.length;

    final pgSnap = await _col(academiaId, 'pagamentos')
        .where('status', isEqualTo: 1) // Pago
        .get();

    final presSnap = await _col(
      academiaId,
      'presencas',
    ).where('data', isGreaterThanOrEqualTo: '$mesStr-01').get();

    return {
      'total_alunos': totalAlunos,
      'pagamentos_em_dia': pgSnap.docs.length,
      'presencas_mes': presSnap.docs.length,
    };
  }

  // ─── PESQUISA DE SATISFAÇÃO ───────────────────────────────────────────────

  Future<bool> jaRespondeuPesquisaMes(
    String academiaId,
    String alunoId,
    String mes, {
    String? templateId,
  }) async {
    Query q = _col(
      academiaId,
      'respostas_pesquisa',
    ).where('aluno_id', isEqualTo: alunoId).where('mes', isEqualTo: mes);
    if (templateId != null) {
      q = q.where('template_id', isEqualTo: templateId);
    }
    final snap = await q.limit(1).get();
    return snap.docs.isNotEmpty;
  }

  Future<String> addRespostaPesquisa(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'respostas_pesquisa').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<List<Map<String, dynamic>>> getRespostasPesquisa(
    String academiaId, {
    String? mes,
    String? templateId,
  }) async {
    Query q = _col(
      academiaId,
      'respostas_pesquisa',
    ).orderBy('criado_em', descending: true);
    if (mes != null) q = q.where('mes', isEqualTo: mes);
    if (templateId != null) q = q.where('template_id', isEqualTo: templateId);
    final snap = await q.get();
    return snap.docs.map(_convertDoc).toList();
  }

  // ─── TEMPLATES DE PESQUISA ────────────────────────────────────────────────

  Future<List<Map<String, dynamic>>> getPesquisaTemplates(
    String academiaId,
  ) async {
    final snap = await _col(
      academiaId,
      'pesquisa_templates',
    ).orderBy('criado_em', descending: true).get();
    return snap.docs.map(_convertDoc).toList();
  }

  Future<Map<String, dynamic>?> getPesquisaTemplateAtivo(
    String academiaId,
  ) async {
    final snap = await _col(
      academiaId,
      'pesquisa_templates',
    ).where('ativa', isEqualTo: true).limit(1).get();
    if (snap.docs.isEmpty) return null;
    return _convertDoc(snap.docs.first);
  }

  Future<String> addPesquisaTemplate(
    String academiaId,
    Map<String, dynamic> data,
  ) async {
    final ref = _col(academiaId, 'pesquisa_templates').doc();
    await ref.set({
      ...data,
      'id': ref.id,
      'criado_em': FieldValue.serverTimestamp(),
    });
    return ref.id;
  }

  Future<void> updatePesquisaTemplate(
    String academiaId,
    String id,
    Map<String, dynamic> data,
  ) async {
    await _doc(academiaId, 'pesquisa_templates', id).update(data);
  }

  Future<void> deletePesquisaTemplate(String academiaId, String id) async {
    await _doc(academiaId, 'pesquisa_templates', id).delete();
  }

  Future<void> ativarPesquisaTemplate(String academiaId, String id) async {
    // Desativa todos antes de ativar o escolhido
    final snap = await _col(
      academiaId,
      'pesquisa_templates',
    ).where('ativa', isEqualTo: true).get();
    final batch = _db.batch();
    for (final doc in snap.docs) {
      batch.update(doc.reference, {'ativa': false});
    }
    batch.update(_doc(academiaId, 'pesquisa_templates', id), {'ativa': true});
    await batch.commit();
  }

  Future<void> desativarPesquisaTemplate(String academiaId, String id) async {
    await _doc(academiaId, 'pesquisa_templates', id).update({'ativa': false});
  }

  Future<void> adicionarXp(String academiaId, String alunoId, int xp) async {
    if (xp <= 0) return;
    await _doc(academiaId, 'usuarios', alunoId).update({
      'xp_total': FieldValue.increment(xp),
      'xp_mensal': FieldValue.increment(xp),
    });
  }

  // ─── SENHA ─────────────────────────────────────────────────────────────────

  Future<void> alterarSenha(String novaSenha) async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw Exception('Usuário não autenticado');
    await user.updatePassword(novaSenha);
  }
}

/// Instância global (singleton simples). Não é `final` de propósito: em teste,
/// um `FakeFirestoreService` é atribuído aqui antes de montar a tela e
/// restaurado depois — nunca reatribuído em código de produção.
FirestoreService firestoreService = FirestoreService();
