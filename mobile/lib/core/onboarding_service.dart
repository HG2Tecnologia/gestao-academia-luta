import 'dart:convert';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'auth_storage.dart';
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
  final int ordem;
  final DateTime atualizadoEm;
  final IconData icone;
  final String titulo;
  final String texto;
  final String? rota;
  final String botaoLabel;

  const OnboardingPasso({
    required this.id,
    required this.ordem,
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
      ordem: (d['ordem'] as num?)?.toInt() ?? 0,
      atualizadoEm: atualizadoEm,
      icone: _resolverIcone(d['icone'] as String?),
      titulo: d['titulo'] as String? ?? '',
      texto: d['texto'] as String? ?? '',
      rota: rota?.isNotEmpty == true ? rota : null,
      botaoLabel: (d['botao_label'] as String?)?.trim().isNotEmpty == true
          ? (d['botao_label'] as String).trim()
          : (rota?.isNotEmpty == true ? 'Ver' : 'Entendi'),
    );
  }
}

/// Incrementado toda vez que o progresso salvo de algum perfil muda —
/// permite que [OnboardingResumeBanner] se atualize sozinho, sem precisar
/// que a tela inteira recarregue (mesmo padrão de `perfilTrocadoNotifier`
/// em `tab_refresh.dart`).
final onboardingProgressoNotifier = ValueNotifier<int>(0);

// Milissegundos desde a época, não texto ISO: o Node (script de migração)
// trunca `toISOString()` em milissegundos, enquanto o Dart mantém
// microssegundos em `toIso8601String()` — a mesma instância de tempo gerava
// strings diferentes entre as duas linguagens, fazendo a comparação de
// versão nunca bater (bug real: onboarding reaparecendo pra conta já
// migrada). Milissegundos como inteiro não tem essa ambiguidade.
int _versaoDe(List<OnboardingPasso> passos) => passos
    .map((p) => p.atualizadoEm.millisecondsSinceEpoch)
    .reduce((a, b) => a > b ? a : b);

/// Progresso parcial do tutorial — só local (SharedPreferences), por
/// aparelho. É uma conveniência de UX (não perder o passo em que parou), não
/// precisa sobreviver reinstalação/troca de aparelho.
class _ProgressoLocal {
  final int versao;
  final int indice;

  const _ProgressoLocal({required this.versao, required this.indice});

  factory _ProgressoLocal.fromJson(Map<String, dynamic> j) => _ProgressoLocal(
    versao: (j['versao'] as num?)?.toInt() ?? 0,
    indice: (j['indice'] as num?)?.toInt() ?? 0,
  );

  Map<String, dynamic> toJson() => {'versao': versao, 'indice': indice};
}

abstract final class OnboardingService {
  static const _prefKey = 'onboarding_progresso_local_v1';

