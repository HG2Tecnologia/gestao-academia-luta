import 'dart:async';
import 'dart:io' show Platform;
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import '../../core/auth_storage.dart';
import '../../core/appearance_controls.dart';
import '../../core/biometric_auth_service.dart';
import '../../core/theme/context_ext.dart';
import '../../l10n/app_localizations.dart';
import '../../core/firebase_identity_service.dart';
import '../../core/firestore_service.dart';
import '../../core/phone_normalizer.dart';
import '../../core/plan_service.dart';
import '../../core/push_service.dart';
import '../../core/widgets.dart';

enum _InputMode { indefinido, email, telefone }

class LoginScreen extends StatefulWidget {
  /// 'aluno' ou 'academia'. Controla o texto e os atalhos exibidos.
  /// Nulo (acesso direto/legado) redireciona para a tela de escolha.
  final String? contexto;

  const LoginScreen({super.key, this.contexto});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  AppLocalizations get _l => context.l10n;
  final _idCtrl = TextEditingController();
  final _senhaCtrl = TextEditingController();
  bool _loading = false;
  String? _erro;
  _InputMode _mode = _InputMode.indefinido;

  List<String> get _loadingMsgs => [
    _l.authSigningIn,
    _l.authLoadingYourData,
    _l.authAlmostThere,
  ];
  int _loadingMsgIdx = 0;
  Timer? _loadingTimer;

  static final _emailRegex =
      RegExp(r'^[\w\.\+\-]+@[\w\-]+(\.[\w\-]+)*\.[a-zA-Z]{2,}$');

  bool get _isAcademia => widget.contexto == 'academia';

  bool _biometriaDisponivel = false;
  IconData get _iconeBiometria =>
      Platform.isIOS ? Icons.face_rounded : Icons.fingerprint_rounded;
  String get _labelBiometria =>
      Platform.isIOS ? 'Entrar com Face ID' : 'Entrar com a digital';

