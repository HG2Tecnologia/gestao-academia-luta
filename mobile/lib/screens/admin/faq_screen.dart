import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../core/theme/context_ext.dart';

/// Ícones que o Gabriel pode usar no campo `categoria_icone` dos documentos
/// em `faq_itens` — chave livre (string) pra não precisar de app novo pra
/// cada ícone diferente. Categoria com ícone desconhecido/ausente cai no
/// ícone genérico (`Icons.help_outline_rounded`), nunca quebra.
const _iconesFaq = <String, IconData>{
  'alunos': Icons.people_alt_rounded,
  'turmas': Icons.groups_rounded,
  'equipe': Icons.badge_rounded,
  'modalidades': Icons.sports_martial_arts_rounded,
  'faixas': Icons.military_tech_rounded,
  'financeiro': Icons.payments_rounded,
  'noticias': Icons.newspaper_rounded,
  'relatorios': Icons.fact_check_rounded,
  'configuracoes': Icons.settings_rounded,
  'ranking': Icons.leaderboard_rounded,
};

IconData _resolverIcone(String? chave) =>
    _iconesFaq[chave] ?? Icons.help_outline_rounded;

class _FaqBotao {
  final String label;
  final String url;
  const _FaqBotao(this.label, this.url);
}

class _FaqItem {
  final String id;
  final String pergunta;
  final String texto;
  final String? videoUrl;
  final List<_FaqBotao> botoes;
  const _FaqItem({
    required this.id,
    required this.pergunta,
    required this.texto,
    this.videoUrl,
    this.botoes = const [],
  });

  factory _FaqItem.fromDoc(QueryDocumentSnapshot<Map<String, dynamic>> doc) {
    final d = doc.data();
    final botoesRaw = d['botoes'] as List? ?? const [];
    return _FaqItem(
      id: doc.id,
      pergunta: d['pergunta'] as String? ?? '',
      texto: d['texto'] as String? ?? '',
      videoUrl: (d['video_url'] as String?)?.trim().isNotEmpty == true
          ? (d['video_url'] as String).trim()
          : null,
      botoes: botoesRaw
          .whereType<Map>()
          .map(
            (b) => _FaqBotao(
              (b['label'] as String? ?? '').trim(),
              (b['url'] as String? ?? '').trim(),
            ),
          )
          .where((b) => b.label.isNotEmpty && b.url.isNotEmpty)
          .toList(),
    );
  }

  bool combina(String busca) {
    if (busca.isEmpty) return true;
    final alvo = busca.toLowerCase();
    return pergunta.toLowerCase().contains(alvo) ||
        texto.toLowerCase().contains(alvo);
  }
}

class _FaqCategoria {
  final String titulo;
  final IconData icone;
  final int ordem;
  final List<_FaqItem> itens;
  const _FaqCategoria(this.titulo, this.icone, this.ordem, this.itens);
}

/// Extrai o ID de um vídeo do YouTube de formatos comuns de link, pra montar
/// a thumbnail sem precisar de nenhuma API (`img.youtube.com/vi/<id>/...`).
String? _youtubeId(String url) {
  final patterns = [
    RegExp(r'youtu\.be/([A-Za-z0-9_-]{6,})'),
    RegExp(r'[?&]v=([A-Za-z0-9_-]{6,})'),
    RegExp(r'youtube\.com/embed/([A-Za-z0-9_-]{6,})'),
  ];
  for (final p in patterns) {
    final m = p.firstMatch(url);
    if (m != null) return m.group(1);
  }
  return null;
}

Future<void> _abrirLink(String url) async {
  final uri = Uri.tryParse(url);
  if (uri == null) return;
  await launchUrl(uri, mode: LaunchMode.externalApplication);
}

class AdminFaqScreen extends StatefulWidget {
  const AdminFaqScreen({super.key});

  @override
  State<AdminFaqScreen> createState() => _AdminFaqScreenState();
}

class _AdminFaqScreenState extends State<AdminFaqScreen> {
  final _buscaCtrl = TextEditingController();
  String _busca = '';
  bool _whatsAtivo = false;
  String _whatsLink = '';

  @override
  void initState() {
    super.initState();
    _carregarConfigWhatsapp();
  }

