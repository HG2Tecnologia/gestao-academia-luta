import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/acesso_service.dart';
import '../core/auth_storage.dart';
import '../core/paywall_modal.dart';
import '../core/perfil_switch.dart';
import '../core/plan_service.dart';
import '../core/tab_refresh.dart';
import '../core/theme/context_ext.dart';
import 'admin/configuracoes_screen.dart' show BotaoExcluirContaAcademia;

const _whatsappSuporte = 'https://wa.me/5521991639889';

/// Tela de quem passou do teste sem assinar. Equipe vê os planos; aluno só é
/// avisado. Todos conseguem sair, trocar de perfil e excluir a conta.
class AcessoBloqueadoScreen extends StatefulWidget {
  const AcessoBloqueadoScreen({super.key});

  @override
  State<AcessoBloqueadoScreen> createState() => _AcessoBloqueadoScreenState();
}

class _AcessoBloqueadoScreenState extends State<AcessoBloqueadoScreen> {
  StoredUser? _user;
  bool _ocupado = false;

  @override
  void initState() {
    super.initState();
    _carregarUsuario();
    // Trocar para outro perfil também bloqueado reaproveita esta tela.
    perfilTrocadoNotifier.addListener(_carregarUsuario);
  }

  @override
  void dispose() {
    perfilTrocadoNotifier.removeListener(_carregarUsuario);
    super.dispose();
  }

  Future<void> _carregarUsuario() async {
    final user = await AuthStorage.getUser();
    if (mounted) setState(() => _user = user);
  }

  bool get _ehAluno => _user?.perfil == 'Aluno';

  String get _inicio => switch (_user?.perfil) {
    'Admin' || 'Secretaria' => '/admin/dashboard',
    'Professor' => '/professor/dashboard',
    'Aluno' => '/aluno/inicio',
    _ => '/boas-vindas',
  };

  void _avisar(String mensagem) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(mensagem), behavior: SnackBarBehavior.floating),
    );
  }

  Future<void> _verificar() async {
    setState(() => _ocupado = true);
    AcessoService.instance.invalidar();
    final bloqueado = await AcessoService.instance.bloqueado();
    if (!bloqueado) await PlanService.instance.refresh();
    if (!mounted) return;
    setState(() => _ocupado = false);
    if (bloqueado) {
      _avisar(context.l10n.abStillBlocked);
    } else {
      context.go(_inicio);
    }
  }

  Future<void> _verPlanos() async {
    final assinou = await mostrarPaywall(context);
    if (assinou && mounted) await _verificar();
  }

  Future<void> _sair() async {
    try {
      await FirebaseAuth.instance.signOut();
    } catch (_) {}
    await AuthStorage.clear();
    PlanService.instance.reset();
    AcessoService.instance.invalidar();
    if (mounted) context.go('/boas-vindas');
  }

  /// Quem não é administrador apaga só o próprio login.
  Future<void> _excluirLogin() async {
    final l = context.l10n;
    final confirma = await showDialog<bool>(
      context: context,
      builder: (dialogCtx) => AlertDialog(
        title: Text(l.cfgDeleteAccountTitle),
        content: Text(l.cfgDeleteAccountBody),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogCtx, false),
            child: Text(l.commonCancel),
          ),
          TextButton(
            onPressed: () => Navigator.pop(dialogCtx, true),
            child: Text(
              l.commonDelete,
              style: TextStyle(color: context.sem.danger),
            ),
          ),
        ],
      ),
    );
    if (confirma != true || !mounted) return;
    try {
      await FirebaseAuth.instance.currentUser?.delete();
      await AuthStorage.clear();
      PlanService.instance.reset();
      AcessoService.instance.invalidar();
      if (mounted) context.go('/boas-vindas');
    } catch (_) {
      if (mounted) _avisar(l.cfgDeleteAccountError);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final user = _user;
    return Scaffold(
      backgroundColor: context.c.surface,
      body: SafeArea(
        child: user == null
            ? Center(
                child: CircularProgressIndicator(color: context.c.primary),
              )
            : Center(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(24),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 420),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Icon(
                          Icons.lock_outline_rounded,
                          size: 56,
                          color: context.c.primary,
                        ),
                        const SizedBox(height: 16),
                        Text(
                          _ehAluno ? l.abStudentTitle : l.abStaffTitle,
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            color: context.c.onSurface,
                            fontSize: 22,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 10),
                        Text(
                          _ehAluno ? l.abStudentBody : l.abStaffBody,
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            color: context.c.onSurfaceVariant,
                            height: 1.4,
                          ),
                        ),
                        const SizedBox(height: 28),
                        if (!_ehAluno) ...[
                          FilledButton(
                            onPressed: _ocupado ? null : _verPlanos,
                            child: Text(l.abSeePlans),
                          ),
                          const SizedBox(height: 8),
                        ],
                        OutlinedButton(
                          onPressed: _ocupado ? null : _verificar,
                          child: Text(l.abCheckAgain),
                        ),
                        if (user.perfis.length > 1) ...[
                          const SizedBox(height: 8),
                          OutlinedButton(
                            onPressed: () => mostrarTrocarPerfil(context),
                            child: Text(l.psTitle),
                          ),
                        ],
                        if (!_ehAluno) ...[
                          const SizedBox(height: 8),
                          TextButton(
                            onPressed: () => launchUrl(
                              Uri.parse(_whatsappSuporte),
                              mode: LaunchMode.externalApplication,
                            ),
                            child: Text(l.abSupport),
                          ),
                        ],
                        const SizedBox(height: 16),
                        TextButton(
                          onPressed: _sair,
                          child: Text(l.cfgLogoutBtn),
                        ),
                        if (user.perfil == 'Admin')
                          const BotaoExcluirContaAcademia()
                        else
                          TextButton(
                            onPressed: _excluirLogin,
                            child: Text(
                              l.cfgDeleteAccountBtn,
                              style: TextStyle(color: context.sem.danger),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
              ),
      ),
    );
  }
}