  @override
  void initState() {
    super.initState();
    // Acesso direto sem contexto (deep link/bookmark antigo): manda para a
    // tela de escolha para não expor "Criar uma academia" a quem é aluno.
    if (widget.contexto == null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) context.pushReplacement('/boas-vindas');
      });
    } else {
      WidgetsBinding.instance.addPostFrameCallback((_) => _prepararBiometria());
    }
  }

  Future<void> _prepararBiometria() async {
    final ativada = await BiometricAuthService.estaAtivada(
      contexto: widget.contexto!,
    );
    if (!ativada || !mounted) return;
    final suportado = await BiometricAuthService.suportado();
    if (!mounted) return;
    setState(() => _biometriaDisponivel = suportado);
    // Só mostra o botão — não dispara o prompt nativo sozinho ao abrir a
    // tela. Antes disso acontecia automaticamente e a pessoa acabava
    // logando sem querer antes de conseguir ver a tela (ou escolher
    // "Esqueci minha senha", trocar de conta etc.) — agora só tenta quando
    // ela toca em "Entrar com Face ID"/"Entrar com a digital".
  }

  Future<void> _tentarBiometria() async {
    final credenciais = await BiometricAuthService.autenticar(
      contexto: widget.contexto!,
    );
    if (credenciais == null || !mounted) return;
    _idCtrl.text = credenciais.$1;
    _onIdChanged(credenciais.$1);
    _senhaCtrl.text = credenciais.$2;
    await _login();
  }

  /// Oferece ativar o login biométrico logo após uma autenticação manual
  /// bem-sucedida — é o único momento em que a senha em texto puro ainda
  /// está disponível (depois disso ela nunca mais é guardada em lugar
  /// nenhum, só o token de sessão do Firebase).
  Future<void> _ofertarAtivarBiometria(
    String identificador,
    String senha,
  ) async {
    if (await BiometricAuthService.estaAtivada(contexto: widget.contexto!)) {
      return;
    }
    if (!await BiometricAuthService.suportado()) return;
    if (!mounted) return;
    final ativar = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        icon: Icon(_iconeBiometria, color: context.c.primary),
        title: Text(_labelBiometria),
        content: const Text(
          'Quer entrar mais rápido da próxima vez, sem digitar login e senha de novo?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Agora não'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Ativar'),
          ),
        ],
      ),
    );
    if (ativar == true) {
      await BiometricAuthService.ativar(
        contexto: widget.contexto!,
        identificador: identificador,
        senha: senha,
      );
    }
  }

  void _onIdChanged(String v) {
    if (v.isEmpty) {
      if (_mode != _InputMode.indefinido) {
        setState(() => _mode = _InputMode.indefinido);
      }
      return;
    }
    final hasLetter = RegExp(r'[a-zA-Z@]').hasMatch(v);
    final newMode = hasLetter ? _InputMode.email : _InputMode.telefone;
    if (newMode != _mode) setState(() => _mode = newMode);
  }

  String? _validarId() {
    final v = _idCtrl.text.trim();
    if (v.isEmpty) return _l.authEnterEmailOrPhone;
    if (_mode == _InputMode.email) {
      if (!_emailRegex.hasMatch(v)) return _l.authInvalidEmailShort;
    } else if (_mode == _InputMode.telefone) {
      final digits = v.replaceAll(RegExp(r'\D'), '');
      if (digits.length < 10) return _l.authInvalidPhoneExample;
    }
    return null;
  }

  static const _authRetryCodes = {
    'invalid-credential',
    'user-not-found',
    'wrong-password',
  };

  /// O identificador digitado (e-mail OU telefone) pode ser só o CONTATO de
  /// um cadastro cuja conta do Firebase Auth na verdade usa outro e-mail de
  /// login — o sintético do telefone (`<digitos>@sensei.app`) quando se
  /// digitou e-mail, ou o e-mail real quando se digitou telefone mas a
  /// conta nunca chegou a ser criada por ele (issue #10). Descobre esses
  /// e-mails alternativos pelo servidor (`findProfiles` detecta e-mail vs.
  /// telefone sozinho) para tentar o login por eles também.
  Future<List<String>> _emailsAlternativosPara(String identificador) async {
    try {
      final descoberta = await firebaseIdentityService.discoverProfiles(identificador);
      final alternativos = <String>{};
      for (final perfil in descoberta.profiles) {
        final lista = perfil['authEmails'];
        if (lista is List) {
          for (final item in lista) {
            final valor = item?.toString().trim() ?? '';
            if (valor.isNotEmpty && valor.toLowerCase() != identificador.toLowerCase()) {
              alternativos.add(valor);
            }
          }
        }
      }
      return alternativos.toList();
    } catch (_) {
      return const [];
    }
  }

  Future<UserCredential> _autenticar(String senha) async {
    if (_mode != _InputMode.telefone) {
      final email = _idCtrl.text.trim().toLowerCase();
      try {
        return await FirebaseAuth.instance.signInWithEmailAndPassword(
          email: email,
          password: senha,
        );
      } on FirebaseAuthException catch (error) {
        if (!_authRetryCodes.contains(error.code)) rethrow;
        for (final alternativo in await _emailsAlternativosPara(email)) {
          try {
            return await FirebaseAuth.instance.signInWithEmailAndPassword(
              email: alternativo,
              password: senha,
            );
          } on FirebaseAuthException catch (erroAlt) {
            if (!_authRetryCodes.contains(erroAlt.code)) rethrow;
          }
        }
        rethrow;
      }
    }

    final rawDigits = _idCtrl.text.replaceAll(RegExp(r'\D'), '');
    final canonicalDigits = PhoneNormalizer.digits(_idCtrl.text);
    final candidates = <String>{
      if (rawDigits.isNotEmpty) '$rawDigits@sensei.app',
      if (canonicalDigits != null) '$canonicalDigits@sensei.app',
    };
    FirebaseAuthException? lastError;
    for (final email in candidates) {
      try {
        return await FirebaseAuth.instance.signInWithEmailAndPassword(
          email: email,
          password: senha,
        );
      } on FirebaseAuthException catch (error) {
        lastError = error;
        if (!_authRetryCodes.contains(error.code)) rethrow;
      }
    }
    // Ficha com telefone cadastrado não garante que a conta tenha sido
    // criada por ele — pode ter nascido só com e-mail (issue #10). Antes de
    // desistir, descobre pelo servidor o e-mail de login real desse perfil
    // e tenta por ele também (mesma via que já existe no sentido contrário,
    // de e-mail pro telefone, em `_emailsAlternativosPara`).
    for (final alternativo in await _emailsAlternativosPara(_idCtrl.text.trim())) {
      try {
        return await FirebaseAuth.instance.signInWithEmailAndPassword(
          email: alternativo,
          password: senha,
        );
      } on FirebaseAuthException catch (erroAlt) {
        lastError = erroAlt;
        if (!_authRetryCodes.contains(erroAlt.code)) rethrow;
      }
    }
    throw lastError ?? FirebaseAuthException(code: 'invalid-credential');
  }

  Future<String?> _validarAcessoAluno(String academiaId, String alunoId) async {
    // As duas leituras são independentes: disparam juntas (antes a segunda só
    // começava depois da primeira). A ordem das regras abaixo não muda.
    final (alunoDoc, motivoMensalidade) = await (
      firestoreService.getUsuario(academiaId, alunoId),
      firestoreService.motivoBloqueioCheckin(academiaId, alunoId),
    ).wait;
    if (alunoDoc == null) return _l.authErrProfileNotFound;
    if (alunoDoc['ativo'] == false) {
      return _l.authErrAccountInactive;
    }
    if (alunoDoc['acesso_app_bloqueado'] == true) {
      return _l.authErrAppAccessSuspended;
    }
    if (motivoMensalidade != null) {
      return _l.authErrBlockedOverdue;
    }
    return null;
  }

  Future<void> _login() async {
    final erroId = _validarId();
    if (erroId != null) {
      setState(() => _erro = erroId);
      return;
    }
    if (_senhaCtrl.text.isEmpty) {
      setState(() => _erro = _l.authEnterPassword);
      return;
    }

    setState(() {
      _loading = true;
      _erro = null;
      _loadingMsgIdx = 0;
    });
    _loadingTimer = Timer.periodic(const Duration(milliseconds: 1800), (_) {
      if (mounted) {
        setState(
          () => _loadingMsgIdx = (_loadingMsgIdx + 1) % _loadingMsgs.length,
        );
      }
    });

    try {
      final senha = _senhaCtrl.text;

      // 1. Autenticar com Firebase (sem backend, instantâneo)
      final credential = await _autenticar(
        senha,
      ).timeout(const Duration(seconds: 15));

      final uid = credential.user!.uid;

      // Atualiza o schema da conta e inclui irmãos/perfis cadastrados depois
      // do primeiro acesso. Mantém compatibilidade se a Function estiver
      // temporariamente indisponível durante o rollout.
      try {
        await firebaseIdentityService.refreshAccount();
      } catch (_) {}

      // 2. Buscar dados do usuário no Firestore (sem backend, sem cold start)
      final userData = await firestoreService.getUserByFirebaseUid(uid);
      if (userData == null) {
        await FirebaseAuth.instance.signOut();
        if (!mounted) return;
        setState(() => _erro = _l.authErrUserNotFound);
        return;
      }

      // Extrai permissões (para professor/secretaria)
      final rawPerm = userData['permissoes'];
      var permissoes = rawPerm is Map
          ? Map<String, bool>.from(
              rawPerm.map((k, v) => MapEntry(k.toString(), v == true)),
            )
          : <String, bool>{};

      // Múltiplos perfis (grupo familiar de alunos)
      final rawPerfis = userData['perfis'];
      final perfisLista = rawPerfis is List
          ? rawPerfis.map((e) => Map<String, dynamic>.from(e as Map)).toList()
          : <Map<String, dynamic>>[];

      // Se há múltiplos perfis, mostrar seletor
      String usuarioId = userData['usuarioId'] as String? ?? uid;
      String perfilNome = userData['perfil'] as String? ?? 'Aluno';
      String? academiaId = userData['academiaId'] as String?;
      String nomeUsuario = userData['nome'] as String? ?? '';
      String colecao = userData['colecao'] as String? ?? 'usuarios';

      if (perfisLista.length > 1 && mounted) {
        // Já veio de um card "Sou aluno/responsável" ou "Sou uma academia" —
        // filtra os perfis compatíveis com esse contexto antes de perguntar.
        // Se sobrar só um, nem mostra o seletor; se sobrar mais de um (ex:
        // duas academias diferentes), mostra só os compatíveis, com badge.
        final candidatos = _perfisParaContexto(perfisLista);
        final selecionado = candidatos.length == 1
            ? candidatos.first
            : await _mostrarSeletorPerfil(candidatos);
        if (!mounted) return;
        if (selecionado != null) {
          usuarioId = selecionado['usuarioId'] as String? ?? usuarioId;
          nomeUsuario = selecionado['nome'] as String? ?? nomeUsuario;
          academiaId = selecionado['academiaId'] as String? ?? academiaId;
          // Perfil escolhido pode ser de um tipo diferente do vinculado ao
          // login (ex: Professor que também é Aluno em outra modalidade) —
          // sem isso o app continuava navegando/aplicando permissões do
          // perfil original, ignorando a escolha do usuário.
          final colecaoSel = selecionado['colecao'] as String? ?? 'usuarios';
          colecao = colecaoSel;
          perfilNome = selecionado['perfil_nome'] as String? ?? perfilNome;
          if (colecaoSel == 'funcionarios' && academiaId != null) {
            final func = await firestoreService.getFuncionario(
              academiaId,
              usuarioId,
            );
            final rawPermSel = func?['permissoes'];
            permissoes = rawPermSel is Map
                ? Map<String, bool>.from(
                    rawPermSel.map((k, v) => MapEntry(k.toString(), v == true)),
                  )
                : <String, bool>{};
          } else {
            permissoes = <String, bool>{};
          }
        }
      }

      // O bloqueio é avaliado no perfil efetivamente escolhido, nunca no
      // perfil primário da conta. Isso evita bloquear um Admin que também é
      // aluno e evita liberar um aluno bloqueado quando o primário é outro.
      if (perfilNome == 'Aluno' && academiaId != null) {
        final motivoBloqueio = await _validarAcessoAluno(academiaId, usuarioId);
        if (motivoBloqueio != null) {
          await FirebaseAuth.instance.signOut();
          if (!mounted) return;
          setState(() => _erro = motivoBloqueio);
          return;
        }
      }

      // 3. Salvar dados localmente
      await AuthStorage.save(
        uid,
        StoredUser(
          id: usuarioId,
          nome: nomeUsuario,
          email: userData['email'] as String? ?? credential.user?.email ?? '',
          perfil: perfilNome,
          academiaId: academiaId,
          colecao: colecao,
          permissoes: permissoes,
          perfis: perfisLista,
          mustChangePassword: userData['must_change_password'] == true,
        ),
      );

      if (!mounted) return;

      // PlanService é um singleton carregado uma única vez na splash screen —
      // sem isso, deslogar e logar em outra conta (ou outra academia) mantém
      // o status Pro/Gratuito da sessão anterior até o app reiniciar de
      // verdade, podendo mostrar "Gratuito" pra quem acabou de logar numa
      // conta Pro de verdade.
      await PlanService.instance.refresh();
      if (!mounted) return;

      // Registra o token de push (silencioso) para quem pode ver o financeiro,
      // para receber alertas de vencimento das Contas da Academia.
      if (perfilNome == 'Admin' || perfilNome == 'Secretaria') {
        PushService.init();
      }

      // Uma redefinição administrativa de senha bloqueia a navegação normal
      // até a pessoa trocar pela senha definitiva dela.
      if (userData['must_change_password'] == true) {
        context.go('/troca-senha-obrigatoria');
        return;
      }

      await _ofertarAtivarBiometria(_idCtrl.text.trim(), senha);
      if (!mounted) return;

      // 4. Navegar conforme perfil
      switch (perfilNome) {
        case 'Admin':
        case 'Secretaria':
          context.go('/admin/dashboard');
        case 'Professor':
          context.go('/professor/dashboard');
        case 'Aluno':
          context.go('/aluno/inicio');
        default:
          // Perfil vazio/inesperado: antes voltava pra entrada sem avisar
          // nada, parecendo que o login "não deu em nada" mesmo tendo
          // autenticado com sucesso. Agora mostra um erro de verdade.
          await FirebaseAuth.instance.signOut();
          if (!mounted) return;
          setState(() => _erro = _l.authErrUnknownProfile);
          return;
      }
    } on FirebaseAuthException catch (e) {
      if (!mounted) return;
      setState(() => _erro = _mensagemFirebase(e.code));
    } on FirebaseException catch (e) {
      if (!mounted) return;
      final code = e.code;
      if (code == 'unavailable' || code == 'failed-precondition') {
        setState(() => _erro = _l.authErrDbNotConfigured);
      } else if (code == 'permission-denied') {
        setState(() => _erro = _l.authErrNoPermission);
      } else {
        setState(() => _erro = _l.authErrFirebaseCode(code));
      }
    } on TimeoutException {
      if (!mounted) return;
      setState(() => _erro = _l.authErrTimeout);
    } catch (e) {
      if (!mounted) return;
      setState(() => _erro = _l.commonGenericError);
    } finally {
      _loadingTimer?.cancel();
      _loadingTimer = null;
      if (mounted) setState(() => _loading = false);
    }
  }

  static bool _ehPerfilStaff(Map<String, dynamic> p) {
    final nome = p['perfil_nome'] as String?;
    return nome == 'Admin' || nome == 'Secretaria' || nome == 'Professor';
  }

  /// Filtra os perfis compatíveis com o contexto escolhido na entrada do
  /// app ("Sou aluno/responsável" ou "Sou uma academia"). Se o filtro
  /// zerar a lista (conta sem nenhum perfil desse tipo), devolve a lista
  /// original em vez de travar o login.
  List<Map<String, dynamic>> _perfisParaContexto(
    List<Map<String, dynamic>> perfis,
  ) {
    final filtrados = _isAcademia
        ? perfis.where(_ehPerfilStaff).toList()
        : perfis.where((p) => !_ehPerfilStaff(p)).toList();
    return filtrados.isNotEmpty ? filtrados : perfis;
  }

  Future<Map<String, dynamic>?> _mostrarSeletorPerfil(
    List<Map<String, dynamic>> perfis,
  ) async {
    return showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      backgroundColor: context.c.surfaceContainer,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 36,
              height: 4,
              margin: const EdgeInsets.symmetric(vertical: 12),
              decoration: BoxDecoration(
                color: context.c.outline,
                borderRadius: BorderRadius.circular(2),
              ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 8),
              child: Row(
                children: [
                  Icon(Icons.group_rounded, color: context.c.primary, size: 22),
                  const SizedBox(width: 10),
                  Text(
                    _l.authWhichProfile,
                    style: TextStyle(
                      color: context.c.onSurface,
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
            ),
            const Divider(height: 1),
            for (final p in perfis)
              ListTile(
                leading: CircleAvatar(
                  radius: 18,
                  backgroundColor: context.c.primary,
                  child: Text(
                    (p['nome'] as String? ?? '')
                        .split(' ')
                        .take(2)
                        .map((w) => w.isNotEmpty ? w[0] : '')
                        .join()
                        .toUpperCase(),
                    style: const TextStyle(
                      color: Colors.white,
                      fontWeight: FontWeight.w800,
                      fontSize: 12,
                    ),
                  ),
                ),
                title: Text(
                  p['nome'] as String? ?? '',
                  style: TextStyle(
                    color: context.c.onSurface,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                subtitle: Container(
                  margin: const EdgeInsets.only(top: 4),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 2,
                  ),
                  decoration: BoxDecoration(
                    color: context.c.primary.withValues(alpha: 0.14),
                    borderRadius: BorderRadius.circular(6),
                  ),
                  child: Text(
                    (p['perfil_nome'] as String?) ?? 'Aluno',
                    style: TextStyle(
                      color: context.c.primary,
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                trailing: Icon(
                  Icons.arrow_forward_ios_rounded,
                  color: context.c.onSurfaceVariant,
                  size: 14,
                ),
                onTap: () => Navigator.of(ctx).pop(p),
              ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  String _mensagemFirebase(String code) {
    switch (code) {
      case 'user-not-found':
      case 'wrong-password':
      case 'invalid-credential':
        return _l.authErrWrongCredentials;
      case 'user-disabled':
        return _l.authErrAccountDisabled;
      case 'too-many-requests':
        return _l.authErrTooManyRequests;
      case 'network-request-failed':
        return _l.authErrNetwork;
      default:
        return _l.authErrGenericSignIn;
    }
  }

  @override
  void dispose() {
    _loadingTimer?.cancel();
    _idCtrl.dispose();
    _senhaCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isPhone = _mode == _InputMode.telefone;
    return Scaffold(
      backgroundColor: context.c.surface,
      body: SafeArea(
        child: Stack(
          children: [
            Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(28),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Center(
                      child: Image.asset(
                        'assets/logo_app.png',
                        width: 72,
                        height: 72,
                      ),
                    ),
                    const SizedBox(height: 14),
                    Text(
                      'SENSEI MANAGER',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        color: context.c.onSurface,
                        fontSize: 20,
                        fontWeight: FontWeight.w900,
                        letterSpacing: 3,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      _isAcademia
                          ? _l.authAccessAcademyPanel
                          : _l.authAccessStudentAccount,
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        color: context.c.onSurfaceVariant,
                        fontSize: 13,
                      ),
                    ),
                    const SizedBox(height: 40),
                    Text(
                      _l.authEmailOrPhone,
                      style: TextStyle(
                        color: context.c.onSurfaceVariant,
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 6),
                    TextField(
                      controller: _idCtrl,
                      onChanged: _onIdChanged,
                      keyboardType: TextInputType.emailAddress,
                      inputFormatters: [SmartPhoneOrEmailInputFormatter()],
                      style: TextStyle(
                        color: context.c.onSurface,
                        fontSize: 15,
                      ),
                      decoration: InputDecoration(
                        hintText: isPhone ? '(11) 99999-0000' : 'seu@email.com',
                        hintStyle: TextStyle(color: context.c.onSurfaceVariant),
                        prefixIcon: Icon(
                          _mode == _InputMode.telefone
                              ? Icons.phone_outlined
                              : _mode == _InputMode.email
                              ? Icons.mail_outline
                              : Icons.person_outline,
                          color: context.c.onSurfaceVariant,
                          size: 20,
                        ),
                        filled: true,
                        fillColor: context.c.surfaceContainer,
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 16,
                          vertical: 14,
                        ),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(12),
                          borderSide: BorderSide(color: context.c.outline),
                        ),
                        enabledBorder: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(12),
                          borderSide: BorderSide(color: context.c.outline),
                        ),
                        focusedBorder: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(12),
                          borderSide: BorderSide(color: context.c.primary),
                        ),
                      ),
                    ),
                    const SizedBox(height: 14),
                    Text(
                      _l.authPassword,
                      style: TextStyle(
                        color: context.c.onSurfaceVariant,
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 6),
                    TextField(
                      controller: _senhaCtrl,
                      obscureText: true,
                      style: TextStyle(
                        color: context.c.onSurface,
                        fontSize: 15,
                      ),
                      decoration: InputDecoration(
                        hintText: '••••••••',
                        hintStyle: TextStyle(color: context.c.onSurfaceVariant),
                        filled: true,
                        fillColor: context.c.surfaceContainer,
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 16,
                          vertical: 14,
                        ),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(12),
                          borderSide: BorderSide(color: context.c.outline),
                        ),
                        enabledBorder: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(12),
                          borderSide: BorderSide(color: context.c.outline),
                        ),
                        focusedBorder: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(12),
                          borderSide: BorderSide(color: context.c.primary),
                        ),
                      ),
                    ),
                    if (_erro != null) ...[
                      const SizedBox(height: 16),
                      Container(
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: context.sem.danger.withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: Text(
                          _erro!,
                          style: TextStyle(
                            color: context.sem.danger,
                            fontSize: 13,
                          ),
                        ),
                      ),
                    ],
                    const SizedBox(height: 24),
                    FilledButton(
                      onPressed: _loading ? null : _login,
                      style: FilledButton.styleFrom(
                        backgroundColor: context.c.primary,
                        padding: const EdgeInsets.symmetric(vertical: 16),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                      child: _loading
                          ? const SizedBox(
                              height: 18,
                              width: 18,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : Text(
                              _l.authSignIn,
                              style: TextStyle(
                                fontSize: 16,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                    ),
                    if (_loading) ...[
                      const SizedBox(height: 12),
                      AnimatedSwitcher(
                        duration: const Duration(milliseconds: 400),
                        transitionBuilder: (child, anim) => FadeTransition(
                          opacity: anim,
                          child: SlideTransition(
                            position: Tween(
                              begin: const Offset(0, 0.3),
                              end: Offset.zero,
                            ).animate(anim),
                            child: child,
                          ),
                        ),
                        child: Text(
                          _loadingMsgs[_loadingMsgIdx],
                          key: ValueKey(_loadingMsgIdx),
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            color: context.c.onSurfaceVariant,
                            fontSize: 12,
                          ),
                        ),
                      ),
                    ],
                    if (_biometriaDisponivel) ...[
                      const SizedBox(height: 12),
                      OutlinedButton.icon(
                        onPressed: _loading ? null : () => _tentarBiometria(),
                        icon: Icon(_iconeBiometria),
                        label: Text(_labelBiometria),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: context.c.primary,
                          side: BorderSide(color: context.c.primary),
                          padding: const EdgeInsets.symmetric(vertical: 14),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                        ),
                      ),
                    ],
                    // Botão "Acessando o app pela primeira vez" removido: com
                    // o fluxo novo, a academia sempre gera a senha temporária
                    // do aluno no cadastro — não existe mais "primeiro acesso"
                    // autoatendido sem essa senha.
                    const SizedBox(height: 16),
                    OutlinedButton(
                      onPressed: () => context.push(
                        '/esqueci-senha',
                        extra: {'contexto': widget.contexto},
                      ),
                      style: OutlinedButton.styleFrom(
                        foregroundColor: context.c.onSurfaceVariant,
                        side: BorderSide(color: context.c.outline),
                        padding: const EdgeInsets.symmetric(vertical: 14),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                      child: Text(
                        _l.authForgotPassword,
                        style: TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    // Criar uma academia é uma ação empresarial: some do fluxo
                    // de aluno/responsável, que nunca deveria ver essa opção.
                    if (_isAcademia) ...[
                      const SizedBox(height: 8),
                      OutlinedButton(
                        onPressed: () => context.push('/cadastrar'),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: context.c.primary,
                          side: BorderSide(
                            color: context.c.primary.withValues(alpha: 0.4),
                          ),
                          padding: const EdgeInsets.symmetric(vertical: 14),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                        ),
                        child: Text(
                          _l.authCreateAcademy,
                          style: TextStyle(
                            fontSize: 14,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
            Positioned(
              top: 10,
              right: 12,
              child: const PreLoginAppearanceBar(),
            ),
            if (widget.contexto != null)
              Positioned(
                top: 4,
                left: 4,
                child: IconButton(
                  onPressed: () => context.canPop()
                      ? context.pop()
                      : context.go('/boas-vindas'),
                  icon: Icon(Icons.arrow_back, color: context.c.onSurface),
                  tooltip: _l.commonBack,
                ),
              ),
          ],
        ),
      ),
    );
  }
}
