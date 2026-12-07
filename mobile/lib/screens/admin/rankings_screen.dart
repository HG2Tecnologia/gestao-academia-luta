import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import '../../core/ad_banner.dart';
import '../../core/auth_storage.dart';
import '../../core/theme/context_ext.dart';
import '../../l10n/app_localizations.dart';
import '../../core/firestore_service.dart';
import '../../core/paywall_modal.dart';
import '../../core/plan_service.dart';

class AdminRankingsScreen extends StatefulWidget {
  const AdminRankingsScreen({super.key});

  @override
  State<AdminRankingsScreen> createState() => _AdminRankingsScreenState();
}

class _AdminRankingsScreenState extends State<AdminRankingsScreen> {
  AppLocalizations get _l => context.l10n;
  List<Map<String, dynamic>> _rankings = [];
  bool _loading = true;
  String? _academiaId;
  bool _rankingGeralPresencaAtivo = false;
  int _rankingGeralPontosPorPresenca = 1;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final user = await AuthStorage.getUser();
      _academiaId = user?.academiaId ?? '';
      if (_academiaId!.isEmpty) return;
      final (dados, academia) = await (
        firestoreService.getRankingsCustom(_academiaId!),
        firestoreService.getAcademia(_academiaId!),
      ).wait;
      setState(() {
        _rankings = dados.cast<Map<String, dynamic>>();
        _rankingGeralPresencaAtivo =
            academia?['rankingGeralPresencaAtivo'] == true;
        _rankingGeralPontosPorPresenca =
            (academia?['rankingGeralPontosPorPresenca'] as num?)?.toInt() ??
            1;
      });
    } catch (_) {
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _abrirConfigRankingGeral() async {
    if (_academiaId == null) return;
    final ativoCtrl = ValueNotifier<bool>(_rankingGeralPresencaAtivo);
    final pontosCtrl = TextEditingController(
      text: _rankingGeralPontosPorPresenca.toString(),
    );
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: context.c.surfaceContainer,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(
          20,
          20,
          20,
          20 + MediaQuery.of(ctx).viewInsets.bottom,
        ),
        child: ValueListenableBuilder<bool>(
          valueListenable: ativoCtrl,
          builder: (ctx, ativo, _) => Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text(
                'Ranking Geral',
                style: TextStyle(
                  color: Colors.white,
                  fontWeight: FontWeight.w800,
                  fontSize: 18,
                ),
              ),
              const SizedBox(height: 8),
              const Text(
                'Hoje o Ranking Geral (por XP) só pontua quando o aluno '
                'responde pesquisas de satisfação com recompensa de XP. '
                'Ative abaixo pra também pontuar automaticamente a cada '
                'presença registrada, em qualquer turma.',
                style: TextStyle(color: Colors.white60, fontSize: 12),
              ),
              const SizedBox(height: 16),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text(
                  'Pontuar por presença',
                  style: TextStyle(color: Colors.white),
                ),
                value: ativo,
                onChanged: (v) => ativoCtrl.value = v,
              ),
              if (ativo) ...[
                const SizedBox(height: 8),
                TextFormField(
                  controller: pontosCtrl,
                  keyboardType: TextInputType.number,
                  style: const TextStyle(color: Colors.white),
                  decoration: const InputDecoration(
                    labelText: 'Pontos por presença',
                    labelStyle: TextStyle(color: Colors.white60),
                    border: OutlineInputBorder(),
                  ),
                ),
              ],
              const SizedBox(height: 20),
              ElevatedButton(
                onPressed: () async {
                  await firestoreService.updateAcademia(_academiaId!, {
                    'rankingGeralPresencaAtivo': ativoCtrl.value,
                    'rankingGeralPontosPorPresenca':
                        int.tryParse(pontosCtrl.text) ?? 1,
                  });
                  if (ctx.mounted) Navigator.of(ctx).pop();
                  _load();
                },
                child: const Text('Salvar'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  void _novoRanking() async {
    if (!PlanService.instance.temAcessoCompleto && _rankings.isNotEmpty) {
      await mostrarPaywall(context);
      return;
    }
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: context.c.surfaceContainer,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (_) => CriarRankingSheet(onSalvo: _load),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: context.c.surface,
      appBar: AppBar(
        backgroundColor: context.c.surfaceContainer,
        foregroundColor: context.c.onSurface,
        elevation: 0,
        title: const Text(
          'Rankings',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.settings_outlined),
            onPressed: _abrirConfigRankingGeral,
            tooltip: 'Configurar Ranking Geral',
          ),
          IconButton(
            icon: const Icon(Icons.add_rounded),
            onPressed: _novoRanking,
            tooltip: _l.rkNewRanking,
          ),
        ],
      ),
      body: Column(
        children: [
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _rankings.isEmpty
                ? _empty()
                : RefreshIndicator(
                    onRefresh: _load,
                    child: ListView.separated(
                      padding: const EdgeInsets.all(16),
                      itemCount: _rankings.length,
                      separatorBuilder: (_, __) => const SizedBox(height: 10),
                      itemBuilder: (_, i) => _RankingCard(
                        ranking: _rankings[i],
                        onTap: () async {
                          await context.push(
                            '/admin/rankings/${_rankings[i]['id']}',
                            extra: _rankings[i],
                          );
                          _load();
                        },
                        onToggleAtivo: () => _toggleAtivo(_rankings[i]),
                      ),
                    ),
                  ),
          ),
          const AdBannerWidget(),
        ],
      ),
    );
  }

  Future<void> _toggleAtivo(Map<String, dynamic> r) async {
    if (_academiaId == null) return;
    final ativo = r['ativo'] as bool? ?? true;
    try {
      // Antes isto fazia um hard delete ao "desativar" — reativar depois
      // tentava um update num doc que não existia mais e falhava em
      // silêncio. Agora é sempre um soft toggle, igual ao padrão de turmas.
      await firestoreService.updateRankingCustom(
        _academiaId!,
        r['id'].toString(),
        {'ativo': !ativo},
      );
      _load();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(_l.rkUpdateError),
            backgroundColor: context.sem.danger,
          ),
        );
      }
    }
  }

  Widget _empty() => Center(
    child: Column(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Icon(
          Icons.emoji_events_outlined,
          size: 56,
          color: context.c.onSurfaceVariant.withOpacity(0.4),
        ),
        const SizedBox(height: 12),
        Text(
          _l.rkNoRankings,
          style: TextStyle(color: context.c.onSurfaceVariant, fontSize: 15),
        ),
        const SizedBox(height: 6),
        Text(
          _l.rkTapPlus,
          style: TextStyle(
            color: context.c.onSurfaceVariant.withOpacity(0.6),
            fontSize: 12,
          ),
        ),
        const SizedBox(height: 20),
        FilledButton.icon(
          onPressed: _novoRanking,
          icon: const Icon(Icons.add_rounded, size: 18),
          label: Text(_l.rkCreate),
          style: FilledButton.styleFrom(backgroundColor: context.c.primary),
        ),
      ],
    ),
  );
}

