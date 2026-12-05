import 'package:cloud_functions/cloud_functions.dart';

/// O provisionamento automático (criação/edição de aluno) encontrou outra
/// conta com o mesmo telefone/e-mail que JÁ teve o primeiro acesso completo
/// (a pessoa já definiu a própria senha) — o servidor recusou sobrescrever
/// sem confirmação. `contas` é quantas contas estão nesse grupo.
class SenhaJaDefinidaException implements Exception {
  const SenhaJaDefinidaException(this.contas);
  final int contas;
}

/// Telefone/e-mail já pertence a um cadastro de OUTRA academia — nunca
/// oferece "vincular"/"sobrescrever" nesse caso (diferente de
/// [SenhaJaDefinidaException], que é sobre família dentro da mesma
/// academia). Só bloqueia e, se a outra academia deixou contato cadastrado,
/// oferece abrir WhatsApp ou e-mail para avisar.
class TelefoneEmOutraAcademiaException implements Exception {
  const TelefoneEmOutraAcademiaException({
    this.academiaNome,
    this.contatoEmail,
    this.contatoTelefone,
    this.telefoneTentado,
  });
  final String? academiaNome;
  final String? contatoEmail;
  final String? contatoTelefone;

  /// Telefone/e-mail que se tentou cadastrar e colidiu com a outra academia
  /// — permite oferecer contato direto com essa pessoa, além da academia.
  final String? telefoneTentado;
}

class AccessDiscovery {
  const AccessDiscovery({required this.profiles, required this.accountExists});

  final List<Map<String, dynamic>> profiles;
  final bool accountExists;
}

class FirebaseIdentityService {
  FirebaseIdentityService({FirebaseFunctions? functions})
    : _injectedFunctions = functions;

  final FirebaseFunctions? _injectedFunctions;

  // Tardio (igual FinanceService/FirestoreService): instanciar no construtor
  // exigiria o Firebase inicializado só para criar o serviço, mesmo em testes
  // que substituem todo método por um fake e nunca tocam `_functions`.
  FirebaseFunctions get _functions =>
      _injectedFunctions ?? FirebaseFunctions.instance;

  Future<AccessDiscovery> discoverProfiles(String identifier) async {
    final result = await _functions
        .httpsCallable('discoverAccessProfiles')
        .call({'identifier': identifier});
    final data = _asMap(result.data);
    final profiles = (data['profiles'] as List<dynamic>? ?? const [])
        .map((profile) => _asMap(profile))
        .toList();
    return AccessDiscovery(
      profiles: profiles,
      accountExists: data['accountExists'] == true,
    );
  }

  Future<Map<String, dynamic>> activateAccount({
    required String identifier,
    required String primaryProfileKey,
  }) async {
    final result = await _functions.httpsCallable('activateAccessAccount').call(
      {'identifier': identifier, 'primaryProfileKey': primaryProfileKey},
    );
    return _asMap(_asMap(result.data)['account']);
  }

  Future<Map<String, dynamic>> refreshAccount() async {
    final result = await _functions
        .httpsCallable('refreshAccessAccount')
        .call();
    return _asMap(_asMap(result.data)['account']);
  }