  Future<void> _carregarConfigWhatsapp() async {
    try {
      final doc = await FirebaseFirestore.instance
          .collection('config')
          .doc('whatsapp_faq')
          .get();
      final d = doc.data();
      if (d == null || !mounted) return;
      setState(() {
        _whatsAtivo = d['ativo'] == true;
        _whatsLink = (d['link'] as String? ?? '').trim();
      });
    } catch (_) {
      // Botão flutuante é só um extra — nunca trava o FAQ.
    }
  }

  @override
  void dispose() {
    _buscaCtrl.dispose();
    super.dispose();
  }

  Future<void> _confirmarAbrirWhatsapp(BuildContext context) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: context.c.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(20),
          side: BorderSide(color: context.c.primary, width: 1.5),
        ),
        title: const Text('Entrar no grupo de transmissão'),
        content: const Text(
          'Você vai ser direcionado para o WhatsApp, onde pode entrar na '
          'nossa lista de transmissão — é por lá que avisamos sobre '
          'novidades, correções e outras informações importantes.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Fechar'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Seguir para o WhatsApp'),
          ),
        ],
      ),
    );
    if (ok == true) await _abrirLink(_whatsLink);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: context.c.surface,
      appBar: AppBar(
        backgroundColor: context.c.surfaceContainer,
        foregroundColor: context.c.onSurface,
        title: const Text(
          'FAQ — Como usar o app',
          style: TextStyle(fontSize: 16),
        ),
      ),
      floatingActionButton: _whatsAtivo && _whatsLink.isNotEmpty
          ? FloatingActionButton.extended(
              backgroundColor: const Color(0xFF25D366),
              onPressed: () => _confirmarAbrirWhatsapp(context),
              icon: const FaIcon(
                FontAwesomeIcons.whatsapp,
                color: Colors.white,
                size: 20,
              ),
              label: const Text(
                'Entrar no grupo de transmissão',
                style: TextStyle(
                  color: Colors.white,
                  fontWeight: FontWeight.w700,
                ),
              ),
            )
          : null,
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
            child: TextField(
              controller: _buscaCtrl,
              onChanged: (v) => setState(() => _busca = v.trim()),
              decoration: InputDecoration(
                hintText: 'Buscar (ex.: criar aluno, financeiro...)',
                prefixIcon: const Icon(Icons.search_rounded),
                filled: true,
                fillColor: context.c.surfaceContainer,
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                  borderSide: BorderSide.none,
                ),
              ),
            ),
          ),
          Expanded(
            child: StreamBuilder<QuerySnapshot<Map<String, dynamic>>>(
              stream: FirebaseFirestore.instance
                  .collection('faq_itens')
                  .snapshots(),
              builder: (context, snap) {
                if (snap.connectionState == ConnectionState.waiting) {
                  return Center(
                    child: CircularProgressIndicator(color: context.c.primary),
                  );
                }
                if (snap.hasError) {
                  return Center(
                    child: Text(
                      'Não foi possível carregar o FAQ agora.',
                      style: TextStyle(color: context.c.onSurfaceVariant),
                    ),
                  );
                }
                final docs = snap.data?.docs ?? const [];
                final categorias = _agrupar(docs);
                if (categorias.isEmpty) {
                  return Center(
                    child: Text(
                      _busca.isEmpty
                          ? 'Nenhum conteúdo de FAQ cadastrado ainda.'
                          : 'Nada encontrado para "$_busca".',
                      style: TextStyle(color: context.c.onSurfaceVariant),
                    ),
                  );
                }
                return ListView.builder(
                  padding: EdgeInsets.fromLTRB(
                    12,
                    0,
                    12,
                    // Espaço extra no fim pra última categoria expandida não
                    // ficar escondida atrás do FAB do WhatsApp nem da barra
                    // de navegação do sistema (visto no Android do sócio).
                    24 + MediaQuery.of(context).padding.bottom + 72,
                  ),
                  itemCount: categorias.length,
                  itemBuilder: (_, i) =>
                      _CategoriaCard(categoria: categorias[i], busca: _busca),
                );
              },
            ),
          ),
        ],
      ),
    );
  }

  List<_FaqCategoria> _agrupar(
    List<QueryDocumentSnapshot<Map<String, dynamic>>> docs,
  ) {
    final porCategoria = <String, List<Map<String, dynamic>>>{};
    final ordemCategoria = <String, int>{};
    final iconeCategoria = <String, String?>{};
    for (var i = 0; i < docs.length; i++) {
      final d = docs[i].data();
      if (d['ativo'] == false) continue;
      final cat = (d['categoria'] as String? ?? '').trim();
      if (cat.isEmpty) continue;
      porCategoria.putIfAbsent(cat, () => []).add({
        '_doc': docs[i],
        'ordem': (d['ordem'] as num?)?.toInt() ?? i,
      });
      ordemCategoria.putIfAbsent(
        cat,
        () => (d['categoria_ordem'] as num?)?.toInt() ?? i,
      );
      iconeCategoria.putIfAbsent(cat, () => d['categoria_icone'] as String?);
    }

    final categorias = porCategoria.entries.map((e) {
      final itensOrdenados = e.value
        ..sort(
          (a, b) => (a['ordem'] as int).compareTo(b['ordem'] as int),
        );
      final itens = itensOrdenados
          .map(
            (m) => _FaqItem.fromDoc(
              m['_doc'] as QueryDocumentSnapshot<Map<String, dynamic>>,
            ),
          )
          .where((i) => i.combina(_busca))
          .toList();
      return _FaqCategoria(
        e.key,
        _resolverIcone(iconeCategoria[e.key]),
        ordemCategoria[e.key] ?? 0,
        itens,
      );
    }).where((c) => c.itens.isNotEmpty).toList();

    categorias.sort((a, b) => a.ordem.compareTo(b.ordem));
    return categorias;
  }
}