  static Future<Map<String, _ProgressoLocal>> _lerProgressoLocal() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_prefKey);
      if (raw == null) return {};
      final decoded = jsonDecode(raw) as Map<String, dynamic>;
      return decoded.map(
        (k, v) =>
            MapEntry(k, _ProgressoLocal.fromJson(v as Map<String, dynamic>)),
      );
    } catch (_) {
      return {};
    }
  }

  static Future<void> _salvarProgressoLocal(
    OnboardingPerfil perfil,
    int versao,
    int indice,
  ) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final progresso = await _lerProgressoLocal();
      progresso[_chavePerfil(perfil)] = _ProgressoLocal(
        versao: versao,
        indice: indice,
      );
      await prefs.setString(
        _prefKey,
        jsonEncode(progresso.map((k, v) => MapEntry(k, v.toJson()))),
      );
    } catch (_) {
      // Pior caso: o banner de retomada não aparece — não é crítico.
    }
    onboardingProgressoNotifier.value++;
  }

  /// Documento da própria pessoa em `academias/{academiaId}/{colecao}/{id}`
  /// — fonte de verdade de "já concluiu o onboarding" (por conta, não por
  /// aparelho). `colecao` não é dedutível só pelo perfil (ex.: Admin dono da
  /// academia mora em `usuarios`; Admin promovido depois mora em
  /// `funcionarios`) — por isso vem sempre do `StoredUser` salvo no login.
  static DocumentReference<Map<String, dynamic>>? _docUsuario(
    StoredUser? user,
  ) {
    if (user == null || user.academiaId == null || user.id.isEmpty) {
      return null;
    }
    return FirebaseFirestore.instance
        .collection('academias')
        .doc(user.academiaId)
        .collection(user.colecao)
        .doc(user.id);
  }

  static Future<bool> _concluidoRemoto(int versaoAtual) async {
    try {
      final user = await AuthStorage.getUser();
      final doc = _docUsuario(user);
      if (doc == null) return false;
      final snap = await doc.get();
      final estado = snap.data()?['onboarding_estado'] as Map<String, dynamic>?;
      if (estado == null) return false;
      final versaoSalva = (estado['versao'] as num?)?.toInt();
      return estado['concluido'] == true && versaoSalva == versaoAtual;
    } catch (_) {
      return false; // Nunca bloqueia o uso do app.
    }
  }

  static Future<void> _marcarConcluidoRemoto(int versaoAtual) async {
    try {
      final user = await AuthStorage.getUser();
      final doc = _docUsuario(user);
      if (doc == null) return;
      await doc.set({
        'onboarding_estado': {'versao': versaoAtual, 'concluido': true},
      }, SetOptions(merge: true));
    } catch (_) {
      // Pior caso: o tutorial aparece de novo — não é crítico.
    }
    onboardingProgressoNotifier.value++;
  }

  static Future<List<OnboardingPasso>> _buscarPassos(
    OnboardingPerfil perfil,
  ) async {
    final snap = await FirebaseFirestore.instance
        .collection('onboarding_passos')
        .where('perfil', isEqualTo: _chavePerfil(perfil))
        .where('ativo', isEqualTo: true)
        .get();
    final passos = snap.docs
        .map(OnboardingPasso.fromDoc)
        .whereType<OnboardingPasso>()
        .toList();
    passos.sort((a, b) => a.ordem.compareTo(b.ordem));
    return passos;
  }

  static Future<void> _mostrar(
    BuildContext context,
    OnboardingPerfil perfil,
    List<OnboardingPasso> passos, {
    int paginaInicial = 0,
  }) async {
    if (passos.isEmpty || !context.mounted) return;
    final versao = _versaoDe(passos);
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      useSafeArea: false,
      builder: (_) => _OnboardingFlow(
        passos: passos,
        paginaInicial: paginaInicial,
        rootContext: context,
        onFecharConcluido: () => _marcarConcluidoRemoto(versao),
        onFecharParcial: (indice) =>
            _salvarProgressoLocal(perfil, versao, indice),
      ),
    );
  }

  /// Chamado no `initState` dos shells. Fonte de verdade é a conta
  /// (Firestore): se ela já concluiu essa versão do tutorial — inclusive
  /// contas antigas migradas como "já concluído" — nunca mostra de novo
  /// sozinho, em nenhum aparelho. Caso contrário, mostra em tela cheia, a
  /// menos que já exista progresso parcial local (aí o
  /// [OnboardingResumeBanner] cuida).
  static Future<void> checkAndShow(
    BuildContext context, {
    required String? perfilRaw,
  }) async {
    try {
      final perfil = onboardingPerfilForRole(perfilRaw);
      if (perfil == null) return;
      final passos = await _buscarPassos(perfil);
      if (passos.isEmpty || !context.mounted) return;

      final versaoAtual = _versaoDe(passos);
      if (await _concluidoRemoto(versaoAtual)) return;
      if (!context.mounted) return;

      final progresso = (await _lerProgressoLocal())[_chavePerfil(perfil)];
      if (progresso != null && progresso.versao == versaoAtual) {
        return; // progresso parcial salvo — o banner cuida, não interrompe.
      }
      if (!context.mounted) return;

      await _mostrar(context, perfil, passos);
    } catch (_) {
      // Nunca bloqueia o uso do app.
    }
  }

  /// Usado pelo botão "Ver tutorial novamente" — ignora o que já foi visto e
  /// recomeça do passo 0.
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

  /// Progresso parcial salvo pra esse perfil (pra versão atual dos passos),
  /// ou `null` se não há nada pra retomar (conta já concluiu, nunca
  /// começou, ou sem passos cadastrados). Usado pelo
  /// [OnboardingResumeBanner].
  static Future<({int indice, int total})?> progressoAtual(
    String? perfilRaw,
  ) async {
    final perfil = onboardingPerfilForRole(perfilRaw);
    if (perfil == null) return null;
    final passos = await _buscarPassos(perfil);
    if (passos.isEmpty) return null;
    final versaoAtual = _versaoDe(passos);
    if (await _concluidoRemoto(versaoAtual)) return null;
    final progresso = (await _lerProgressoLocal())[_chavePerfil(perfil)];
    if (progresso == null || progresso.versao != versaoAtual) return null;
    return (
      indice: progresso.indice.clamp(0, passos.length - 1),
      total: passos.length,
    );
  }

  /// Reabre o tutorial a partir do passo salvo em [progressoAtual].
  static Future<void> retomar(
    BuildContext context, {
    required String? perfilRaw,
  }) async {
    final perfil = onboardingPerfilForRole(perfilRaw);
    if (perfil == null) return;
    final passos = await _buscarPassos(perfil);
    if (!context.mounted || passos.isEmpty) return;
    final versaoAtual = _versaoDe(passos);
    final progresso = (await _lerProgressoLocal())[_chavePerfil(perfil)];
    final paginaInicial = progresso != null && progresso.versao == versaoAtual
        ? progresso.indice.clamp(0, passos.length - 1)
        : 0;
    if (!context.mounted) return;
    await _mostrar(context, perfil, passos, paginaInicial: paginaInicial);
  }
}