  /// Admin/Secretaria redefine (ou provisiona) a senha de acesso ao app de
  /// outro perfil da mesma academia.
  ///
  /// O servidor aplica a MESMA senha temporária em todas as contas do
  /// Firebase Auth alcançáveis pelo telefone/e-mail do cadastro (a pessoa pode
  /// logar por qualquer um) e, se ainda não houver conta nenhuma, cria/vincula
  /// uma. `motivo` só alimenta a auditoria: `redefinicao` (padrão),
  /// `provisao_criacao` ou `provisao_edicao`.
  ///
  /// Quando o provisionamento automático (criação/edição) encontra outra
  /// conta com o mesmo telefone/e-mail que já definiu senha própria, o
  /// servidor recusa sobrescrever e lança [SenhaJaDefinidaException] — a
  /// chamada deve ser repetida com `apenasVincular: true` (mantém a senha
  /// atual, só vincula o novo perfil) ou `confirmarSobrescrita: true` (gera
  /// nova senha temporária, derrubando a que já existia). Um clique explícito
  /// em "Redefinir senha" (`motivo: 'redefinicao'`) nunca bloqueia — já é uma
  /// decisão intencional da academia sobre aquele perfil.
  ///
  /// A senha só existe nesta resposta — nunca é persistida em texto claro e
  /// deve ser exibida uma única vez. `loginHint` diz como a pessoa deve entrar
  /// ("telefone (11) ...", "e-mail x@y.com"). Se `vinculadoSemSenha` vier
  /// `true`, nenhuma senha foi gerada (o perfil passou a compartilhar a conta
  /// existente) e `senha` vem vazia.
  Future<
    ({
      String senha,
      String nome,
      String loginHint,
      int contas,
      bool vinculadoSemSenha,
    })
  >
  adminResetPassword({
    required String academiaId,
    required String colecao,
    required String usuarioId,
    String motivo = 'redefinicao',
    bool confirmarSobrescrita = false,
    bool apenasVincular = false,
  }) async {
    try {
      final result = await _functions.httpsCallable('adminResetPassword').call({
        'academiaId': academiaId,
        'colecao': colecao,
        'usuarioId': usuarioId,
        'motivo': motivo,
        'confirmarSobrescrita': confirmarSobrescrita,
        'apenasVincular': apenasVincular,
      });
      final data = _asMap(result.data);
      return (
        senha: data['temporaryPassword'] as String? ?? '',
        nome: data['nome'] as String? ?? '',
        loginHint:
            data['loginHint'] as String? ?? 'telefone ou e-mail cadastrado',
        contas: (data['contas'] as num?)?.toInt() ?? 1,
        vinculadoSemSenha: data['vinculadoSemSenha'] == true,
      );
    } on FirebaseFunctionsException catch (e) {
      final details = e.details;
      if (e.code == 'failed-precondition' &&
          details is Map &&
          details['code'] == 'senha_ja_definida') {
        throw SenhaJaDefinidaException(
          (details['contas'] as num?)?.toInt() ?? 1,
        );
      }
      if (e.code == 'failed-precondition' &&
          details is Map &&
          details['code'] == 'telefone_em_outra_academia') {
        throw TelefoneEmOutraAcademiaException(
          academiaNome: details['academiaNome'] as String?,
          contatoEmail: details['contatoEmail'] as String?,
          contatoTelefone: details['contatoTelefone'] as String?,
          telefoneTentado: details['telefoneTentado'] as String?,
        );
      }
      rethrow;
    }
  }

  /// Encerra o fluxo de troca obrigatória de senha: limpa a flag no
  /// servidor depois que a pessoa já definiu a nova senha no Firebase Auth.
  Future<void> completeMandatoryPasswordChange() async {
    await _functions.httpsCallable('completeMandatoryPasswordChange').call();
  }

  /// Checagem PRÉVIA (sem criar nada) usada antes de cadastrar um aluno: diz
  /// se o telefone/e-mail informado já pertence a outra conta que já definiu
  /// senha própria — pra academia decidir ANTES de o cadastro existir.
  /// Cancelar nesse ponto não deixa rastro nenhum, diferente de decidir
  /// depois que o aluno já foi criado no banco.
  Future<({bool conflito, int contas})> checkContatoCompartilhado({
    required String academiaId,
    String? telefone,
    String? email,
  }) async {
    final result = await _functions
        .httpsCallable('checkContatoCompartilhado')
        .call({
          'academiaId': academiaId,
          'telefone': telefone ?? '',
          'email': email ?? '',
        });
    final data = _asMap(result.data);
    return (
      conflito: data['conflito'] == true,
      contas: (data['contas'] as num?)?.toInt() ?? 0,
    );
  }