class _CategoriaCard extends StatelessWidget {
  const _CategoriaCard({required this.categoria, required this.busca});

  final _FaqCategoria categoria;
  final String busca;

  @override
  Widget build(BuildContext context) {
    return Theme(
      data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
      child: ExpansionTile(
        initiallyExpanded: busca.isNotEmpty,
        leading: Icon(categoria.icone, color: context.c.primary),
        title: Text(
          categoria.titulo,
          style: TextStyle(
            fontWeight: FontWeight.w700,
            color: context.c.onSurface,
          ),
        ),
        children: [
          for (final item in categoria.itens)
            ExpansionTile(
              initiallyExpanded: busca.isNotEmpty,
              title: Text(
                item.pergunta,
                style: TextStyle(fontSize: 13.5, color: context.c.onSurface),
              ),
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 0, 16, 16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (item.texto.isNotEmpty)
                        Text(
                          item.texto,
                          style: TextStyle(
                            color: context.c.onSurfaceVariant,
                            fontSize: 13,
                            height: 1.4,
                          ),
                        ),
                      if (item.videoUrl != null) ...[
                        const SizedBox(height: 12),
                        _VideoCard(url: item.videoUrl!),
                      ],
                      if (item.botoes.isNotEmpty) ...[
                        const SizedBox(height: 12),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            for (final b in item.botoes)
                              OutlinedButton.icon(
                                onPressed: () => _abrirLink(b.url),
                                icon: const Icon(
                                  Icons.open_in_new_rounded,
                                  size: 16,
                                ),
                                label: Text(b.label),
                              ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
        ],
      ),
    );
  }
}

class _VideoCard extends StatelessWidget {
  const _VideoCard({required this.url});

  final String url;

  @override
  Widget build(BuildContext context) {
    final id = _youtubeId(url);
    return InkWell(
      borderRadius: BorderRadius.circular(12),
      onTap: () => _abrirLink(url),
      child: Container(
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          color: context.c.surfaceContainerHigh,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: context.c.outlineVariant),
        ),
        child: Stack(
          alignment: Alignment.center,
          children: [
            AspectRatio(
              aspectRatio: 16 / 9,
              child: id != null
                  ? Image.network(
                      'https://img.youtube.com/vi/$id/hqdefault.jpg',
                      fit: BoxFit.cover,
                      errorBuilder: (_, __, ___) => Container(
                        color: context.c.surfaceContainerHigh,
                      ),
                    )
                  : Container(color: context.c.surfaceContainerHigh),
            ),
            Container(
              width: 52,
              height: 52,
              decoration: const BoxDecoration(
                color: Colors.black54,
                shape: BoxShape.circle,
              ),
              child: const Icon(
                Icons.play_arrow_rounded,
                color: Colors.white,
                size: 32,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
