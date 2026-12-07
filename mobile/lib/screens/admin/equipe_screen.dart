import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import '../../core/ad_banner.dart';
import '../../core/auth_storage.dart';
import '../../core/theme/context_ext.dart';
import '../../core/drawer_helper.dart';
import '../../core/firestore_service.dart';
import '../../core/permissoes.dart';
import '../../core/phone_normalizer.dart';
import '../../core/senha_temporaria_modal.dart';

final _emailRegex = RegExp(r'^[\w\.\+\-]+@[\w\-]+(\.[\w\-]+)*\.[a-zA-Z]{2,}$');

class AdminEquipeScreen extends StatefulWidget {
  const AdminEquipeScreen({super.key});

  @override
  State<AdminEquipeScreen> createState() => _AdminEquipeScreenState();
}

class _AdminEquipeScreenState extends State<AdminEquipeScreen> {
  List<Map<String, dynamic>> _funcs = [];
  bool _loading = true;
  String? _erro;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _erro = null;
    });
    try {
      final user = await AuthStorage.getUser();
      final academiaId = user!.academiaId!;
      final list = await firestoreService.getFuncionarios(academiaId);
      if (mounted) setState(() => _funcs = list);
    } catch (e) {
      if (mounted) setState(() => _erro = context.l10n.stfLoadError);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _editarFuncionario(Map<String, dynamic> f) async {
    final callerUser = await AuthStorage.getUser();
    final podeRedefinirSenha =
        callerUser != null &&
        (callerUser.perfil == 'Admin' ||
            callerUser.temPermissao('acesso_redefinir_senha'));
    final funcTemAcessoAtivo =
        (f['firebaseUid'] as String?)?.isNotEmpty == true;
    final senhaTemp = (f['acesso_senha_temporaria'] as String?)?.trim() ?? '';
    final funcTemContato =
        (f['email'] as String?)?.trim().isNotEmpty == true ||
        (f['telefone'] as String?)?.trim().isNotEmpty == true;

    final nomeCtrl = TextEditingController(text: f['nome'] as String? ?? '');
    final cargoCtrl = TextEditingController(text: f['cargo'] as String? ?? '');
    final emailCtrl = TextEditingController(text: f['email'] as String? ?? '');
    final telCtrl = TextEditingController(text: f['telefone'] as String? ?? '');
    String perfil = f['perfil'] as String? ?? 'Professor';

    // Carrega permissões existentes ou defaults do perfil
    final rawPerm = f['permissoes'] as Map<String, dynamic>? ?? {};
    Map<String, bool> permissoes = rawPerm.isNotEmpty
        ? rawPerm.map((k, v) => MapEntry(k, v == true))
        : permissoesParaPerfil(perfil);

    final formKey = GlobalKey<FormState>();

    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: context.c.surfaceContainer,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSt) => Padding(
          padding: EdgeInsets.only(
            bottom: MediaQuery.of(ctx).viewInsets.bottom,
          ),
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 20, 20, 32),
            child: Form(
              key: formKey,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Text(
                        context.l10n.stfEditMember,
                        style: TextStyle(
                          color: context.c.onSurface,
                          fontSize: 18,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const Spacer(),
                      IconButton(
                        onPressed: () {
                          // Tira o foco antes de fechar: se o usuário selecionou/copiou
                          // texto num campo, a barra de seleção (Overlay) ainda ativa
                          // entra em conflito com o fechamento do modal e derruba o app
                          // com um erro interno do Flutter (_dependents.isEmpty).
                          FocusScope.of(ctx).unfocus();
                          Navigator.of(ctx).pop();
                        },
                        icon: Icon(
                          Icons.close,
                          color: context.c.onSurfaceVariant,
                        ),
                      ),
                    ],
                  ),
                  const Divider(height: 20),
                  // Nome
                  TextFormField(
                    controller: nomeCtrl,
                    style: TextStyle(color: context.c.onSurface),
                    decoration: InputDecoration(
                      labelText: context.l10n.sdName,
                      labelStyle: TextStyle(color: context.c.onSurfaceVariant),
                      filled: true,
                      fillColor: context.c.surface,
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                        borderSide: BorderSide(color: context.c.outline),
                      ),
                      focusedBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                        borderSide: BorderSide(color: context.c.primary),
                      ),
                    ),
                    validator: (v) => (v == null || v.trim().isEmpty)
                        ? context.l10n.commonRequiredField
                        : null,
                  ),
                  const SizedBox(height: 12),
                  // E-mail
                  TextFormField(
                    controller: emailCtrl,
                    keyboardType: TextInputType.emailAddress,
                    style: TextStyle(color: context.c.onSurface),
                    decoration: InputDecoration(
                      labelText: context.l10n.sdEmail,
                      labelStyle: TextStyle(color: context.c.onSurfaceVariant),
                      filled: true,
                      fillColor: context.c.surface,
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                        borderSide: BorderSide(color: context.c.outline),
                      ),
                      focusedBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                        borderSide: BorderSide(color: context.c.primary),
                      ),
                    ),
                    validator: (v) =>
                        (v != null &&
                            v.trim().isNotEmpty &&
                            !_emailRegex.hasMatch(v.trim()))
                        ? 'E-mail inválido'
                        : null,
                  ),
                  const SizedBox(height: 12),
                  // Telefone
                  TextFormField(
                    controller: telCtrl,
                    keyboardType: TextInputType.phone,
                    style: TextStyle(color: context.c.onSurface),
                    decoration: InputDecoration(
                      labelText: context.l10n.sdPhone,
                      labelStyle: TextStyle(color: context.c.onSurfaceVariant),
                      filled: true,
                      fillColor: context.c.surface,
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                        borderSide: BorderSide(color: context.c.outline),
                      ),
                      focusedBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                        borderSide: BorderSide(color: context.c.primary),
                      ),
                    ),
                    validator: (v) {
                      final digits = (v ?? '').replaceAll(RegExp(r'\D'), '');
                      if (digits.isNotEmpty &&
                          digits.length < 10 &&
                          PhoneNormalizer.digits(v) == null) {
                        return context.l10n.sdPhoneInvalid;
                      }
                      return null;
                    },
                  ),
                  if (funcTemAcessoAtivo) ...[
                    const SizedBox(height: 10),
                    Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: context.sem.warning.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Icon(
                            Icons.info_outline_rounded,
                            color: context.sem.warning,
                            size: 16,
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              context.l10n.stfActiveAccessWarning,
                              style: TextStyle(
                                color: context.c.onSurfaceVariant,
                                fontSize: 11.5,
                                height: 1.3,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(height: 12),
                  // Cargo
                  TextFormField(
                    controller: cargoCtrl,
                    style: TextStyle(color: context.c.onSurface),
                    decoration: InputDecoration(
                      labelText: context.l10n.stfRoleOptional,
                      labelStyle: TextStyle(color: context.c.onSurfaceVariant),
                      filled: true,
                      fillColor: context.c.surface,
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                        borderSide: BorderSide(color: context.c.outline),
                      ),
                      focusedBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                        borderSide: BorderSide(color: context.c.primary),
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                  // Perfil
                  Text(
                    context.l10n.stfProfile,
                    style: TextStyle(
                      color: context.c.onSurfaceVariant,
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 6),
                  GestureDetector(
                    onTap: () async {
                      final sel = await showDialog<String>(
                        context: ctx,
                        builder: (dCtx) => SimpleDialog(
                          backgroundColor: context.c.surfaceContainer,
                          title: Text(
                            context.l10n.stfProfile,
                            style: TextStyle(
                              color: context.c.onSurface,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          children: ['Professor', 'Secretaria', 'Admin']
                              .map(
                                (p) => SimpleDialogOption(
                                  onPressed: () => Navigator.of(dCtx).pop(p),
                                  child: Padding(
                                    padding: const EdgeInsets.symmetric(
                                      vertical: 4,
                                    ),
                                    child: Text(
                                      p,
                                      style: TextStyle(
                                        color: context.c.onSurface,
                                        fontSize: 15,
                                      ),
                                    ),
                                  ),
                                ),
                              )
                              .toList(),
                        ),
                      );
                      if (sel != null)
                        setSt(() {
                          perfil = sel;
                          permissoes = permissoesParaPerfil(sel);
                        });
                    },
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 14,
                        vertical: 14,
                      ),
                      decoration: BoxDecoration(
                        color: context.c.surface,
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: context.c.outline),
                      ),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              perfil,
                              style: TextStyle(
                                color: context.c.onSurface,
                                fontSize: 14,
                              ),
                            ),
                          ),
                          Icon(
                            Icons.expand_more_rounded,
                            color: context.c.onSurfaceVariant,
                            size: 20,
                          ),
                        ],
                      ),
                    ),
                  ),
                  if (podeRedefinirSenha && senhaTemp.isNotEmpty) ...[
                    const SizedBox(height: 16),
                    SenhaTemporariaBox(
                      senha: senhaTemp,
                      nome: f['nome'] as String? ?? 'este membro',
                    ),
                  ],
                  if (podeRedefinirSenha &&
                      (funcTemAcessoAtivo || senhaTemp.isNotEmpty)) ...[
                    SizedBox(height: senhaTemp.isNotEmpty ? 8 : 16),
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton.icon(
                        onPressed: () async {
                          final academiaId = callerUser.academiaId;
                          if (academiaId == null) return;
                          await confirmarRedefinicaoSenha(
                            ctx,
                            academiaId: academiaId,
                            colecao: 'funcionarios',
                            usuarioId: f['id'] as String,
                            nome: f['nome'] as String? ?? 'este membro',
                          );
                          if (mounted) {
                            _load();
                          }
                        },
                        style: OutlinedButton.styleFrom(
                          foregroundColor: context.sem.warning,
                          side: BorderSide(
                            color: context.sem.warning.withValues(alpha: 0.4),
                          ),
                          padding: const EdgeInsets.symmetric(vertical: 12),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(10),
                          ),
                        ),
                        icon: Icon(Icons.vpn_key_rounded, size: 18),
                        label: Text(context.l10n.sdResetPassword),
                      ),
                    ),
                  ] else if (podeRedefinirSenha &&
                      !funcTemAcessoAtivo &&
                      funcTemContato) ...[
                    const SizedBox(height: 16),
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton.icon(
                        onPressed: () async {
                          final academiaId = callerUser.academiaId;
                          if (academiaId == null) return;
                          final ok = await provisionarAcessoApp(
                            ctx,
                            academiaId: academiaId,
                            colecao: 'funcionarios',
                            usuarioId: f['id'] as String,
                            nome: f['nome'] as String? ?? 'este membro',
                            motivo: 'provisao_edicao',
                          );
                          if (ok && mounted) {
                            _load();
                          }
                        },
                        style: OutlinedButton.styleFrom(
                          foregroundColor: context.c.primary,
                          side: BorderSide(
                            color: context.c.primary.withValues(alpha: 0.4),
                          ),
                          padding: const EdgeInsets.symmetric(vertical: 12),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(10),
                          ),
                        ),
                        icon: Icon(Icons.vpn_key_rounded, size: 18),
                        label: Text(context.l10n.sdGenerateAccess),
                      ),
                    ),
                  ],
                  // Permissões (somente professor / secretaria)
                  if (perfil != 'Admin') ...[
                    const SizedBox(height: 20),
                    Text(
                      'PERMISSÕES',
                      style: TextStyle(
                        color: context.c.onSurfaceVariant,
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 0.5,
                      ),
                    ),
                    const SizedBox(height: 10),
                    _buildPermissoesGrupo(
                      context.l10n.stfScreens,
                      kPermissoesInfo.keys
                          .where((k) => k.startsWith('tela_'))
                          .toList(),
                      permissoes,
                      setSt,
                    ),
                    const SizedBox(height: 10),
                    _buildPermissoesGrupo(
                      context.l10n.stfActions,
                      kPermissoesInfo.keys
                          .where((k) => k.startsWith('acao_'))
                          .toList(),
                      permissoes,
                      setSt,
                    ),
                    const SizedBox(height: 10),
                    _buildPermissoesGrupo(
                      context.l10n.stfAdvancedAccess,
                      kPermissoesInfo.keys
                          .where((k) => k.startsWith('acesso_'))
                          .toList(),
                      permissoes,
                      setSt,
                    ),
                  ],
                  const SizedBox(height: 24),
                  SizedBox(
                    width: double.infinity,
                    height: 50,
                    child: ElevatedButton(
                      onPressed: () async {
                        if (!formKey.currentState!.validate()) return;
                        // Lê os valores dos controllers ANTES de fechar o modal:
                        // fechar dispara o dispose() dos controllers em
                        // _editarFuncionario, e ler `.text` depois disso é uma
                        // condição de corrida (controller usado após dispose,
                        // que derruba o app com um erro interno do Flutter).
                        final nomeVal = nomeCtrl.text.trim();
                        final cargoVal = cargoCtrl.text.trim();
                        final emailVal = emailCtrl.text.trim();
                        final telVal = telCtrl.text.trim();
                        final telDigits =
                            PhoneNormalizer.digits(telVal) ??
                            telVal.replaceAll(RegExp(r'\D'), '');
                        FocusScope.of(ctx).unfocus();
                        Navigator.of(ctx).pop();
                        try {
                          final user = await AuthStorage.getUser();
                          final academiaId = user!.academiaId!;
                          await firestoreService.updateFuncionario(
                            academiaId,
                            f['id'] as String,
                            {
                              'nome': nomeVal,
                              'cargo': cargoVal.isEmpty ? null : cargoVal,
                              'email': emailVal.isEmpty
                                  ? null
                                  : emailVal.toLowerCase(),
                              'telefone': telVal,
                              if (telDigits.isNotEmpty)
                                'telefone_digits': telDigits,
                              'perfil': perfil,
                              'perfil_nome': perfil,
                              'permissoes': perfil == 'Admin'
                                  ? <String, bool>{}
                                  : permissoes,
                            },
                          );
                          // Membro ainda sem conta que passou a ter
                          // telefone/e-mail: provisiona a senha temporária.
                          if (mounted &&
                              !funcTemAcessoAtivo &&
                              (emailVal.isNotEmpty || telDigits.isNotEmpty)) {
                            await provisionarAcessoApp(
                              context,
                              academiaId: academiaId,
                              colecao: 'funcionarios',
                              usuarioId: f['id'] as String,
                              nome: nomeVal,
                              motivo: 'provisao_edicao',
                            );
                          }
                          await _load();
                          if (mounted) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(context.l10n.stfMemberUpdated),
                                backgroundColor: context.sem.success,
                                behavior: SnackBarBehavior.floating,
                              ),
                            );
                          }
                        } catch (_) {
                          if (mounted) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(context.l10n.stfUpdateError),
                                backgroundColor: context.sem.danger,
                                behavior: SnackBarBehavior.floating,
                              ),
                            );
                          }
                        }
                      },
                      style: ElevatedButton.styleFrom(
                        backgroundColor: context.c.primary,
                        foregroundColor: Colors.white,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                      child: Text(
                        context.l10n.sdSaveChanges,
                        style: TextStyle(
                          fontWeight: FontWeight.w700,
                          fontSize: 15,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 8),
                  Center(
                    child: TextButton.icon(
                      onPressed: () {
                        FocusScope.of(ctx).unfocus();
                        Navigator.of(ctx).pop();
                        _remover(
                          f['id'] as String? ?? '',
                          f['nome'] as String? ?? '',
                        );
                      },
                      icon: Icon(
                        Icons.delete_outline_rounded,
                        color: context.sem.danger,
                        size: 18,
                      ),
                      label: Text(
                        context.l10n.stfRemoveFromTeam,
                        style: TextStyle(
                          color: context.sem.danger,
                          fontSize: 13,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );

    // NÃO faz dispose aqui: `await showModalBottomSheet` resolve assim que o
    // modal é fechado (pop), mas o widget continua montado e desenhando
    // frames durante a animação de saída (~250ms). Destruir os controllers
    // nesse meio tempo derruba o app ("TextEditingController usado após
    // dispose"). Como esses controllers são locais e não retêm listeners
    // depois que o TextField correspondente é desmontado, deixar sem dispose
    // aqui é seguro (nenhum vazamento relevante).
  }

  Widget _buildPermissoesGrupo(
    String titulo,
    List<String> chaves,
    Map<String, bool> perm,
    StateSetter setSt,
  ) {
    return Container(
      decoration: BoxDecoration(
        color: context.c.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: context.c.outline),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 4),
            child: Text(
              titulo,
              style: TextStyle(
                color: context.c.onSurfaceVariant,
                fontSize: 11,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
          for (int i = 0; i < chaves.length; i++) ...[
            if (i > 0) Divider(height: 1, color: context.c.outline, indent: 14),
            SwitchListTile(
              value: perm[chaves[i]] ?? false,
              onChanged: (v) => setSt(() => perm[chaves[i]] = v),
              activeColor: context.c.primary,
              title: Text(
                kPermissoesInfo[chaves[i]]!.$1,
                style: TextStyle(
                  color: context.c.onSurface,
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                ),
              ),
              subtitle: Text(
                kPermissoesInfo[chaves[i]]!.$2,
                style: TextStyle(
                  color: context.c.onSurfaceVariant,
                  fontSize: 11,
                ),
              ),
              contentPadding: const EdgeInsets.symmetric(
                horizontal: 14,
                vertical: 0,
              ),
              dense: true,
            ),
          ],
        ],
      ),
    );
  }

  Future<void> _remover(String id, String nome) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: context.c.surfaceContainer,
        title: Text(
          context.l10n.commonRemove,
          style: TextStyle(color: context.c.onSurface),
        ),
        content: Text(
          context.l10n.stfRemoveConfirm(nome),
          style: TextStyle(color: context.c.onSurfaceVariant),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(
              context.l10n.commonCancel,
              style: TextStyle(color: context.c.onSurfaceVariant),
            ),
          ),
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(
              context.l10n.commonRemove,
              style: TextStyle(color: context.sem.danger),
            ),
          ),
        ],
      ),
    );
    if (ok != true) return;
    try {
      final user = await AuthStorage.getUser();
      final academiaId = user!.academiaId!;
      await firestoreService.deleteFuncionario(academiaId, id);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(context.l10n.stfMemberRemoved),
            backgroundColor: context.sem.success,
            behavior: SnackBarBehavior.floating,
          ),
        );
        await _load();
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(context.l10n.stfRemoveError),
            backgroundColor: context.sem.danger,
            behavior: SnackBarBehavior.floating,
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: context.c.surface,
      floatingActionButton: FloatingActionButton(
        onPressed: () async {
          await context.push('/admin/equipe/novo');
          _load();
        },
        backgroundColor: context.c.primary,
        child: Icon(Icons.person_add, color: Colors.white),
      ),
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 20, 16, 16),
              child: Row(
                children: [
                  Text(
                    context.l10n.navStaff,
                    style: TextStyle(
                      color: context.c.onSurface,
                      fontSize: 22,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const Spacer(),
                  GestureDetector(
                    onTap: openAppDrawer,
                    child: Icon(
                      Icons.menu_rounded,
                      color: context.c.onSurface,
                      size: 26,
                    ),
                  ),
                ],
              ),
            ),
            Expanded(
              child: _loading
                  ? Center(
                      child: CircularProgressIndicator(
                        color: context.c.primary,
                      ),
                    )
                  : _erro != null
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              _erro!,
                              style: TextStyle(
                                color: context.sem.danger,
                                fontSize: 13,
                              ),
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: 12),
                            TextButton(
                              onPressed: _load,
                              child: Text(
                                context.l10n.commonRetry,
                                style: TextStyle(color: context.c.primary),
                              ),
                            ),
                          ],
                        ),
                      ),
                    )
                  : _funcs.isEmpty
                  ? Center(
                      child: Text(
                        context.l10n.stfEmpty,
                        style: TextStyle(color: context.c.onSurfaceVariant),
                      ),
                    )
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView.builder(
                        padding: const EdgeInsets.symmetric(horizontal: 16),
                        itemCount: _funcs.length,
                        itemBuilder: (_, i) {
                          final f = _funcs[i];
                          final nome = f['nome'] as String? ?? '';
                          final initials = nome
                              .trim()
                              .split(RegExp(r'\s+'))
                              .take(2)
                              .map((w) => w.isNotEmpty ? w[0] : '')
                              .join()
                              .toUpperCase();
                          return GestureDetector(
                            onTap: () => _editarFuncionario(f),
                            child: Container(
                              margin: const EdgeInsets.only(bottom: 8),
                              padding: const EdgeInsets.all(14),
                              decoration: BoxDecoration(
                                color: context.c.surfaceContainer,
                                borderRadius: BorderRadius.circular(14),
                                border: Border.all(color: context.c.outline),
                              ),
                              child: Row(
                                children: [
                                  CircleAvatar(
                                    radius: 22,
                                    backgroundColor: context.c.primary,
                                    child: Text(
                                      initials.isEmpty ? '?' : initials,
                                      style: const TextStyle(
                                        color: Colors.white,
                                        fontWeight: FontWeight.w800,
                                      ),
                                    ),
                                  ),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          f['nome'] ?? '',
                                          style: TextStyle(
                                            color: context.c.onSurface,
                                            fontSize: 14,
                                            fontWeight: FontWeight.w700,
                                          ),
                                        ),
                                        Text(
                                          [f['perfil'], f['cargo']]
                                              .where(
                                                (s) => s != null && s != '',
                                              )
                                              .join(' · '),
                                          style: TextStyle(
                                            color: context.c.onSurfaceVariant,
                                            fontSize: 12,
                                          ),
                                        ),
                                        if (f['email'] != null &&
                                            (f['email'] as String).isNotEmpty)
                                          Text(
                                            f['email'],
                                            style: TextStyle(
                                              color: context.c.onSurfaceVariant,
                                              fontSize: 12,
                                            ),
                                          ),
                                      ],
                                    ),
                                  ),
                                  Icon(
                                    Icons.chevron_right_rounded,
                                    color: context.c.onSurfaceVariant,
                                    size: 20,
                                  ),
                                ],
                              ),
                            ),
                          );
                        },
                      ),
                    ),
            ),
            const AdBannerWidget(),
          ],
        ),
      ),
    );
  }
}
