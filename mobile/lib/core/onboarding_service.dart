import 'dart:convert';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'theme/context_ext.dart';

/// Tutorial dinâmico de primeiro uso, alimentado pelo Firestore (coleção
/// `onboarding_passos`), com um conjunto de passos próprio por perfil —
/// substitui a ausência total de onboarding do app hoje (a única coisa que
/// existia era a tela de criar senha, não um tutorial de verdade).
enum OnboardingPerfil { admin, secretaria, professor, aluno }

OnboardingPerfil? onboardingPerfilForRole(String? perfilRaw) {
  switch (perfilRaw) {
    case 'Admin':
      return OnboardingPerfil.admin;
    case 'Secretaria':
      return OnboardingPerfil.secretaria;
    case 'Professor':
      return OnboardingPerfil.professor;
    case 'Aluno':
      return OnboardingPerfil.aluno;
    default:
      return null;
  }
}

String _chavePerfil(OnboardingPerfil perfil) => switch (perfil) {
      OnboardingPerfil.admin => 'admin',
      OnboardingPerfil.secretaria => 'secretaria',
      OnboardingPerfil.professor => 'professor',
      OnboardingPerfil.aluno => 'aluno',
    };

const _iconesOnboarding = <String, IconData>{
  'alunos': Icons.groups_rounded,
  'turmas': Icons.event_rounded,
  'financeiro': Icons.payments_rounded,
  'chamada': Icons.camera_alt_rounded,
  'graduacao': Icons.military_tech_rounded,
  'horarios': Icons.schedule_rounded,
  'ranking': Icons.leaderboard_rounded,
  'contrato': Icons.description_rounded,
  'faq': Icons.help_rounded,
  'boas-vindas': Icons.waving_hand_rounded,
};

IconData _resolverIcone(String? chave) =>
    _iconesOnboarding[chave] ?? Icons.auto_awesome_rounded;

class OnboardingPasso {
  final String id;
  final DateTime atualizadoEm;
  final IconData icone;
  final String titulo;
  final String texto;
  final String? rota;
  final String botaoLabel;

  const OnboardingPasso({
    required this.id,
    required this.atualizadoEm,
    required this.icone,
    required this.titulo,
    required this.texto,
    required this.botaoLabel,
    this.rota,
  });

  static OnboardingPasso? fromDoc(
    QueryDocumentSnapshot<Map<String, dynamic>> doc,
  ) {
    final d = doc.data();
    final ts = d['atualizado_em'];
    final atualizadoEm = ts is Timestamp ? ts.toDate() : null;
    if (atualizadoEm == null) return null;
    final rota = (d['rota'] as String?)?.trim();
    return OnboardingPasso(
      id: doc.id,
      atualizadoEm: atualizadoEm,
      icone: _resolverIcone(d['icone'] as String?),
      titulo: d['titulo'] as String? ?? '',
      texto: d['texto'] as String? ?? '',
      rota: rota?.isNotEmpty == true ? rota : null,
      botaoLabel:
          (d['botao_label'] as String?)?.trim().isNotEmpty == true
              ? (d['botao_label'] as String).trim()
              : (rota?.isNotEmpty == true ? 'Ver' : 'Entendi'),
    );
  }
}

abstract final class OnboardingService {
  static const _prefKey = 'onboarding_perfil_concluido_v1';

  static Future<Map<String, String>> _lerConcluidos() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_prefKey);
      if (raw == null) return {};
      final decoded = jsonDecode(raw) as Map<String, dynamic>;
      return decoded.map((k, v) => MapEntry(k, v.toString()));
    } catch (_) {
      return {};
    }
  }

  static Future<void> _marcarConcluido(
    OnboardingPerfil perfil,
    DateTime versao,
  ) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final concluidos = await _lerConcluidos();
      concluidos[_chavePerfil(perfil)] = versao.toIso8601String();
      await prefs.setString(_prefKey, jsonEncode(concluidos));
    } catch (_) {
      // Pior caso: o tutorial aparece de novo na próxima vez — não é crítico.
    }
  }

  static Future<List<OnboardingPasso>> _buscarPassos(
    OnboardingPerfil perfil,
  ) async {
    final snap = await FirebaseFirestore.instance
        .collection('onboarding_passos')
        .where('perfil', isEqualTo: _chavePerfil(perfil))
        .where('ativo', isEqualTo: true)
        .get();
    final passos = snap.docs.map(OnboardingPasso.fromDoc).whereType<OnboardingPasso>().toList();
    passos.sort((a, b) => a.atualizadoEm.compareTo(b.atualizadoEm));
    return passos;
  }

  static Future<void> _mostrar(
    BuildContext context,
    OnboardingPerfil perfil,
    List<OnboardingPasso> passos,
  ) async {
    if (passos.isEmpty || !context.mounted) return;
    final versao = passos
        .map((p) => p.atualizadoEm)
        .reduce((a, b) => a.isAfter(b) ? a : b);
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      useSafeArea: false,
      builder: (_) => _OnboardingFlow(
        passos: passos,
        rootContext: context,
        onFechar: () => _marcarConcluido(perfil, versao),
      ),
    );
  }

  /// Chamado no `initState` dos shells. Mostra o tutorial se o perfil logado
  /// nunca viu (ou se algum passo foi editado/adicionado depois da última vez).
  static Future<void> checkAndShow(
    BuildContext context, {
    required String? perfilRaw,
  }) async {
    try {
      final perfil = onboardingPerfilForRole(perfilRaw);
      if (perfil == null) return;
      final passos = await _buscarPassos(perfil);
      if (passos.isEmpty || !context.mounted) return;

      final concluidos = await _lerConcluidos();
      final maisRecente = passos
          .map((p) => p.atualizadoEm)
          .reduce((a, b) => a.isAfter(b) ? a : b);
      final jaVisto = concluidos[_chavePerfil(perfil)] ==
          maisRecente.toIso8601String();
      if (jaVisto || !context.mounted) return;

      await _mostrar(context, perfil, passos);
    } catch (_) {
      // Nunca bloqueia o uso do app.
    }
  }

  /// Usado pelo botão "Ver tutorial novamente" — ignora o que já foi visto.
  static Future<void> mostrarAgora(
    BuildContext context, {
    required String? perfilRaw,
  }) async {
    final perfil = onboardingPerfilForRole(perfilRaw);
    if (perfil == null) return;
    final passos = await _buscarPassos(perfil);
    if (!context.mounted) return;
    if (passos.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Tutorial ainda não disponível.')),
      );
      return;
    }
    await _mostrar(context, perfil, passos);
  }
}

