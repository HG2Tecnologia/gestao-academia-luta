import 'dart:convert';
import '../../core/app_version_label.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../core/auth_storage.dart';
import '../../core/plan_service.dart';
import '../../core/appearance_controls.dart';
import '../../core/face_recognition_service.dart';
import '../../core/feature_flags.dart';
import '../../core/foto_perfil_picker.dart';
import '../shared/avisos_historico_screen.dart';
import '../../core/onboarding_service.dart';
import '../../core/biometric_auth_service.dart';
import '../../core/theme/context_ext.dart';
import '../../l10n/app_localizations.dart';
import '../../core/firestore_service.dart';
import '../../core/graduacao_order.dart';
import '../../core/pagamento_status.dart';
import '../../core/perfil_switch.dart';
import '../../core/tab_refresh.dart';
import '../../core/widgets.dart';
import 'aluno_atestado_screen.dart';
import 'aluno_qrcode_sheet.dart';
import 'widgets/pesei.dart';

class AlunoPerfilScreen extends StatefulWidget {
  const AlunoPerfilScreen({super.key});

  @override
  State<AlunoPerfilScreen> createState() => _AlunoPerfilScreenState();
}

class _AlunoPerfilScreenState extends State<AlunoPerfilScreen> {
  AppLocalizations get _l => context.l10n;
  Map<String, dynamic>? _aluno;
  Map<String, dynamic>? _atestado;
  Map<String, dynamic>? _parq;
  List<Map<String, dynamic>> _pagamentos = [];
  List<Map<String, dynamic>> _perfis = [];
  bool _loading = true;
  bool _uploadingFoto = false;
  bool _pesquisaAtiva = false;
  int _pesquisaXpRecompensa = 50;
  bool _pesquisaRespondidaMes = true;
  Map<String, dynamic>? _pesquisaTemplate;
  bool _pesquisaAutoAberta = false;
  bool _reconhecimentoFacialNaAcademia = false;
  bool _consentimentoRosto = false;
  bool _salvandoConsentimentoRosto = false;
  bool _biometriaAtivada = false;
  bool _biometriaSuportada = false;
  String? _academiaNome;
  String? _academiaLogoBase64;

  @override
  void initState() {
    super.initState();
    alunoTabNotifier.addListener(_onTabChanged);
    perfilTrocadoNotifier.addListener(_load);
    _load();
    BiometricAuthService.estaAtivada(contexto: 'aluno').then((v) {
      if (mounted) setState(() => _biometriaAtivada = v);
    });
    BiometricAuthService.suportado().then((v) {
      if (mounted) setState(() => _biometriaSuportada = v);
    });
  }