/// Card compacto pra retomar um tutorial em andamento — aparece na tela
/// inicial de cada perfil quando há progresso parcial salvo (o usuário
/// navegou por um passo com botão de ação sem concluir o tutorial todo).
class OnboardingResumeBanner extends StatefulWidget {
  const OnboardingResumeBanner({super.key, required this.perfilRaw});

  final String? perfilRaw;

  @override
  State<OnboardingResumeBanner> createState() => _OnboardingResumeBannerState();
}

class _OnboardingResumeBannerState extends State<OnboardingResumeBanner> {
  ({int indice, int total})? _progresso;

  @override
  void initState() {
    super.initState();
    onboardingProgressoNotifier.addListener(_checar);
    _checar();
  }

  @override
  void dispose() {
    onboardingProgressoNotifier.removeListener(_checar);
    super.dispose();
  }

  Future<void> _checar() async {
    final progresso = await OnboardingService.progressoAtual(widget.perfilRaw);
    if (mounted) setState(() => _progresso = progresso);
  }

  @override
  Widget build(BuildContext context) {
    final progresso = _progresso;
    if (progresso == null) return const SizedBox.shrink();
    return Material(
      color: context.c.surfaceContainerHigh,
      borderRadius: BorderRadius.circular(14),
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: () =>
            OnboardingService.retomar(context, perfilRaw: widget.perfilRaw),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          child: Row(
            children: [
              Icon(Icons.school_rounded, color: context.sem.goldOnSurface),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Continue seu tutorial',
                      style: TextStyle(
                        color: context.c.onSurface,
                        fontSize: 14,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 4),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(4),
                      child: LinearProgressIndicator(
                        value: progresso.indice / progresso.total,
                        minHeight: 5,
                        backgroundColor: context.c.outlineVariant,
                        color: context.c.primary,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'Passo ${progresso.indice + 1} de ${progresso.total}',
                      style: TextStyle(
                        color: context.c.onSurfaceVariant,
                        fontSize: 12,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Icon(
                Icons.chevron_right_rounded,
                color: context.c.onSurfaceVariant,
              ),
            ],
          ),
        ),
      ),
    );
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
        onTap: () =>
            OnboardingService.mostrarAgora(context, perfilRaw: perfilRaw),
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
    required this.onFecharConcluido,
    required this.onFecharParcial,
    this.paginaInicial = 0,
  });

  final List<OnboardingPasso> passos;
  final int paginaInicial;
  final BuildContext rootContext;
  final Future<void> Function() onFecharConcluido;
  final Future<void> Function(int indice) onFecharParcial;

  @override
  State<_OnboardingFlow> createState() => _OnboardingFlowState();
}

class _OnboardingFlowState extends State<_OnboardingFlow> {
  late final _controller = PageController(initialPage: widget.paginaInicial);
  late int _indice = widget.paginaInicial;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _fecharConcluido() async {
    await widget.onFecharConcluido();
    if (mounted) Navigator.of(context).maybePop();
  }

  Future<void> _fecharParcial() async {
    await widget.onFecharParcial(_indice);
    if (mounted) Navigator.of(context).maybePop();
  }

  Future<void> _avancar() async {
    final passo = widget.passos[_indice];
    final ultimo = _indice == widget.passos.length - 1;
    if (passo.rota != null) {
      // Navegar por um passo que não é o último só guarda o progresso — o
      // usuário ainda não terminou o tutorial, precisa poder retomar depois.
      if (ultimo) {
        await _fecharConcluido();
      } else {
        await _fecharParcial();
      }
      if (widget.rootContext.mounted) widget.rootContext.push(passo.rota!);
      return;
    }
    if (ultimo) {
      await _fecharConcluido();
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
                    onPressed: _fecharConcluido,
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