class _RankingCard extends StatelessWidget {
  final Map<String, dynamic> ranking;
  final VoidCallback onTap;
  final VoidCallback onToggleAtivo;

  const _RankingCard({
    required this.ranking,
    required this.onTap,
    required this.onToggleAtivo,
  });

  @override
  Widget build(BuildContext context) {
    final ativo = ranking['ativo'] as bool? ?? true;
    final incPresencas = ranking['incluirPresencas'] as bool? ?? false;
    final incManuais = ranking['incluirPontosManuais'] as bool? ?? false;

    final tags = <String>[];
    if (incPresencas) {
      tags.add(context.l10n.rkWeightAttendance(ranking['pesoPresencas'] ?? 1));
    }
    if (incManuais) {
      tags.add(context.l10n.rkWeightManual(ranking['pesoManuais'] ?? 1));
    }

    final dataInicio = ranking['dataInicio'] != null
        ? DateFormat('dd/MM/yyyy').format(DateTime.parse(ranking['dataInicio']))
        : null;
    final dataFim = ranking['dataFim'] != null
        ? DateFormat('dd/MM/yyyy').format(DateTime.parse(ranking['dataFim']))
        : null;
    final periodoLabel = dataInicio != null || dataFim != null
        ? '${dataInicio ?? '...'} → ${dataFim ?? '...'}'
        : null;

    return GestureDetector(
      onTap: onTap,
      child: Opacity(
        opacity: ativo ? 1.0 : 0.6,
        child: Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: context.c.surfaceContainer,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(
              color: ativo
                  ? context.c.outline
                  : context.c.outline.withOpacity(0.3),
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(
                    Icons.emoji_events_rounded,
                    color: ativo
                        ? context.c.primary
                        : context.c.onSurfaceVariant,
                    size: 20,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      ranking['nome'] ?? '',
                      style: TextStyle(
                        color: ativo
                            ? context.c.onSurface
                            : context.c.onSurfaceVariant,
                        fontWeight: FontWeight.w700,
                        fontSize: 15,
                      ),
                    ),
                  ),
                  if (ranking['visivelParaAluno'] == true)
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 3,
                      ),
                      decoration: BoxDecoration(
                        color: context.sem.success.withOpacity(0.15),
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Text(
                        context.l10n.rkVisibleStudentShort,
                        style: TextStyle(
                          color: context.sem.success,
                          fontSize: 10,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  const SizedBox(width: 8),
                  GestureDetector(
                    onTap: onToggleAtivo,
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 3,
                      ),
                      decoration: BoxDecoration(
                        color: ativo
                            ? context.sem.success.withOpacity(0.12)
                            : context.sem.danger.withOpacity(0.12),
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Text(
                        ativo
                            ? context.l10n.statusActive
                            : context.l10n.statusInactive,
                        style: TextStyle(
                          color: ativo
                              ? context.sem.success
                              : context.sem.danger,
                          fontSize: 10,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
              if (ranking['descricao'] != null &&
                  (ranking['descricao'] as String).isNotEmpty) ...[
                const SizedBox(height: 6),
                Text(
                  ranking['descricao'],
                  style: TextStyle(
                    color: context.c.onSurfaceVariant,
                    fontSize: 12,
                  ),
                ),
              ],
              if (tags.isNotEmpty || periodoLabel != null) ...[
                const SizedBox(height: 10),
                Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  children: [
                    ...tags.map((t) => _tag(context, t)),
                    if (periodoLabel != null)
                      _tag(context, periodoLabel, color: context.sem.warning),
                  ],
                ),
              ],
              const SizedBox(height: 10),
              Row(
                children: [
                  Icon(
                    Icons.chevron_right_rounded,
                    color: context.c.onSurfaceVariant,
                    size: 16,
                  ),
                  Text(
                    context.l10n.rkViewLeaderboardAddPoints,
                    style: TextStyle(
                      color: context.c.onSurfaceVariant,
                      fontSize: 12,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _tag(BuildContext context, String label, {Color? color}) {
    final c = color ?? context.c.primary;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: c.withOpacity(0.12),
        borderRadius: BorderRadius.circular(6),
      ),
      child: Text(
        label,
        style: TextStyle(color: c, fontSize: 11, fontWeight: FontWeight.w600),
      ),
    );
  }
}

// ─── Bottom Sheet: Criar/Editar Ranking ─────────────────────────────────────

class CriarRankingSheet extends StatefulWidget {
  final Map<String, dynamic>? ranking;
  final VoidCallback onSalvo;

  const CriarRankingSheet({super.key, this.ranking, required this.onSalvo});

  @override
  State<CriarRankingSheet> createState() => _CriarRankingSheetState();
}

class _CriarRankingSheetState extends State<CriarRankingSheet> {
  AppLocalizations get _l => context.l10n;
  final _formKey = GlobalKey<FormState>();
  final _nome = TextEditingController();
  final _descricao = TextEditingController();
  final _pesoPresencas = TextEditingController(text: '1');
  final _pesoManuais = TextEditingController(text: '1');

  bool _incPresencas = true;
  bool _incManuais = true;
  bool _visivel = false;
  bool _visivelProfessor = true;
  bool _professorPodeLancar = true;
  bool _salvando = false;
  String? _erro;

  // Modelos de pontuação pré-definidos (ex: "Aula" 2pts vinculado à presença,
  // "Competição" 5pts lançado manualmente). No máximo 1 pode estar vinculado
  // à presença — é o único ponto de integração automática com check-in.
  List<Map<String, dynamic>> _modelos = [];
  List<Map<String, dynamic>> _turmas = [];
  Set<String> _turmasAlvo = {};

  DateTime? _dataInicio;
  DateTime? _dataFim;
  String? _academiaId;

  @override
  void initState() {
    super.initState();
    final r = widget.ranking;
    if (r != null) {
      _nome.text = r['nome'] ?? '';
      _descricao.text = r['descricao'] ?? '';
      _incPresencas = r['incluirPresencas'] ?? true;
      _incManuais = r['incluirPontosManuais'] ?? true;
      _pesoPresencas.text = (r['pesoPresencas'] ?? 1).toString();
      _pesoManuais.text = (r['pesoManuais'] ?? 1).toString();
      _visivel = r['visivelParaAluno'] ?? false;
      _visivelProfessor = r['visivelParaProfessor'] ?? true;
      _professorPodeLancar = r['professorPodeLancar'] ?? true;
      _modelos = ((r['modelosPontuacao'] as List?) ?? const [])
          .map((m) => Map<String, dynamic>.from(m as Map))
          .toList();
      _turmasAlvo = ((r['turmasAlvo'] as List?) ?? const [])
          .map((t) => t.toString())
          .toSet();
      if (r['dataInicio'] != null)
        _dataInicio = DateTime.tryParse(r['dataInicio']);
      if (r['dataFim'] != null) _dataFim = DateTime.tryParse(r['dataFim']);
    }
    _loadUser();
  }

  Future<void> _loadUser() async {
    final user = await AuthStorage.getUser();
    _academiaId = user?.academiaId ?? '';
    if (_academiaId!.isNotEmpty) {
      try {
        final turmas = await firestoreService.getTurmas(_academiaId!);
        if (mounted) {
          setState(
            () => _turmas = turmas
                .where((t) => t['ativo'] != false)
                .cast<Map<String, dynamic>>()
                .toList(),
          );
        }
      } catch (_) {}
    }
  }

  void _adicionarModelo() {
    setState(
      () => _modelos = [
        ..._modelos,
        {'nome': '', 'pontos': 1, 'vinculadoPresenca': false},
      ],
    );
  }

  void _removerModelo(int i) {
    setState(() => _modelos = [..._modelos]..removeAt(i));
  }

  void _marcarVinculoPresenca(int i, bool v) {
    setState(() {
      _modelos = [
        for (var j = 0; j < _modelos.length; j++)
          {
            ..._modelos[j],
            // Só 1 modelo pode estar vinculado à presença por vez.
            'vinculadoPresenca': j == i ? v : false,
          },
      ];
    });
  }

  @override
  void dispose() {
    _nome.dispose();
    _descricao.dispose();
    _pesoPresencas.dispose();
    _pesoManuais.dispose();
    super.dispose();
  }

  Future<void> _salvar() async {
    if (!_formKey.currentState!.validate()) return;
    if (_academiaId == null || _academiaId!.isEmpty) {
      setState(() => _erro = _l.rkAcademyNotFound);
      return;
    }
    setState(() {
      _salvando = true;
      _erro = null;
    });
    try {
      final body = {
        'nome': _nome.text.trim(),
        'descricao': _descricao.text.trim().isEmpty
            ? null
            : _descricao.text.trim(),
        'incluirPresencas': _incPresencas,
        'incluirPontosManuais': _incManuais,
        'pesoPresencas': int.tryParse(_pesoPresencas.text) ?? 1,
        'pesoManuais': int.tryParse(_pesoManuais.text) ?? 1,
        'visivelParaAluno': _visivel,
        'visivelParaProfessor': _visivelProfessor,
        'professorPodeLancar': _professorPodeLancar,
        'modelosPontuacao': _modelos
            .where((m) => (m['nome'] as String?)?.trim().isNotEmpty == true)
            .toList(),
        'turmasAlvo': _turmasAlvo.toList(),
        'dataInicio': _dataInicio != null
            ? DateFormat('yyyy-MM-dd').format(_dataInicio!)
            : null,
        'dataFim': _dataFim != null
            ? DateFormat('yyyy-MM-dd').format(_dataFim!)
            : null,
        'ativo': widget.ranking != null ? widget.ranking!['ativo'] : true,
      };

      if (widget.ranking == null) {
        await firestoreService.addRankingCustom(_academiaId!, body);
      } else {
        await firestoreService.updateRankingCustom(
          _academiaId!,
          widget.ranking!['id'].toString(),
          body,
        );
      }

      widget.onSalvo();
      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      setState(() => _erro = _l.commonSaveError);
    } finally {
      if (mounted) setState(() => _salvando = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final mq = MediaQuery.of(context);
    // Botão de salvar fica fixo fora da área rolável — com o conteúdo do
    // formulário dentro de um SingleChildScrollView junto do botão, em
    // telas menores ou com muitos campos visíveis o botão ficava cortado
    // embaixo da tela, exigindo rolar pra conseguir clicar.
    return ConstrainedBox(
      constraints: BoxConstraints(
        maxHeight: mq.size.height - mq.padding.top - 24,
      ),
      child: Container(
        decoration: BoxDecoration(
          color: context.c.surface,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(20)),
        ),
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 0),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Flexible(
              child: SingleChildScrollView(
                child: Form(
                  key: _formKey,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Center(
                        child: Container(
                          width: 40,
                          height: 4,
                          decoration: BoxDecoration(
                            color: context.c.outline,
                            borderRadius: BorderRadius.circular(2),
                          ),
                        ),
                      ),
                      const SizedBox(height: 16),
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              widget.ranking == null
                                  ? _l.rkNewRanking
                                  : _l.rkEditRanking,
                              style: TextStyle(
                                color: context.c.onSurface,
                                fontWeight: FontWeight.w800,
                                fontSize: 18,
                              ),
                            ),
                          ),
                          IconButton(
                            icon: Icon(
                              Icons.close,
                              color: context.c.onSurfaceVariant,
                            ),
                            onPressed: () => Navigator.of(context).pop(),
                          ),
                        ],
                      ),
                      const SizedBox(height: 16),

                      _field(_nome, _l.rkNameRequired, required: true),
                      const SizedBox(height: 10),
                      _field(_descricao, _l.commonDescriptionOptional),
                      const SizedBox(height: 22),

                      Text(
                        _l.rkPointsComposition,
                        style: TextStyle(
                          color: context.c.onSurfaceVariant,
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.5,
                        ),
                      ),
                      const SizedBox(height: 10),

                      _ToggleCard(
                        children: [
                          _toggleRow(
                            Icons.fact_check_rounded,
                            _l.rkIncludeAttendance,
                            _l.rkEachAttendanceCounts,
                            _incPresencas,
                            (v) => setState(() => _incPresencas = v),
                          ),
                          if (_incPresencas)
                            _pesoRow(_l.rkAttendanceWeight, _pesoPresencas),
                          Divider(height: 1, color: context.c.outline),
                          _toggleRow(
                            Icons.edit_note_rounded,
                            _l.rkIncludeManual,
                            _l.rkManualHint,
                            _incManuais,
                            (v) => setState(() => _incManuais = v),
                          ),
                          if (_incManuais)
                            _pesoRow(_l.rkManualWeight, _pesoManuais),
                        ],
                      ),
                      const SizedBox(height: 22),

                      const Text(
                        'MODELOS DE PONTUAÇÃO',
                        style: TextStyle(
                          color: Colors.white60,
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.5,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'Atalhos de pontuação fixa (ex: "Competição" = 5 '
                        'pontos). No lançamento manual eles aparecem como '
                        'opção rápida — sempre dá pra lançar um valor livre '
                        'também. No máximo 1 modelo pode ser vinculado à '
                        'presença, pra pontuar automaticamente a cada '
                        'check-in.',
                        style: TextStyle(
                          color: context.c.onSurfaceVariant.withOpacity(0.7),
                          fontSize: 11,
                        ),
                      ),
                      const SizedBox(height: 10),
                      for (var i = 0; i < _modelos.length; i++)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: _ModeloRow(
                            nome: _modelos[i]['nome'] as String? ?? '',
                            pontos: (_modelos[i]['pontos'] as num?)?.toInt() ?? 1,
                            vinculadoPresenca:
                                _modelos[i]['vinculadoPresenca'] == true,
                            onNomeChanged: (v) => setState(
                              () => _modelos[i] = {..._modelos[i], 'nome': v},
                            ),
                            onPontosChanged: (v) => setState(
                              () => _modelos[i] = {
                                ..._modelos[i],
                                'pontos': int.tryParse(v) ?? 0,
                              },
                            ),
                            onVinculoChanged: (v) =>
                                _marcarVinculoPresenca(i, v),
                            onRemover: () => _removerModelo(i),
                          ),
                        ),
                      OutlinedButton.icon(
                        onPressed: _adicionarModelo,
                        icon: const Icon(Icons.add_rounded, size: 18),
                        label: const Text('Adicionar modelo'),
                      ),
                      const SizedBox(height: 22),

                      const Text(
                        'TURMAS ALVO',
                        style: TextStyle(
                          color: Colors.white60,
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.5,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'Nenhuma turma marcada = vale para a academia '
                        'inteira.',
                        style: TextStyle(
                          color: context.c.onSurfaceVariant.withOpacity(0.7),
                          fontSize: 11,
                        ),
                      ),
                      const SizedBox(height: 10),
                      if (_turmas.isEmpty)
                        Text(
                          'Nenhuma turma cadastrada ainda.',
                          style: TextStyle(
                            color: context.c.onSurfaceVariant,
                            fontSize: 12,
                          ),
                        )
                      else
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: _turmas.map((t) {
                            final id = t['id'].toString();
                            final sel = _turmasAlvo.contains(id);
                            return FilterChip(
                              label: Text(t['nome']?.toString() ?? ''),
                              selected: sel,
                              onSelected: (v) => setState(() {
                                if (v) {
                                  _turmasAlvo.add(id);
                                } else {
                                  _turmasAlvo.remove(id);
                                }
                              }),
                            );
                          }).toList(),
                        ),
                      const SizedBox(height: 22),

                      Text(
                        _l.rkVisibility,
                        style: TextStyle(
                          color: context.c.onSurfaceVariant,
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.5,
                        ),
                      ),
                      const SizedBox(height: 10),
                      _ToggleCard(
                        children: [
                          _toggleRow(
                            Icons.visibility_rounded,
                            _l.rkVisibleToStudents,
                            _l.rkVisibleHint,
                            _visivel,
                            (v) => setState(() => _visivel = v),
                          ),
                          Divider(height: 1, color: context.c.outline),
                          _toggleRow(
                            Icons.visibility_rounded,
                            'Visível para professores',
                            'Aparece na aba Rankings do professor',
                            _visivelProfessor,
                            (v) => setState(() => _visivelProfessor = v),
                          ),
                          Divider(height: 1, color: context.c.outline),
                          _toggleRow(
                            Icons.edit_rounded,
                            'Professor pode lançar pontos',
                            'Se desligado, o professor só visualiza',
                            _professorPodeLancar,
                            (v) => setState(() => _professorPodeLancar = v),
                          ),
                        ],
                      ),
                      const SizedBox(height: 22),

                      Text(
                        _l.rkValidityPeriod,
                        style: TextStyle(
                          color: context.c.onSurfaceVariant,
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.5,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        _l.rkOutsidePeriodIgnored,
                        style: TextStyle(
                          color: context.c.onSurfaceVariant.withOpacity(0.7),
                          fontSize: 11,
                        ),
                      ),
                      const SizedBox(height: 12),
                      Row(
                        children: [
                          Expanded(
                            child: _datePicker(
                              label: _dataInicio != null
                                  ? DateFormat(
                                      'dd/MM/yyyy',
                                    ).format(_dataInicio!)
                                  : _l.rkStartDate,
                              set: (d) => setState(() => _dataInicio = d),
                              clear: () => setState(() => _dataInicio = null),
                            ),
                          ),
                          const SizedBox(width: 10),
                          const Text(
                            '→',
                            style: TextStyle(color: Colors.white54),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: _datePicker(
                              label: _dataFim != null
                                  ? DateFormat('dd/MM/yyyy').format(_dataFim!)
                                  : _l.rkEndDate,
                              set: (d) => setState(() => _dataFim = d),
                              clear: () => setState(() => _dataFim = null),
                            ),
                          ),
                        ],
                      ),

                      if (_erro != null) ...[
                        const SizedBox(height: 16),
                        Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: context.sem.danger.withOpacity(0.12),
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
                      const SizedBox(height: 16),
                    ],
                  ),
                ),
              ),
            ),
            Padding(
              padding: EdgeInsets.fromLTRB(
                0,
                12,
                0,
                12 + mq.viewInsets.bottom + mq.padding.bottom,
              ),
              child: SizedBox(
                height: 50,
                child: ElevatedButton(
                  onPressed: _salvando ? null : _salvar,
                  style: ElevatedButton.styleFrom(
                    backgroundColor: context.c.primary,
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                  ),
                  child: _salvando
                      ? const SizedBox(
                          width: 20,
                          height: 20,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.white,
                          ),
                        )
                      : Text(
                          widget.ranking == null
                              ? _l.rkCreate
                              : _l.sdSaveChanges,
                          style: const TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: 15,
                          ),
                        ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _field(
    TextEditingController ctrl,
    String hint, {
    bool required = false,
  }) => TextFormField(
    controller: ctrl,
    style: TextStyle(color: context.c.onSurface),
    validator: required
        ? (v) => (v == null || v.trim().isEmpty) ? _l.commonRequiredField : null
        : null,
    decoration: InputDecoration(
      hintText: hint,
      hintStyle: TextStyle(color: context.c.onSurfaceVariant, fontSize: 14),
      filled: true,
      fillColor: context.c.surface,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: BorderSide(color: context.c.outline),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: BorderSide(color: context.c.outline),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(10),
        borderSide: BorderSide(color: context.c.primary),
      ),
    ),
  );

  Widget _fieldNum(TextEditingController ctrl) => TextFormField(
    controller: ctrl,
    keyboardType: TextInputType.number,
    style: TextStyle(color: context.c.onSurface, fontSize: 14),
    textAlign: TextAlign.center,
    decoration: InputDecoration(
      filled: true,
      fillColor: context.c.surface,
      contentPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: BorderSide(color: context.c.outline),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: BorderSide(color: context.c.outline),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(8),
        borderSide: BorderSide(color: context.c.primary),
      ),
    ),
  );

  Widget _datePicker({
    required String label,
    required ValueChanged<DateTime?> set,
    required VoidCallback clear,
  }) {
    final hasDate = label.contains('/');
    return GestureDetector(
      onTap: () async {
        final picked = await showDatePicker(
          context: context,
          initialDate: DateTime.now(),
          firstDate: DateTime(2020),
          lastDate: DateTime(2030),
          builder: (ctx, child) => Theme(
            data: ThemeData.dark().copyWith(
              colorScheme: ColorScheme.dark(
                primary: context.c.primary,
                surface: context.c.surfaceContainer,
              ),
            ),
            child: child!,
          ),
        );
        if (picked != null) set(picked);
      },
      onLongPress: clear,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
        decoration: BoxDecoration(
          color: context.c.surface,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(
            color: hasDate
                ? context.c.primary.withOpacity(0.6)
                : context.c.outline,
          ),
        ),
        child: Row(
          children: [
            Icon(
              Icons.calendar_today_rounded,
              size: 14,
              color: hasDate ? context.c.primary : context.c.onSurfaceVariant,
            ),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                label,
                style: TextStyle(
                  color: hasDate
                      ? context.c.primary
                      : context.c.onSurfaceVariant,
                  fontSize: 12,
                ),
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _toggleRow(
    IconData icon,
    String titulo,
    String sub,
    bool value,
    ValueChanged<bool> onChange,
  ) => Semantics(
    toggled: value,
    label: titulo,
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      child: Row(
        children: [
          Container(
            width: 34,
            height: 34,
            decoration: BoxDecoration(
              color: context.c.primary.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(9),
            ),
            child: Icon(icon, color: context.c.primary, size: 18),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  titulo,
                  style: TextStyle(
                    color: context.c.onSurface,
                    fontSize: 13.5,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 1),
                Text(
                  sub,
                  style: TextStyle(
                    color: context.c.onSurfaceVariant,
                    fontSize: 11.5,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 10),
          Switch(
            value: value,
            onChanged: onChange,
            activeThumbColor: Colors.white,
            activeTrackColor: context.c.primary,
            inactiveThumbColor: context.c.surface,
            inactiveTrackColor: context.c.outline,
          ),
        ],
      ),
    ),
  );

  Widget _pesoRow(String label, TextEditingController ctrl) => Padding(
    padding: const EdgeInsets.fromLTRB(14, 0, 14, 12),
    child: Row(
      children: [
        const SizedBox(width: 46),
        Expanded(
          child: Text(
            label,
            style: TextStyle(color: context.c.onSurfaceVariant, fontSize: 13),
          ),
        ),
        SizedBox(width: 60, child: _fieldNum(ctrl)),
      ],
    ),
  );
}

/// Card agrupador dos switches do formulário de ranking — mesmo padrão
/// visual usado em Configurações (_GroupCard).
class _ModeloRow extends StatelessWidget {
  const _ModeloRow({
    required this.nome,
    required this.pontos,
    required this.vinculadoPresenca,
    required this.onNomeChanged,
    required this.onPontosChanged,
    required this.onVinculoChanged,
    required this.onRemover,
  });

  final String nome;
  final int pontos;
  final bool vinculadoPresenca;
  final ValueChanged<String> onNomeChanged;
  final ValueChanged<String> onPontosChanged;
  final ValueChanged<bool> onVinculoChanged;
  final VoidCallback onRemover;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: context.c.surfaceContainer,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: context.c.outline),
      ),
      child: Column(
        children: [
          Row(
            children: [
              Expanded(
                flex: 3,
                child: TextFormField(
                  initialValue: nome,
                  onChanged: onNomeChanged,
                  style: TextStyle(color: context.c.onSurface, fontSize: 13),
                  decoration: const InputDecoration(
                    isDense: true,
                    hintText: 'Nome (ex: Competição)',
                    border: OutlineInputBorder(),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextFormField(
                  initialValue: pontos.toString(),
                  onChanged: onPontosChanged,
                  keyboardType: TextInputType.number,
                  textAlign: TextAlign.center,
                  style: TextStyle(color: context.c.onSurface, fontSize: 13),
                  decoration: const InputDecoration(
                    isDense: true,
                    hintText: 'Pts',
                    border: OutlineInputBorder(),
                  ),
                ),
              ),
              IconButton(
                icon: Icon(Icons.close, color: context.c.onSurfaceVariant, size: 18),
                onPressed: onRemover,
              ),
            ],
          ),
          Row(
            children: [
              Checkbox(
                value: vinculadoPresenca,
                onChanged: (v) => onVinculoChanged(v ?? false),
              ),
              const Expanded(
                child: Text(
                  'Vincular à presença da turma (pontua automaticamente)',
                  style: TextStyle(fontSize: 11, color: Colors.white60),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _ToggleCard extends StatelessWidget {
  const _ToggleCard({required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: context.c.surfaceContainer,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: context.c.outline),
      ),
      child: Column(mainAxisSize: MainAxisSize.min, children: children),
    );
  }
}