/// Tile reutilizável pra abrir "Como usar o app" manualmente (Perfil), pros
/// perfis cujo `perfilRaw` é fixo (Professor, Aluno) — Admin/Secretaria usam
/// o próprio `_NavRow` de `configuracoes_screen.dart` porque o perfil ali
/// precisa ser lido do `AuthStorage` na hora do toque.
class OnboardingMenuTile extends StatelessWidget {
  const OnboardingMenuTile({super.key, required this.perfilRaw});

  final String perfilRaw;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: context.c.surfaceContainerHigh,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: () => OnboardingService.mostrarAgora(context, perfilRaw: perfilRaw),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
          child: Row(
            children: [
              Icon(
                Icons.school_rounded,
                size: 20,
                color: context.sem.goldOnSurface,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  'Como usar o app',
                  style: TextStyle(
                    color: context.c.onSurface,
                    fontSize: 15,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              Icon(
                Icons.chevron_right_rounded,
                size: 20,
                color: context.c.onSurfaceVariant,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _OnboardingFlow extends StatefulWidget {
  const _OnboardingFlow({
    required this.passos,
    required this.rootContext,
    required this.onFechar,
  });

  final List<OnboardingPasso> passos;
  final BuildContext rootContext;
  final Future<void> Function() onFechar;

  @override
  State<_OnboardingFlow> createState() => _OnboardingFlowState();
}

class _OnboardingFlowState extends State<_OnboardingFlow> {
  final _controller = PageController();
  int _indice = 0;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _fechar() async {
    await widget.onFechar();
    if (mounted) Navigator.of(context).maybePop();
  }

  Future<void> _avancar() async {
    final ultimo = _indice == widget.passos.length - 1;
    if (ultimo) {
      final passo = widget.passos[_indice];
      await _fechar();
      if (passo.rota != null && widget.rootContext.mounted) {
        widget.rootContext.push(passo.rota!);
      }
      return;
    }
    final passo = widget.passos[_indice];
    if (passo.rota != null) {
      await _fechar();
      if (widget.rootContext.mounted) widget.rootContext.push(passo.rota!);
      return;
    }
    _controller.nextPage(
      duration: const Duration(milliseconds: 280),
      curve: Curves.easeOutCubic,
    );
  }

  @override
  Widget build(BuildContext context) {
    final media = MediaQuery.of(context);
    return Dialog.fullscreen(
      backgroundColor: context.c.surface,
      child: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 8, 16, 0),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(
                    onPressed: _fechar,
                    child: Text(
                      'Pular',
                      style: TextStyle(color: context.c.onSurfaceVariant),
                    ),
                  ),
                ],
              ),
            ),
            Expanded(
              child: PageView.builder(
                controller: _controller,
                itemCount: widget.passos.length,
                onPageChanged: (i) => setState(() => _indice = i),
                itemBuilder: (_, i) {
                  final passo = widget.passos[i];
                  return Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 32),
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Container(
                          width: 96,
                          height: 96,
                          decoration: BoxDecoration(
                            color: context.c.primary.withValues(alpha: 0.14),
                            shape: BoxShape.circle,
                          ),
                          child: Icon(
                            passo.icone,
                            size: 44,
                            color: context.c.primary,
                          ),
                        ),
                        const SizedBox(height: 28),
                        Text(
                          passo.titulo,
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            color: context.c.onSurface,
                            fontSize: 22,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 12),
                        Text(
                          passo.texto,
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            color: context.c.onSurfaceVariant,
                            fontSize: 15,
                            height: 1.45,
                          ),
                        ),
                      ],
                    ),
                  );
                },
              ),
            ),
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: List.generate(
                widget.passos.length,
                (i) => AnimatedContainer(
                  duration: const Duration(milliseconds: 200),
                  margin: const EdgeInsets.symmetric(horizontal: 3),
                  width: i == _indice ? 20 : 6,
                  height: 6,
                  decoration: BoxDecoration(
                    color: i == _indice
                        ? context.c.primary
                        : context.c.outline.withValues(alpha: 0.4),
                    borderRadius: BorderRadius.circular(3),
                  ),
                ),
              ),
            ),
            Padding(
              padding: EdgeInsets.fromLTRB(
                24,
                20,
                24,
                16 + media.padding.bottom,
              ),
              child: SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: _avancar,
                  style: FilledButton.styleFrom(
                    backgroundColor: context.c.primary,
                    foregroundColor: context.c.onPrimary,
                    minimumSize: const Size.fromHeight(50),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  child: Text(
                    widget.passos[_indice].rota != null
                        ? widget.passos[_indice].botaoLabel
                        : (_indice == widget.passos.length - 1
                            ? 'Concluir'
                            : 'Próximo'),
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