  /// Checagem PRÉVIA, antes de cadastrar um aluno: diz se o telefone já
  /// pertence a um cadastro de OUTRA academia. Diferente de
  /// [checkContatoCompartilhado] (que é sobre família dentro da MESMA
  /// academia e oferece vincular perfis), aqui o objetivo é bloquear — um
  /// telefone não pode representar alunos de academias diferentes.
  Future<
    ({
      bool emOutraAcademia,
      String? academiaNome,
      String? contatoEmail,
      String? contatoTelefone,
      String? telefoneTentado,
    })
  >
  telefoneEmOutraAcademia({
    required String academiaId,
    required String telefone,
  }) async {
    final digitos = telefone.replaceAll(RegExp(r'\D'), '');
    if (digitos.isEmpty) {
      return (
        emOutraAcademia: false,
        academiaNome: null,
        contatoEmail: null,
        contatoTelefone: null,
        telefoneTentado: null,
      );
    }
    final result = await _functions.httpsCallable('telefoneEmOutraAcademia').call({
      'academiaId': academiaId,
      'telefone': telefone,
    });
    final data = _asMap(result.data);
    return (
      emOutraAcademia: data['emOutraAcademia'] == true,
      academiaNome: data['academiaNome'] as String?,
      contatoEmail: data['contatoEmail'] as String?,
      contatoTelefone: data['contatoTelefone'] as String?,
      telefoneTentado: data['telefoneTentado'] as String?,
    );
  }

  /// Troca de telefone de aluno que JÁ tem acesso ao app. A conta de login é
  /// criada com o telefone da época do cadastro; editar só a ficha deixava o
  /// login no número antigo. [modo]:
  ///  * `verificar` — diagnóstico sem gravar. Retorna o `status`: `sem_acesso`,
  ///    `sem_mudanca`, `livre`, `compartilhada` (conta atende outros perfis) ou
  ///    `conflito` (número novo já pertence a outra conta).
  ///  * `aplicar` — move a conta de acesso para o número novo (só se `livre`).
  ///  * `vincular` — liga o aluno à conta que já responde pelo número novo, sem
  ///    mexer na senha de ninguém (só se `conflito`). Exige que a ficha já
  ///    tenha sido salva com o telefone novo.
  ///
  /// Se o telefone pertencer a um cadastro de OUTRA academia, `status` vem
  /// `outra_academia` (nunca oferece vincular nesse caso — ver
  /// [TelefoneEmOutraAcademiaException]) e os campos de contato vêm
  /// preenchidos para o diálogo de aviso.
  Future<
    ({
      String status,
      int contas,
      String? academiaNome,
      String? contatoEmail,
      String? contatoTelefone,
      String? telefoneTentado,
    })
  >
  atualizarTelefoneAcessoAluno({
    required String academiaId,
    required String usuarioId,
    required String telefone,
    required String modo,
  }) async {
    try {
      final result = await _functions
          .httpsCallable('atualizarTelefoneAcessoAluno')
          .call({
            'academiaId': academiaId,
            'usuarioId': usuarioId,
            'telefone': telefone,
            'modo': modo,
          });
      final data = _asMap(result.data);
      return (
        status: data['status'] as String? ?? 'sem_acesso',
        contas: (data['contas'] as num?)?.toInt() ?? 0,
        academiaNome: data['academiaNome'] as String?,
        contatoEmail: data['contatoEmail'] as String?,
        contatoTelefone: data['contatoTelefone'] as String?,
        telefoneTentado: data['telefoneTentado'] as String?,
      );
    } on FirebaseFunctionsException catch (e) {
      final details = e.details;
      if (e.code == 'failed-precondition' &&
          details is Map &&
          details['code'] == 'telefone_em_outra_academia') {
        throw TelefoneEmOutraAcademiaException(
          academiaNome: details['academiaNome'] as String?,
          contatoEmail: details['contatoEmail'] as String?,
          contatoTelefone: details['contatoTelefone'] as String?,
          telefoneTentado: details['telefoneTentado'] as String?,
        );
      }
      rethrow;
    }
  }

  /// Novo fluxo de "esqueci minha senha" do aluno: em vez de mandar e-mail
  /// (que não chega pra quem loga por telefone), vira uma solicitação que
  /// aparece no sino de notificações da academia. Pública/sem sessão — a
  /// pessoa ainda não está logada nesse ponto. Sempre "funciona" do ponto de
  /// vista do cliente, exista ou não o cadastro (não vaza existência).
  Future<void> requestPasswordReset({required String identifier}) async {
    await _functions.httpsCallable('requestPasswordReset').call({
      'identifier': identifier,
    });
  }

  static Map<String, dynamic> _asMap(Object? value) {
    if (value is! Map) return <String, dynamic>{};
    return value.map((key, item) => MapEntry(key.toString(), item));
  }
}

FirebaseIdentityService firebaseIdentityService = FirebaseIdentityService();