  Future<void> _ativarBiometria() async {
    final ativou = await ativarBiometriaComSenhaAtual(
      context,
      contexto: 'aluno',
    );
    if (ativou && mounted) {
      setState(() => _biometriaAtivada = true);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Login biométrico ativado.')),
      );
    }
  }

  Future<void> _desativarBiometria() async {
    final confirmar = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Desativar login biométrico?'),
        content: const Text(
          'Na próxima vez você vai precisar digitar login e senha de novo.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Desativar'),
          ),
        ],
      ),
    );
    if (confirmar == true) {
      await BiometricAuthService.desativar(contexto: 'aluno');
      if (mounted) setState(() => _biometriaAtivada = false);
    }
  }

  @override
  void dispose() {
    alunoTabNotifier.removeListener(_onTabChanged);
    perfilTrocadoNotifier.removeListener(_load);
    super.dispose();
  }

  void _onTabChanged() {
    // Perfil é a aba de índice 4 na NavigationBar do aluno.
    if (alunoTabNotifier.value == 4) _load();
  }

  Future<void> _escolherFoto() async {
    final compressed = await escolherFotoPerfil(context);
    if (compressed == null || !mounted) return;
    final fotoBase64 = 'data:image/jpeg;base64,${base64Encode(compressed)}';

    final user = await AuthStorage.getUser();
    if (user == null) return;

    // Atualiza otimisticamente antes de salvar no Firestore
    if (mounted)
      setState(() {
        _uploadingFoto = true;
        _aluno = {...?_aluno, 'fotoBase64': fotoBase64};
      });
    try {
      await firestoreService.updateAluno(user.academiaId!, user.id, {
        'fotoBase64': fotoBase64,
      });
    } catch (e) {
      // Reverte se o servidor rejeitou
      if (mounted) {
        setState(() {
          _aluno = {...?_aluno}..remove('fotoBase64');
        });
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(_l.apPhotoSaveError),
            backgroundColor: context.sem.danger,
            behavior: SnackBarBehavior.floating,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _uploadingFoto = false);
    }
  }

  Future<void> _alterarConsentimentoRosto(bool valor) async {
    final user = await AuthStorage.getUser();
    if (user == null) return;
    final academiaId = user.academiaId!;
    setState(() {
      _consentimentoRosto = valor;
      _salvandoConsentimentoRosto = true;
    });
    try {
      await firestoreService.salvarConsentimentoReconhecimentoFacial(
        academiaId,
        user.id,
        valor,
      );
      if (!valor) {
        // Revogou o consentimento: apaga os dados biométricos já guardados,
        // não só para de usá-los — é o que a LGPD espera nesse caso.
        await firestoreService.updateAluno(academiaId, user.id, {
          'rosto_embedding': FieldValue.delete(),
          'rosto_embeddings_extra': FieldValue.delete(),
        });
      } else {
        final foto = _aluno?['fotoBase64'] as String?;
        if (foto != null && foto.isNotEmpty) {
          final embedding =
              await FaceRecognitionService.embeddingFromBase64Photo(foto);
          if (embedding != null) {
            await firestoreService.salvarEmbeddingRostoInicial(
              academiaId,
              user.id,
              embedding,
            );
          }
        }
      }
    } catch (_) {
      if (mounted) {
        setState(() => _consentimentoRosto = !valor);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(_l.apPhotoSaveError),
            backgroundColor: context.sem.danger,
            behavior: SnackBarBehavior.floating,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _salvandoConsentimentoRosto = false);
    }
  }

  Future<void> _load() async {
    try {
      final user = await AuthStorage.getUser();
      if (user == null) return;
      final academiaId = user.academiaId!;

      final results = await Future.wait([
        firestoreService.getAluno(academiaId, user.id),
        firestoreService
            .getAtestadoAluno(academiaId, user.id)
            .catchError((_) => null),
        firestoreService.getParQ(academiaId, user.id).catchError((_) => null),
        firestoreService
            .getPagamentos(academiaId, alunoId: user.id)
            .catchError((_) => <Map<String, dynamic>>[]),
        firestoreService
            .getGraduacoes(academiaId, alunoId: user.id, detalhadas: true)
            .catchError((_) => <Map<String, dynamic>>[]),
      ]);

      final dados = results[0] as Map<String, dynamic>?;
      final atestadoDados = results[1] as Map<String, dynamic>?;
      final parqDados = results[2] as Map<String, dynamic>?;
      final pagamentosDados = (results[3] as List).cast<Map<String, dynamic>>();
      final graduacoesDados = (results[4] as List).cast<Map<String, dynamic>>();
      final faixasAtuais =
          montarFaixasAtuaisPorAluno(graduacoesDados)[user.id] ?? const {};

      if (mounted)
        setState(() {
          // Preserva a foto local se o upload ainda está em andamento ou Firestore ainda não confirmou
          final fotoAtual = _aluno?['fotoBase64'] as String?;
          _aluno = dados == null
              ? null
              : {
                  ...dados,
                  'faixasAtuais': faixasAtuais,
                  if (dados['fotoBase64'] == null && fotoAtual != null)
                    'fotoBase64': fotoAtual,
                };
          _atestado = atestadoDados;
          _parq = parqDados;
          _pagamentos = pagamentosDados;
          _perfis = user.perfis;
        });

      // Carrega config da pesquisa + verifica se já respondeu este mês
      try {
        final now = DateTime.now();
        final mes = '${now.year}-${now.month.toString().padLeft(2, '0')}';
        final acadData = await firestoreService.getAcademia(academiaId);
        final pesquisaAtiva = acadData?['pesquisa_satisfacao_ativa'] == true;
        if (mounted) {
          setState(() {
            _reconhecimentoFacialNaAcademia =
                acadData?['reconhecimento_facial_ativo'] == true;
            _consentimentoRosto =
                dados?['consentimento_reconhecimento_facial'] == true;
            _academiaNome = acadData?['nome'] as String?;
            _academiaLogoBase64 = acadData?['logoUrl'] as String?;
          });
        }
        Map<String, dynamic>? template;
        if (pesquisaAtiva) {
          template = await firestoreService.getPesquisaTemplateAtivo(
            academiaId,
          );
        }
        final jaRespondeu = await firestoreService.jaRespondeuPesquisaMes(
          academiaId,
          user.id,
          mes,
          templateId: template?['id'] as String?,
        );
        if (mounted)
          setState(() {
            _pesquisaAtiva = pesquisaAtiva;
            _pesquisaXpRecompensa =
                (acadData?['pesquisa_xp_recompensa'] as num?)?.toInt() ?? 50;
            _pesquisaRespondidaMes = jaRespondeu;
            _pesquisaTemplate = template;
          });
        if (pesquisaAtiva && !jaRespondeu && !_pesquisaAutoAberta) {
          _pesquisaAutoAberta = true;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            Future.delayed(const Duration(milliseconds: 700), () {
              if (mounted) _mostrarPesquisaSatisfacao();
            });
          });
        }
      } catch (_) {}

      if (dados != null) {
        try {
          final results2 = await Future.wait([
            firestoreService.getPresencas(academiaId, alunoId: user.id),
            firestoreService.getMatriculas(
              academiaId,
              alunoId: user.id,
              ativasOnly: true,
            ),
          ]);
          final presencas = (results2[0] as List).cast<Map<String, dynamic>>();
          final matriculas = (results2[1] as List).cast<Map<String, dynamic>>();

          // Conta presenças por turma
          final countPerTurma = <String, int>{};
          for (final p in presencas) {
            final tid = p['turma_id']?.toString() ?? '';
            if (tid.isNotEmpty)
              countPerTurma[tid] = (countPerTurma[tid] ?? 0) + 1;
          }

          // Carrega nome de cada turma em paralelo
          final turmaIds = matriculas
              .map((m) => m['turma_id']?.toString() ?? '')
              .where((id) => id.isNotEmpty)
              .toList();
          final turmaData = await Future.wait(
            turmaIds.map(
              (id) => firestoreService
                  .getTurma(academiaId, id)
                  .catchError((_) => null),
            ),
          );
          final turmasDetalhes = <Map<String, dynamic>>[];
          for (var i = 0; i < turmaIds.length; i++) {
            final turma = turmaData[i] as Map<String, dynamic>?;
            turmasDetalhes.add({
              'turmaId': turmaIds[i],
              'nome': turma?['nome'] ?? '',
              'totalPresencas': countPerTurma[turmaIds[i]] ?? 0,
            });
          }

          if (mounted)
            setState(() {
              _aluno = {...?_aluno, 'turmasDetalhes': turmasDetalhes};
            });
        } catch (_) {}
      }
    } catch (_) {
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  String _stripHtml(String html) {
    return html
        .replaceAll(RegExp(r'<br\s*/?>', caseSensitive: false), '\n')
        .replaceAll(RegExp(r'</p>', caseSensitive: false), '\n\n')
        .replaceAll(RegExp(r'</h[1-6]>', caseSensitive: false), '\n\n')
        .replaceAll(RegExp(r'</li>', caseSensitive: false), '\n')
        .replaceAll(RegExp(r'<[^>]*>'), '')
        .replaceAll(RegExp(r'&nbsp;'), ' ')
        .replaceAll(RegExp(r'&amp;'), '&')
        .replaceAll(RegExp(r'&lt;'), '<')
        .replaceAll(RegExp(r'&gt;'), '>')
        .replaceAll(RegExp(r'\n{3,}'), '\n\n')
        .trim();
  }

  Color _parseHex(String? hex) {
    if (hex == null || hex.isEmpty) return Colors.black;
    try {
      return Color(int.parse(hex.replaceAll('#', '0xFF')));
    } catch (_) {
      return Colors.black;
    }
  }

  Map<String, dynamic>? _primaryFaixaData() {
    final faixasAtuais = _aluno?['faixasAtuais'] as Map<String, dynamic>?;
    if (faixasAtuais == null || faixasAtuais.isEmpty) return null;
    final principalId = _aluno?['faixaPrincipalModalidadeId'] as String?;
    if (principalId != null &&
        principalId.isNotEmpty &&
        faixasAtuais.containsKey(principalId)) {
      return faixasAtuais[principalId] as Map<String, dynamic>?;
    }
    return faixasAtuais.values.first as Map<String, dynamic>?;
  }

  int _faixasCount() {
    final faixasAtuais = _aluno?['faixasAtuais'] as Map<String, dynamic>?;
    return faixasAtuais?.length ?? 0;
  }

  Future<void> _escolherFaixaPrincipal() async {
    final faixasAtuais = _aluno?['faixasAtuais'] as Map<String, dynamic>?;
    if (faixasAtuais == null || faixasAtuais.length <= 1) return;
    final principalAtual = _aluno?['faixaPrincipalModalidadeId'] as String?;

    final modId = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: Colors.transparent,
      isScrollControlled: true,
      builder: (_) => Container(
        decoration: BoxDecoration(
          color: context.c.surfaceContainer,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
        ),
        padding: const EdgeInsets.fromLTRB(24, 16, 24, 32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Center(
              child: Container(
                width: 36,
                height: 4,
                margin: const EdgeInsets.only(bottom: 20),
                decoration: BoxDecoration(
                  color: context.c.outline,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
            Text(
              _l.apPrimaryBelt,
              style: TextStyle(
                color: context.c.onSurface,
                fontSize: 17,
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 4),
            Text(
              _l.apPrimaryBeltHint,
              style: TextStyle(color: context.c.onSurfaceVariant, fontSize: 13),
            ),
            const SizedBox(height: 16),
            ...faixasAtuais.entries.map((entry) {
              final id = entry.key;
              final f = entry.value as Map<String, dynamic>;
              final cor = _parseHex(f['faixaCor'] as String?);
              final corBarra = _parseHex(f['faixaCorBarra'] as String?);
              final grau = (f['grau'] as num?)?.toInt() ?? 0;
              final temGraus = f['faixaTemGraus'] == true || grau > 0;
              final maxGraus = ((f['faixaMaxGraus'] as num?)?.toInt() ?? 0)
                  .clamp(1, 99);
              final grauCores =
                  (f['faixaGrauCores'] as List?)
                      ?.map((c) => _parseHex(c?.toString()))
                      .toList() ??
                  const <Color>[];
              final isPrincipal = id == principalAtual;
              return GestureDetector(
                onTap: () => Navigator.pop(context, id),
                child: Container(
                  margin: const EdgeInsets.only(bottom: 10),
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: isPrincipal
                        ? context.c.primary.withOpacity(0.08)
                        : context.c.surface,
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                      color: isPrincipal
                          ? context.c.primary.withOpacity(0.4)
                          : context.c.outline,
                    ),
                  ),
                  child: Row(
                    children: [
                      BeltBadge(
                        cor: cor,
                        corBarra: corBarra,
                        temGraus: temGraus,
                        grau: grau,
                        maxGraus: maxGraus > 0 ? maxGraus : 4,
                        grauCores: grauCores,
                        height: 14,
                        minWidth: 32,
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              f['modalidadeNome'] as String? ?? '',
                              style: TextStyle(
                                color: context.c.onSurfaceVariant,
                                fontSize: 11,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            Text(
                              grau > 0
                                  ? '${f['faixaNome']} · $grau° Grau'
                                  : (f['faixaNome'] as String? ?? ''),
                              style: TextStyle(
                                color: context.c.onSurface,
                                fontSize: 14,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (isPrincipal)
                        Icon(
                          Icons.check_circle_rounded,
                          color: context.c.primary,
                          size: 20,
                        ),
                    ],
                  ),
                ),
              );
            }),
          ],
        ),
      ),
    );

    if (modId != null && mounted) {
      setState(() {
        _aluno = {...?_aluno, 'faixaPrincipalModalidadeId': modId};
      });
      final user = await AuthStorage.getUser();
      if (user == null || !mounted) return;
      await firestoreService.updateAluno(user.academiaId!, user.id, {
        'faixaPrincipalModalidadeId': modId,
      });
      _load();
    }
  }

  void _mostrarQrCode() {
    showModalBottomSheet(
      context: context,
      backgroundColor: Colors.transparent,
      isScrollControlled: true,
      builder: (_) => const AlunoQrCodeSheet(),
    );
  }

  void _mostrarPesquisaSatisfacao() {
    int notaSelecionada = 0;
    final comentarioCtrl = TextEditingController();
    bool enviando = false;
    bool enviado = false;

    showModalBottomSheet(
      context: context,
      backgroundColor: Colors.transparent,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModal) {
          if (enviado) {
            return Container(
              decoration: BoxDecoration(
                color: context.c.surfaceContainer,
                borderRadius: const BorderRadius.vertical(
                  top: Radius.circular(24),
                ),
              ),
              padding: const EdgeInsets.fromLTRB(24, 20, 24, 40),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Center(
                    child: Container(
                      width: 36,
                      height: 4,
                      margin: const EdgeInsets.only(bottom: 24),
                      decoration: BoxDecoration(
                        color: context.c.outline,
                        borderRadius: BorderRadius.circular(2),
                      ),
                    ),
                  ),
                  Icon(
                    Icons.check_circle_rounded,
                    color: context.sem.success,
                    size: 56,
                  ),
                  const SizedBox(height: 16),
                  Text(
                    _l.apThanksFeedback,
                    style: TextStyle(
                      color: context.c.onSurface,
                      fontSize: 18,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    _pesquisaXpRecompensa > 0
                        ? _l.apXpAdded(_pesquisaXpRecompensa)
                        : _l.apRatingRecorded,
                    style: TextStyle(
                      color: context.c.onSurfaceVariant,
                      fontSize: 13,
                    ),
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            );
          }

          return Container(
            decoration: BoxDecoration(
              color: context.c.surfaceContainer,
              borderRadius: const BorderRadius.vertical(
                top: Radius.circular(24),
              ),
            ),
            padding: EdgeInsets.only(
              left: 24,
              right: 24,
              top: 16,
              bottom: MediaQuery.of(ctx).viewInsets.bottom + 28,
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Center(
                  child: Container(
                    width: 36,
                    height: 4,
                    margin: const EdgeInsets.only(bottom: 20),
                    decoration: BoxDecoration(
                      color: context.c.outline,
                      borderRadius: BorderRadius.circular(2),
                    ),
                  ),
                ),
                Row(
                  children: [
                    Container(
                      width: 38,
                      height: 38,
                      decoration: BoxDecoration(
                        color: context.c.primary.withOpacity(0.12),
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Icon(
                        Icons.star_rounded,
                        color: context.c.primary,
                        size: 20,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            _pesquisaTemplate?['titulo']?.toString() ??
                                _l.psvSatisfactionTitle,
                            style: TextStyle(
                              color: context.c.onSurface,
                              fontSize: 17,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          Text(
                            _pesquisaTemplate?['descricao']?.toString() ??
                                _l.apSurveyQuestion,
                            style: TextStyle(
                              color: context.c.onSurfaceVariant,
                              fontSize: 12,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 24),
                // Estrelas
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: List.generate(5, (i) {
                    final estrela = i + 1;
                    return GestureDetector(
                      onTap: () => setModal(() => notaSelecionada = estrela),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 8),
                        child: Icon(
                          estrela <= notaSelecionada
                              ? Icons.star_rounded
                              : Icons.star_outline_rounded,
                          color: estrela <= notaSelecionada
                              ? context.c.primary
                              : context.c.onSurfaceVariant,
                          size: 44,
                        ),
                      ),
                    );
                  }),
                ),
                const SizedBox(height: 8),
                Center(
                  child: Text(
                    notaSelecionada == 0
                        ? _l.apTapToRate
                        : [
                            '',
                            _l.psvRate1,
                            _l.psvRate2,
                            _l.psvRate3,
                            _l.psvRate4,
                            _l.psvRate5,
                          ][notaSelecionada],
                    style: TextStyle(
                      color: notaSelecionada == 0
                          ? context.c.onSurfaceVariant
                          : context.c.primary,
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                const SizedBox(height: 20),
                // Comentário opcional
                TextField(
                  controller: comentarioCtrl,
                  maxLines: 3,
                  maxLength: 300,
                  style: TextStyle(color: context.c.onSurface, fontSize: 14),
                  decoration: InputDecoration(
                    hintText: _l.apCommentHint,
                    hintStyle: TextStyle(
                      color: context.c.onSurfaceVariant,
                      fontSize: 13,
                    ),
                    filled: true,
                    fillColor: context.c.surface,
                    counterStyle: TextStyle(color: context.c.onSurfaceVariant),
                    contentPadding: const EdgeInsets.all(14),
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
                const SizedBox(height: 16),
                // Botão enviar
                SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: (notaSelecionada == 0 || enviando)
                        ? null
                        : () async {
                            setModal(() => enviando = true);
                            try {
                              final user = await AuthStorage.getUser();
                              if (user == null) {
                                setModal(() => enviando = false);
                                return;
                              }
                              final now = DateTime.now();
                              final mes =
                                  '${now.year}-${now.month.toString().padLeft(2, '0')}';
                              await firestoreService
                                  .addRespostaPesquisa(user.academiaId!, {
                                    'aluno_id': user.id,
                                    'nota': notaSelecionada,
                                    'mes': mes,
                                    if (_pesquisaTemplate != null)
                                      'template_id': _pesquisaTemplate!['id'],
                                    if (comentarioCtrl.text.trim().isNotEmpty)
                                      'comentario': comentarioCtrl.text.trim(),
                                  });
                              if (_pesquisaXpRecompensa > 0) {
                                await firestoreService
                                    .adicionarXp(
                                      user.academiaId!,
                                      user.id,
                                      _pesquisaXpRecompensa,
                                    )
                                    .catchError((_) {});
                              }
                              setModal(() {
                                enviando = false;
                                enviado = true;
                              });
                              if (mounted)
                                setState(() => _pesquisaRespondidaMes = true);
                              await Future.delayed(const Duration(seconds: 2));
                              if (ctx.mounted) Navigator.pop(ctx);
                            } catch (e) {
                              setModal(() => enviando = false);
                              if (ctx.mounted) {
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(
                                    content: Text(_l.apSurveySendError),
                                    backgroundColor: context.sem.danger,
                                    behavior: SnackBarBehavior.floating,
                                  ),
                                );
                              }
                            }
                          },
                    style: FilledButton.styleFrom(
                      backgroundColor: context.c.primary,
                      padding: const EdgeInsets.symmetric(vertical: 14),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                    child: enviando
                        ? const SizedBox(
                            height: 18,
                            width: 18,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : Text(
                            _pesquisaXpRecompensa > 0
                                ? _l.apSendAndEarnXp(_pesquisaXpRecompensa)
                                : _l.apSendRating,
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }

  void _editarPerfil() {
    final nomeCtrl = TextEditingController(
      text: _aluno?['nome'] as String? ?? '',
    );
    final telCtrl = TextEditingController(
      text: _aluno?['telefone'] as String? ?? '',
    );
    bool salvando = false;

    showModalBottomSheet(
      context: context,
      backgroundColor: Colors.transparent,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setModal) => Container(
          decoration: BoxDecoration(
            color: context.c.surfaceContainer,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
          ),
          padding: EdgeInsets.only(
            left: 24,
            right: 24,
            top: 16,
            bottom: MediaQuery.of(ctx).viewInsets.bottom + 28,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Center(
                child: Container(
                  width: 36,
                  height: 4,
                  margin: const EdgeInsets.only(bottom: 20),
                  decoration: BoxDecoration(
                    color: context.c.outline,
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              Row(
                children: [
                  Container(
                    width: 38,
                    height: 38,
                    decoration: BoxDecoration(
                      color: context.c.primary.withOpacity(0.12),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Icon(
                      Icons.person_rounded,
                      color: context.c.primary,
                      size: 20,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Text(
                    _l.apEditProfile,
                    style: TextStyle(
                      color: context.c.onSurface,
                      fontSize: 17,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 20),
              TextField(
                controller: nomeCtrl,
                style: TextStyle(color: context.c.onSurface),
                decoration: InputDecoration(
                  labelText: _l.apFullName,
                  labelStyle: TextStyle(
                    color: context.c.onSurfaceVariant,
                    fontSize: 13,
                  ),
                  prefixIcon: Icon(
                    Icons.badge_rounded,
                    color: context.c.onSurfaceVariant,
                    size: 18,
                  ),
                  filled: true,
                  fillColor: context.c.surface,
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
                    borderSide: BorderSide(
                      color: context.c.primary,
                      width: 1.5,
                    ),
                  ),
                  contentPadding: const EdgeInsets.symmetric(
                    horizontal: 16,
                    vertical: 14,
                  ),
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: telCtrl,
                style: TextStyle(color: context.c.onSurface),
                keyboardType: TextInputType.phone,
                decoration: InputDecoration(
                  labelText: _l.sdPhone,
                  labelStyle: TextStyle(
                    color: context.c.onSurfaceVariant,
                    fontSize: 13,
                  ),
                  prefixIcon: Icon(
                    Icons.phone_rounded,
                    color: context.c.onSurfaceVariant,
                    size: 18,
                  ),
                  filled: true,
                  fillColor: context.c.surface,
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
                    borderSide: BorderSide(
                      color: context.c.primary,
                      width: 1.5,
                    ),
                  ),
                  contentPadding: const EdgeInsets.symmetric(
                    horizontal: 16,
                    vertical: 14,
                  ),
                ),
              ),
              const SizedBox(height: 20),
              SizedBox(
                width: double.infinity,
                child: ElevatedButton(
                  onPressed: salvando
                      ? null
                      : () async {
                          setModal(() => salvando = true);
                          try {
                            final user = await AuthStorage.getUser();
                            if (user == null) return;
                            await firestoreService
                                .updateAluno(user.academiaId!, user.id, {
                                  'nome': nomeCtrl.text.trim(),
                                  'telefone': telCtrl.text.trim().isEmpty
                                      ? null
                                      : telCtrl.text.trim(),
                                });
                            if (!mounted) return;
                            Navigator.pop(ctx);
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(_l.profUpdated),
                                backgroundColor: context.sem.success,
                                behavior: SnackBarBehavior.floating,
                              ),
                            );
                            _load();
                          } catch (_) {
                            if (mounted)
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(
                                  content: Text(_l.commonSaveError),
                                  backgroundColor: context.sem.danger,
                                  behavior: SnackBarBehavior.floating,
                                ),
                              );
                          } finally {
                            setModal(() => salvando = false);
                          }
                        },
                  style: ElevatedButton.styleFrom(
                    backgroundColor: context.c.primary,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 16),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  child: salvando
                      ? const SizedBox(
                          width: 20,
                          height: 20,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.white,
                          ),
                        )
                      : Text(
                          _l.commonSave,
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  // Mesma regra do financeiro do aluno: `Pago`/`Desconsiderado` nunca contam,
  // e uma pendência de mês FUTURO (cobrança já gerada com antecedência) não é
  // "em atraso" hoje — só conta pendência/atraso do mês corrente ou anterior.
  bool get _temMensalidadeAtrasada {
    final now = DateTime.now();
    final mesRefHoje =
        '${now.year.toString().padLeft(4, '0')}-${now.month.toString().padLeft(2, '0')}';
    for (final p in _pagamentos) {
      final status = pagamentoStatusEfetivo(
        rawStatus: p['status'],
        dataVencimento: p['data_vencimento'] ?? p['dataVencimento'],
      );
      if (!pagamentoEhPendenciaAberta(status)) continue;
      if (status == PagamentoStatus.atrasado) return true;
      if (pagamentoMesReferencia(p).compareTo(mesRefHoje) <= 0) return true;
    }
    return false;
  }

  bool _deveExibirBannerAtestado() {
    if (_atestado == null) return true;
    final status = _atestado!['status'] as int? ?? 0;
    if (status == 2 || status == 3) return true;
    if (status == 1) {
      final val = _atestado!['dataValidade'] as String?;
      if (val == null) return false;
      final dt = DateTime.tryParse(val);
      if (dt == null) return false;
      return dt.isBefore(DateTime.now().add(const Duration(days: 7)));
    }
    return false;
  }

  String _labelAtestado() {
    if (_atestado == null) return _l.apCertPending;
    final status = _atestado!['status'] as int? ?? 0;
    if (status == 2) return _l.apCertRejected;
    if (status == 3) return _l.apCertExpired;
    return _l.apCertExpiringSoon;
  }

  Future<void> _sair() async {
    final confirma = await showDialog<bool>(
      context: context,
      builder: (dialogCtx) => AlertDialog(
        backgroundColor: context.c.surfaceContainer,
        title: Text(
          _l.apLogoutTitle,
          style: TextStyle(
            color: context.c.onSurface,
            fontWeight: FontWeight.w800,
          ),
        ),
        content: Text(
          _l.apLogoutBody,
          style: TextStyle(color: context.c.onSurfaceVariant),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogCtx, false),
            child: Text(
              _l.commonCancel,
              style: TextStyle(color: context.c.onSurfaceVariant),
            ),
          ),
          TextButton(
            onPressed: () => Navigator.pop(dialogCtx, true),
            child: Text(
              _l.cfgLogout,
              style: TextStyle(
                color: context.c.onSurface,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ],
      ),
    );
    if (confirma != true || !mounted) return;
    try {
      await FirebaseAuth.instance.signOut();
    } catch (_) {}
    await AuthStorage.clear();
    PlanService.instance.reset();
    if (mounted) context.go('/boas-vindas');
  }

  Future<void> _excluirConta() async {
    final confirma = await showDialog<bool>(
      context: context,
      builder: (dialogCtx) => AlertDialog(
        backgroundColor: context.c.surfaceContainer,
        title: Text(
          _l.cfgDeleteAccountTitle,
          style: TextStyle(
            color: context.c.onSurface,
            fontWeight: FontWeight.w800,
          ),
        ),
        content: Text(
          _l.cfgDeleteAccountBody,
          style: TextStyle(color: context.c.onSurfaceVariant),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogCtx, false),
            child: Text(
              _l.commonCancel,
              style: TextStyle(color: context.c.onSurfaceVariant),
            ),
          ),
          TextButton(
            onPressed: () => Navigator.pop(dialogCtx, true),
            child: Text(
              _l.commonDelete,
              style: TextStyle(
                color: context.sem.danger,
                fontWeight: FontWeight.w700,
              ),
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
      if (mounted) context.go('/boas-vindas');
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(_l.cfgDeleteAccountError),
            backgroundColor: context.sem.danger,
            behavior: SnackBarBehavior.floating,
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return Scaffold(
        backgroundColor: context.c.surface,
        body: Center(
          child: CircularProgressIndicator(color: context.c.primary),
        ),
      );
    }

    final a = _aluno ?? {};
    final nome = a['nome'] as String? ?? '';
    final initials = nome
        .trim()
        .split(RegExp(r'\s+'))
        .take(2)
        .map((w) => w.isNotEmpty ? w[0] : '')
        .join()
        .toUpperCase();
    final primaryFaixa = _primaryFaixaData();
    final faixasCount = _faixasCount();
    final faixaCor = primaryFaixa != null
        ? _parseHex(primaryFaixa['faixaCor'] as String?)
        : context.c.primary;
    final faixaNome =
        primaryFaixa?['faixaNome'] as String? ?? _l.sdNoGraduation;
    final grauAtual = (primaryFaixa?['grau'] as num?)?.toInt() ?? 0;
    final faixaCorBarra = _parseHex(primaryFaixa?['faixaCorBarra'] as String?);
    final faixaTemGraus =
        primaryFaixa?['faixaTemGraus'] == true || grauAtual > 0;
    final maxGrausRaw = (primaryFaixa?['faixaMaxGraus'] as num?)?.toInt() ?? 4;
    final faixaMaxGraus = maxGrausRaw > 0
        ? maxGrausRaw
        : (grauAtual > 0 ? grauAtual : 4);
    final faixaGrauCores =
        (primaryFaixa?['faixaGrauCores'] as List?)
            ?.map((c) => _parseHex(c?.toString()))
            .toList() ??
        const <Color>[];
    final turmasDetalhes = (a['turmasDetalhes'] as List? ?? [])
        .cast<Map<String, dynamic>>();
    final finRaw = a['situacaoFinanceira'] as String?;
    final fin = finRaw == 'EmDia' ? 'Em Dia' : finRaw;
    final parqPreenchido = _parq != null;

    Color finCor() {
      if (fin == 'Inadimplente') return context.sem.danger;
      if (fin == 'Pendente') return context.sem.warning;
      if (fin == 'Em Dia') return context.sem.success;
      return context.c.onSurfaceVariant;
    }

    final beltColor = faixaCor.computeLuminance() > 0.5
        ? context.c.primary
        : faixaCor;
    final accentLight = Color.lerp(beltColor, Colors.white, 0.25)!;

    return Scaffold(
      backgroundColor: context.c.surface,
      body: RefreshIndicator(
        onRefresh: _load,
        color: context.c.primary,
        child: CustomScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          slivers: [
            // ── Hero header ──────────────────────────────────
            SliverToBoxAdapter(
              child: Stack(
                children: [
                  Container(
                    height: 200,
                    decoration: BoxDecoration(
                      gradient: LinearGradient(
                        begin: Alignment.topCenter,
                        end: Alignment.bottomCenter,
                        colors: [
                          beltColor.withOpacity(0.30),
                          context.c.surface,
                        ],
                      ),
                    ),
                  ),
                  SafeArea(
                    child: Column(
                      children: [
                        // Top bar: QR + hamburguer à direita
                        Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 16,
                            vertical: 12,
                          ),
                          child: Row(
                            children: [
                              const Spacer(),
                              GestureDetector(
                                onTap: _mostrarQrCode,
                                child: Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 12,
                                    vertical: 6,
                                  ),
                                  decoration: BoxDecoration(
                                    color: Colors.white.withOpacity(0.08),
                                    borderRadius: BorderRadius.circular(20),
                                    border: Border.all(
                                      color: Colors.white.withOpacity(0.18),
                                    ),
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Icon(
                                        Icons.qr_code_rounded,
                                        size: 14,
                                        color: Colors.white70,
                                      ),
                                      const SizedBox(width: 6),
                                      Text(
                                        _l.apQrAttendance,
                                        style: TextStyle(
                                          color: Colors.white70,
                                          fontSize: 12,
                                          fontWeight: FontWeight.w600,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                              if (_perfis.length > 1) ...[
                                const SizedBox(width: 10),
                                GestureDetector(
                                  onTap: () async {
                                    await mostrarTrocarPerfil(context);
                                    _load();
                                  },
                                  child: Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 12,
                                      vertical: 6,
                                    ),
                                    decoration: BoxDecoration(
                                      color: Colors.white.withOpacity(0.08),
                                      borderRadius: BorderRadius.circular(20),
                                      border: Border.all(
                                        color: Colors.white.withOpacity(0.18),
                                      ),
                                    ),
                                    child: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Icon(
                                          Icons.switch_account_rounded,
                                          size: 14,
                                          color: Colors.white70,
                                        ),
                                        const SizedBox(width: 6),
                                        Text(
                                          _l.apSwitchProfile,
                                          style: TextStyle(
                                            color: Colors.white70,
                                            fontSize: 12,
                                            fontWeight: FontWeight.w600,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ),
                        const SizedBox(height: 4),
                        // Avatar com foto
                        GestureDetector(
                          onTap: _uploadingFoto ? null : _escolherFoto,
                          child: Stack(
                            children: [
                              Container(
                                padding: const EdgeInsets.all(3),
                                decoration: BoxDecoration(
                                  shape: BoxShape.circle,
                                  gradient: LinearGradient(
                                    colors: [
                                      accentLight,
                                      beltColor.withOpacity(0.5),
                                    ],
                                    begin: Alignment.topLeft,
                                    end: Alignment.bottomRight,
                                  ),
                                ),
                                child: () {
                                  final foto = _aluno?['fotoBase64'] as String?;
                                  if (foto != null &&
                                      foto.startsWith('data:')) {
                                    return CircleAvatar(
                                      radius: 46,
                                      backgroundColor:
                                          context.c.surfaceContainer,
                                      backgroundImage: MemoryImage(
                                        base64Decode(foto.split(',').last),
                                      ),
                                    );
                                  }
                                  return CircleAvatar(
                                    radius: 46,
                                    backgroundColor: context.c.surfaceContainer,
                                    child: Text(
                                      initials.isEmpty ? '?' : initials,
                                      style: const TextStyle(
                                        color: Colors.white,
                                        fontSize: 30,
                                        fontWeight: FontWeight.w900,
                                      ),
                                    ),
                                  );
                                }(),
                              ),
                              if (_uploadingFoto)
                                Positioned.fill(
                                  child: Container(
                                    decoration: BoxDecoration(
                                      shape: BoxShape.circle,
                                      color: Colors.black.withOpacity(0.45),
                                    ),
                                    child: Center(
                                      child: SizedBox(
                                        width: 22,
                                        height: 22,
                                        child: CircularProgressIndicator(
                                          strokeWidth: 2,
                                          color: Colors.white,
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              if (!_uploadingFoto)
                                Positioned(
                                  bottom: 2,
                                  right: 2,
                                  child: Container(
                                    padding: const EdgeInsets.all(5),
                                    decoration: BoxDecoration(
                                      color: context.c.primary,
                                      shape: BoxShape.circle,
                                      border: Border.all(
                                        color: context.c.surface,
                                        width: 2,
                                      ),
                                    ),
                                    child: Icon(
                                      Icons.camera_alt_rounded,
                                      size: 12,
                                      color: Colors.white,
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 14),
                        Text(
                          nome.isEmpty ? _l.sdName : nome,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 21,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 8),
                        // Belt badge
                        GestureDetector(
                          onTap: faixasCount > 1
                              ? _escolherFaixaPrincipal
                              : null,
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 16,
                              vertical: 10,
                            ),
                            decoration: BoxDecoration(
                              color: beltColor.withOpacity(0.2),
                              borderRadius: BorderRadius.circular(16),
                              border: Border.all(
                                color: beltColor.withOpacity(0.5),
                              ),
                            ),
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Text(
                                      grauAtual > 0
                                          ? '$faixaNome · ${grauAtual}° Grau'
                                          : faixaNome,
                                      style: TextStyle(
                                        color: accentLight,
                                        fontSize: 13,
                                        fontWeight: FontWeight.w700,
                                      ),
                                    ),
                                    if (faixasCount > 1) ...[
                                      const SizedBox(width: 8),
                                      Container(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 6,
                                          vertical: 2,
                                        ),
                                        decoration: BoxDecoration(
                                          color: Colors.white.withOpacity(0.2),
                                          borderRadius: BorderRadius.circular(
                                            10,
                                          ),
                                        ),
                                        child: Text(
                                          '+${faixasCount - 1}',
                                          style: const TextStyle(
                                            color: Colors.white,
                                            fontSize: 11,
                                            fontWeight: FontWeight.w700,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ],
                                ),
                                const SizedBox(height: 6),
                                BeltBadge(
                                  cor: faixaCor,
                                  corBarra: faixaCorBarra,
                                  temGraus: faixaTemGraus,
                                  grau: grauAtual,
                                  maxGraus: faixaMaxGraus,
                                  grauCores: faixaGrauCores,
                                  height: 14,
                                  minWidth: 52,
                                ),
                                if (faixasCount > 1) ...[
                                  const SizedBox(height: 4),
                                  Text(
                                    _l.apTapToChoose,
                                    style: TextStyle(
                                      color: Colors.white54,
                                      fontSize: 10,
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          ),
                        ),
                        if (_academiaNome != null &&
                            _academiaNome!.trim().isNotEmpty) ...[
                          const SizedBox(height: 10),
                          Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              if (_academiaLogoBase64 != null &&
                                  _academiaLogoBase64!.isNotEmpty)
                                Padding(
                                  padding: const EdgeInsets.only(right: 6),
                                  child: ClipRRect(
                                    borderRadius: BorderRadius.circular(4),
                                    child: Image.memory(
                                      base64Decode(
                                        _academiaLogoBase64!.split(',').last,
                                      ),
                                      width: 16,
                                      height: 16,
                                      fit: BoxFit.cover,
                                      errorBuilder: (_, __, ___) =>
                                          const SizedBox.shrink(),
                                    ),
                                  ),
                                ),
                              Flexible(
                                child: Text(
                                  _academiaNome!,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    color: Colors.white.withOpacity(0.6),
                                    fontSize: 12,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ],
                        const SizedBox(height: 12),
                      ],
                    ),
                  ),
                ],
              ),
            ),

            // ── Mensalidade em atraso ──
            if (_temMensalidadeAtrasada)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                  child: GestureDetector(
                    onTap: () => context.go('/aluno/financeiro'),
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 14,
                      ),
                      decoration: BoxDecoration(
                        color: context.sem.danger.withOpacity(0.08),
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(
                          color: context.sem.danger.withOpacity(0.3),
                        ),
                      ),
                      child: Row(
                        children: [
                          Icon(
                            Icons.credit_card_off_rounded,
                            color: context.sem.danger,
                            size: 20,
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  _l.apTuitionOverdue,
                                  style: TextStyle(
                                    color: context.sem.danger,
                                    fontSize: 13,
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                                Text(
                                  _l.apTuitionOverdueHint,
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
                            color: context.sem.danger,
                            size: 18,
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),

            // ── Banner de atestado médico ──
            if (_deveExibirBannerAtestado())
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
                  child: GestureDetector(
                    onTap: () => Navigator.of(context)
                        .push(
                          MaterialPageRoute(
                            builder: (_) => const AlunoAtestadoScreen(),
                          ),
                        )
                        .then((_) => _load()),
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 14,
                      ),
                      decoration: BoxDecoration(
                        color: context.sem.danger.withOpacity(0.08),
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(
                          color: context.sem.danger.withOpacity(0.35),
                        ),
                      ),
                      child: Row(
                        children: [
                          Icon(
                            Icons.medical_information_rounded,
                            color: context.sem.danger,
                            size: 20,
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  _labelAtestado(),
                                  style: TextStyle(
                                    color: context.sem.danger,
                                    fontSize: 13,
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                                Text(
                                  _l.apTapToResolve,
                                  style: TextStyle(
                                    color: context.c.onSurfaceVariant,
                                    fontSize: 12,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          Icon(
                            Icons.chevron_right,
                            color: context.sem.danger,
                            size: 20,
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),

            // ── Pesquisa de satisfação ──
            if (_pesquisaAtiva && !_pesquisaRespondidaMes)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
                  child: GestureDetector(
                    onTap: () => _mostrarPesquisaSatisfacao(),
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 14,
                      ),
                      decoration: BoxDecoration(
                        color: context.c.primary.withOpacity(0.07),
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(
                          color: context.c.primary.withOpacity(0.35),
                        ),
                      ),
                      child: Row(
                        children: [
                          Icon(
                            Icons.star_rounded,
                            color: context.c.primary,
                            size: 22,
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  _pesquisaTemplate?['titulo']?.toString() ??
                                      _l.apRateYourExperience,
                                  style: TextStyle(
                                    color: context.c.onSurface,
                                    fontSize: 13,
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                                Text(
                                  _l.apEarnXpMonthlySurvey(
                                    _pesquisaXpRecompensa,
                                  ),
                                  style: TextStyle(
                                    color: context.c.onSurfaceVariant,
                                    fontSize: 11,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          Icon(
                            Icons.chevron_right_rounded,
                            color: context.c.primary,
                            size: 18,
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),

            // ── Turmas ──
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 24, 16, 10),
                child: Text(
                  _l.apMyClasses.toUpperCase(),
                  style: TextStyle(
                    color: context.c.onSurfaceVariant,
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 1.2,
                  ),
                ),
              ),
            ),

            if (turmasDetalhes.isEmpty)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: Container(
                    padding: const EdgeInsets.all(16),
                    decoration: BoxDecoration(
                      color: context.c.surfaceContainer,
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(color: context.c.outline),
                    ),
                    child: Text(
                      _l.apNoClasses,
                      style: TextStyle(
                        color: context.c.onSurfaceVariant,
                        fontSize: 13,
                      ),
                    ),
                  ),
                ),
              )
            else
              SliverList(
                delegate: SliverChildBuilderDelegate((_, i) {
                  final t = turmasDetalhes[i];
                  final tNome = t['nome'] as String? ?? '';
                  final presencas = (t['totalPresencas'] as num?)?.toInt() ?? 0;
                  return Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                    child: Container(
                      padding: const EdgeInsets.all(16),
                      decoration: BoxDecoration(
                        color: context.c.surfaceContainer,
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(color: context.c.outline),
                      ),
                      child: Row(
                        children: [
                          Container(
                            width: 40,
                            height: 40,
                            decoration: BoxDecoration(
                              color: beltColor.withOpacity(0.15),
                              borderRadius: BorderRadius.circular(10),
                            ),
                            child: Icon(
                              Icons.groups_rounded,
                              color: beltColor,
                              size: 20,
                            ),
                          ),
                          const SizedBox(width: 14),
                          Expanded(
                            child: Text(
                              tNome,
                              style: TextStyle(
                                color: context.c.onSurface,
                                fontSize: 14,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 5,
                            ),
                            decoration: BoxDecoration(
                              color: beltColor.withOpacity(0.1),
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Column(
                              children: [
                                Text(
                                  '$presencas',
                                  style: TextStyle(
                                    color: beltColor,
                                    fontSize: 15,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                                Text(
                                  _l.apAttendancesCount(presencas),
                                  style: TextStyle(
                                    color: context.c.onSurfaceVariant,
                                    fontSize: 9,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  );
                }, childCount: turmasDetalhes.length),
              ),

            // ── PESEI ──
            const SliverToBoxAdapter(
              child: Padding(
                padding: EdgeInsets.fromLTRB(16, 20, 16, 0),
                child: PeseiCard(),
              ),
            ),

            // ── Aparência e idioma ──
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 24, 16, 10),
                child: Text(
                  _l.settingsAppearanceSection.toUpperCase(),
                  style: TextStyle(
                    color: context.c.onSurfaceVariant,
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 1.2,
                  ),
                ),
              ),
            ),
            const SliverToBoxAdapter(
              child: Padding(
                padding: EdgeInsets.symmetric(horizontal: 16),
                child: AppearanceSettingsCard(showSectionTitle: false),
              ),
            ),
            const SliverToBoxAdapter(
              child: Padding(
                padding: EdgeInsets.fromLTRB(16, 10, 16, 0),
                child: AvisosMenuTile(),
              ),
            ),
            const SliverToBoxAdapter(
              child: Padding(
                padding: EdgeInsets.fromLTRB(16, 10, 16, 0),
                child: OnboardingMenuTile(perfilRaw: 'Aluno'),
              ),
            ),
            if (_biometriaSuportada)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
                  child: Material(
                    color: context.c.surfaceContainerHigh,
                    borderRadius: BorderRadius.circular(12),
                    child: InkWell(
                      borderRadius: BorderRadius.circular(12),
                      onTap: _biometriaAtivada
                          ? _desativarBiometria
                          : _ativarBiometria,
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 14,
                        ),
                        child: Row(
                          children: [
                            Icon(
                              Icons.fingerprint_rounded,
                              size: 20,
                              color: context.sem.goldOnSurface,
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Text(
                                _biometriaAtivada
                                    ? 'Desativar login por Face ID/digital'
                                    : 'Ativar login por Face ID/digital',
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
                  ),
                ),
              ),

            // ── Conta ──
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 24, 16, 10),
                child: Text(
                  _l.cfgAccountSection.toUpperCase(),
                  style: TextStyle(
                    color: context.c.onSurfaceVariant,
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 1.2,
                  ),
                ),
              ),
            ),
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Container(
                  decoration: BoxDecoration(
                    color: context.c.surfaceContainer,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: context.c.outline),
                  ),
                  child: Column(
                    children: [
                      _AlunoActionTile(
                        icon: Icons.edit_outlined,
                        label: _l.apEditData,
                        subtitle: _l.apEditDataHint,
                        onTap: _editarPerfil,
                      ),
                      Divider(height: 1, color: context.c.outline),
                      _AlunoActionTile(
                        icon: Icons.lock_reset_rounded,
                        label: _l.sdResetPassword,
                        subtitle: _l.apResetPasswordHint,
                        onTap: () => context.push('/alterar-senha'),
                      ),
                      Divider(height: 1, color: context.c.outline),
                      _AlunoActionTile(
                        icon: Icons.assignment_turned_in_outlined,
                        label: 'PAR-Q',
                        subtitle: parqPreenchido
                            ? _l.apParqDone
                            : _l.apParqPending,
                        trailingColor: parqPreenchido
                            ? context.sem.success
                            : context.sem.warning,
                        onTap: () =>
                            context.push('/aluno/parq').then((_) => _load()),
                      ),
                      Divider(height: 1, color: context.c.outline),
                      _AlunoActionTile(
                        icon: Icons.logout_rounded,
                        label: _l.cfgLogoutBtn,
                        subtitle: _l.apLogoutHint,
                        onTap: _sair,
                      ),
                    ],
                  ),
                ),
              ),
            ),

            // ── Privacidade (só aparece se a academia ativou o recurso) ──
            if (kFeatureReconhecimentoFacialAtiva &&
                _reconhecimentoFacialNaAcademia) ...[
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 24, 16, 10),
                  child: Text(
                    _l.apPrivacySection.toUpperCase(),
                    style: TextStyle(
                      color: context.c.onSurfaceVariant,
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 1.2,
                    ),
                  ),
                ),
              ),
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: Container(
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: context.c.surfaceContainer,
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(color: context.c.outline),
                    ),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Icon(
                          Icons.face_retouching_natural_rounded,
                          color: context.c.onSurfaceVariant,
                          size: 22,
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                _l.apFaceRecognitionConsent,
                                style: TextStyle(
                                  color: context.c.onSurface,
                                  fontSize: 14,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              const SizedBox(height: 4),
                              Text(
                                _l.apFaceRecognitionConsentHint,
                                style: TextStyle(
                                  color: context.c.onSurfaceVariant,
                                  fontSize: 12,
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 8),
                        _salvandoConsentimentoRosto
                            ? const SizedBox(
                                width: 24,
                                height: 24,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2.4,
                                ),
                              )
                            : Switch(
                                value: _consentimentoRosto,
                                onChanged: _alterarConsentimentoRosto,
                                activeThumbColor: Colors.white,
                                activeTrackColor: context.c.primary,
                                inactiveThumbColor: context.c.surface,
                                inactiveTrackColor: context.c.outline,
                              ),
                      ],
                    ),
                  ),
                ),
              ),
            ],

            // ── Legal ──
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 24, 16, 10),
                child: Text(
                  _l.apLegal.toUpperCase(),
                  style: TextStyle(
                    color: context.c.onSurfaceVariant,
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 1.2,
                  ),
                ),
              ),
            ),
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Container(
                  decoration: BoxDecoration(
                    color: context.c.surfaceContainer,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: context.c.outline),
                  ),
                  child: Column(
                    children: [
                      _AlunoLegalTile(
                        icon: Icons.privacy_tip_outlined,
                        label: _l.cfgPrivacy,
                        subtitle: _l.apPrivacyHint,
                        url: 'https://senseimanager.com.br/privacidade',
                      ),
                      Divider(height: 1, color: context.c.outline),
                      _AlunoLegalTile(
                        icon: Icons.gavel_rounded,
                        label: _l.cfgTerms,
                        subtitle: _l.apTermsHint,
                        url: 'https://senseimanager.com.br/termos',
                      ),
                    ],
                  ),
                ),
              ),
            ),

            // ── Zona de perigo ──
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 28, 16, 10),
                child: Text(
                  _l.apDeleteAccountSection.toUpperCase(),
                  style: TextStyle(
                    color: context.sem.danger.withOpacity(0.8),
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    letterSpacing: 1.2,
                  ),
                ),
              ),
            ),
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Container(
                  decoration: BoxDecoration(
                    color: context.sem.danger.withOpacity(0.06),
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(
                      color: context.sem.danger.withOpacity(0.3),
                    ),
                  ),
                  child: _AlunoActionTile(
                    icon: Icons.delete_forever_rounded,
                    label: _l.cfgDeleteAccountBtn,
                    subtitle: _l.apDeleteAccountHint,
                    danger: true,
                    onTap: _excluirConta,
                  ),
                ),
              ),
            ),

            const SliverToBoxAdapter(child: AppVersionLabel()),
            const SliverToBoxAdapter(child: SizedBox(height: 16)),
          ],
        ),
      ),
    );
  }
}

class _AlunoActionTile extends StatelessWidget {
  final IconData icon;
  final String label;
  final String subtitle;
  final VoidCallback onTap;
  final bool danger;
  final Color? trailingColor;

  const _AlunoActionTile({
    required this.icon,
    required this.label,
    required this.subtitle,
    required this.onTap,
    this.danger = false,
    this.trailingColor,
  });

  @override
  Widget build(BuildContext context) {
    final cor = danger ? context.sem.danger : context.c.primary;
    return ListTile(
      leading: Icon(icon, color: cor, size: 22),
      title: Text(
        label,
        style: TextStyle(
          color: danger ? context.sem.danger : context.c.onSurface,
          fontSize: 14,
          fontWeight: FontWeight.w600,
        ),
      ),
      subtitle: Text(
        subtitle,
        style: TextStyle(color: context.c.onSurfaceVariant, fontSize: 12),
      ),
      trailing: Icon(
        Icons.chevron_right_rounded,
        color: trailingColor ?? context.c.onSurfaceVariant,
        size: 18,
      ),
      onTap: onTap,
    );
  }
}

class _AlunoLegalTile extends StatelessWidget {
  final IconData icon;
  final String label;
  final String subtitle;
  final String url;
  const _AlunoLegalTile({
    required this.icon,
    required this.label,
    required this.subtitle,
    required this.url,
  });

  @override
  Widget build(BuildContext context) {
    return ListTile(
      leading: Icon(icon, color: context.c.primary, size: 22),
      title: Text(
        label,
        style: TextStyle(
          color: context.c.onSurface,
          fontSize: 14,
          fontWeight: FontWeight.w600,
        ),
      ),
      subtitle: Text(
        subtitle,
        style: TextStyle(color: context.c.onSurfaceVariant, fontSize: 12),
      ),
      trailing: Icon(
        Icons.open_in_new_rounded,
        color: context.c.onSurfaceVariant,
        size: 16,
      ),
      onTap: () async {
        final uri = Uri.parse(url);
        if (await canLaunchUrl(uri))
          launchUrl(uri, mode: LaunchMode.externalApplication);
      },
    );
  }
}
