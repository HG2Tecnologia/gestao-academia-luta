import 'dart:convert';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:url_launcher/url_launcher.dart';
import 'theme/context_ext.dart';

/// Substitui o antigo modal fixo de "novidades da versão"
/// (`whats_new_service.dart` + `release_notes.dart`) por um sistema
/// totalmente alimentado pelo Firestore (coleção `avisos`) — dá pra publicar
/// um aviso novo (ou editar um já visto, que volta a aparecer) sem precisar
/// subir versão nova do app.
enum AvisoPerfil { aluno, academia }

AvisoPerfil avisoPerfilForRole(String? perfil) =>
    perfil == 'Aluno' ? AvisoPerfil.aluno : AvisoPerfil.academia;

const _iconesAviso = <String, IconData>{
  'versao': Icons.auto_awesome_rounded,
  'novidade': Icons.celebration_rounded,
  'correcao': Icons.build_rounded,
  'informacao': Icons.info_rounded,
  'whatsapp': Icons.chat_rounded,
};

IconData _resolverIconeAviso(String? chave) =>
    _iconesAviso[chave] ?? Icons.campaign_rounded;

({Color Function(BuildContext) cor, String label}) _tagInfo(String tag) {
  switch (tag) {
    case 'versao':
      return (cor: (c) => c.sem.info, label: 'Versão');
    case 'novidade':
      return (cor: (c) => c.sem.success, label: 'Novidade');
    case 'correcao':
      return (cor: (c) => c.sem.warning, label: 'Correção');
    case 'informacao':
      return (cor: (c) => c.sem.goldOnSurface, label: 'Informação');
    default:
      return (
        cor: (c) => c.sem.goldOnSurface,
        label: tag.isEmpty ? 'Aviso' : tag,
      );
  }
}

class AvisoBotao {
  final String label;
  final String? url;
  final String? rota;
  const AvisoBotao({required this.label, this.url, this.rota});
}

class Aviso {
  final String id;
  final DateTime publicadoEm;
  final String audiencia; // 'todos' | 'aluno' | 'academia'
  final IconData icone;
  final String tag;
  final String titulo;
  final String texto;
  final AvisoBotao principal;
  final AvisoBotao? secundario;

  const Aviso({
    required this.id,
    required this.publicadoEm,
    required this.audiencia,
    required this.icone,
    required this.tag,
    required this.titulo,
    required this.texto,
    required this.principal,
    this.secundario,
  });

  bool visivelPara(AvisoPerfil perfil) {
    if (audiencia == 'todos') return true;
    if (perfil == AvisoPerfil.aluno) return audiencia == 'aluno';
    return audiencia == 'academia';
  }

  static Aviso? fromDoc(QueryDocumentSnapshot<Map<String, dynamic>> doc) {
    final d = doc.data();
    final ts = d['publicado_em'];
    final publicadoEm = ts is Timestamp ? ts.toDate() : null;
    if (publicadoEm == null) return null;
    return Aviso(
      id: doc.id,
      publicadoEm: publicadoEm,
      audiencia: d['audiencia'] as String? ?? 'todos',
      icone: _resolverIconeAviso(d['icone'] as String?),
      tag: d['tag'] as String? ?? '',
      titulo: d['titulo'] as String? ?? '',
      texto: d['texto'] as String? ?? '',
      principal: AvisoBotao(
        label: d['botao_principal_label'] as String? ?? 'Entendi',
        url: (d['botao_principal_url'] as String?)?.trim().isNotEmpty == true
            ? (d['botao_principal_url'] as String).trim()
            : null,
        rota: (d['botao_principal_rota'] as String?)?.trim().isNotEmpty == true
            ? (d['botao_principal_rota'] as String).trim()
            : null,
      ),
      secundario: (d['botao_secundario_label'] as String?)?.isNotEmpty == true
          ? AvisoBotao(
              label: d['botao_secundario_label'] as String,
              url: (d['botao_secundario_url'] as String?)?.trim().isNotEmpty ==
                      true
                  ? (d['botao_secundario_url'] as String).trim()
                  : null,
              rota:
                  (d['botao_secundario_rota'] as String?)?.trim().isNotEmpty ==
                      true
                  ? (d['botao_secundario_rota'] as String).trim()
                  : null,
            )
          : null,
    );
  }
}

abstract final class AvisosService {
  static const _prefKey = 'avisos_vistos_v1';

  static Future<Map<String, String>> _lerVistos() async {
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

  static Future<void> _marcarVisto(Aviso aviso) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final vistos = await _lerVistos();
      vistos[aviso.id] = aviso.publicadoEm.toIso8601String();
      await prefs.setString(_prefKey, jsonEncode(vistos));
    } catch (_) {
      // Pior caso: o aviso aparece de novo na próxima vez — não é crítico.
    }
  }

  static Future<List<Aviso>> _buscarTodos() async {
    final snap = await FirebaseFirestore.instance
        .collection('avisos')
        .where('ativo', isEqualTo: true)
        .get();
    final avisos = snap.docs
        .map(Aviso.fromDoc)
        .whereType<Aviso>()
        .toList();
    avisos.sort((a, b) => a.publicadoEm.compareTo(b.publicadoEm));
    return avisos;
  }

  /// Chamado no `initState` dos shells. Mostra em sequência (passo a passo)
  /// todos os avisos ainda não vistos (ou editados depois da última vez que
  /// foram vistos) pro perfil logado.
  static Future<void> checkAndShow(
    BuildContext context, {
    required AvisoPerfil perfil,
  }) async {
    try {
      final todos = await _buscarTodos();
      final visiveis = todos.where((a) => a.visivelPara(perfil)).toList();
      if (visiveis.isEmpty) return;

      final vistos = await _lerVistos();
      final pendentes = visiveis
          .where((a) => vistos[a.id] != a.publicadoEm.toIso8601String())
          .toList();
      if (pendentes.isEmpty || !context.mounted) return;

      await showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (_) =>
            _AvisoStepDialog(avisos: pendentes, rootContext: context),
      );
    } catch (_) {
      // Nunca bloqueia o uso do app.
    }
  }
}

Future<void> _abrirLinkAviso(String url) async {
  final uri = Uri.tryParse(url);
  if (uri == null) return;
  await launchUrl(uri, mode: LaunchMode.externalApplication);
}

class _AvisoStepDialog extends StatefulWidget {
  const _AvisoStepDialog({required this.avisos, required this.rootContext});

  final List<Aviso> avisos;
  final BuildContext rootContext;

  @override
  State<_AvisoStepDialog> createState() => _AvisoStepDialogState();
}

class _AvisoStepDialogState extends State<_AvisoStepDialog> {
  int _indice = 0;

  Future<void> _responder(AvisoBotao botao) async {
    await AvisosService._marcarVisto(widget.avisos[_indice]);
    if (botao.rota != null) {
      if (!mounted) return;
      Navigator.of(context).maybePop();
      if (widget.rootContext.mounted) {
        widget.rootContext.push(botao.rota!);
      }
      return;
    }
    if (botao.url != null) await _abrirLinkAviso(botao.url!);
    if (!mounted) return;
    if (_indice < widget.avisos.length - 1) {
      setState(() => _indice++);
    } else {
      Navigator.of(context).maybePop();
    }
  }

  @override
  Widget build(BuildContext context) {
    final aviso = widget.avisos[_indice];
    final tag = _tagInfo(aviso.tag);
    final media = MediaQuery.of(context);

    return Dialog(
      backgroundColor: context.c.surface,
      surfaceTintColor: Colors.transparent,
      insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(24),
        side: BorderSide(color: context.c.primary, width: 1.5),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxWidth: 460,
          maxHeight: media.size.height * 0.86,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 20, 12, 12),
              child: Row(
                children: [
                  Container(
                    width: 44,
                    height: 44,
                    decoration: BoxDecoration(
                      color: tag.cor(context).withValues(alpha: 0.14),
                      borderRadius: BorderRadius.circular(14),
                    ),
                    child: Icon(aviso.icone, color: tag.cor(context)),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 2,
                          ),
                          decoration: BoxDecoration(
                            color: tag.cor(context).withValues(alpha: 0.14),
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            tag.label,
                            style: TextStyle(
                              color: tag.cor(context),
                              fontSize: 10,
                              fontWeight: FontWeight.w800,
                              letterSpacing: 0.5,
                            ),
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          aviso.titulo,
                          style: TextStyle(
                            color: context.c.onSurface,
                            fontSize: 18,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ],
                    ),
                  ),
                  if (widget.avisos.length > 1)
                    Padding(
                      padding: const EdgeInsets.only(left: 8),
                      child: Text(
                        '${_indice + 1}/${widget.avisos.length}',
                        style: TextStyle(
                          color: context.c.onSurfaceVariant,
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                ],
              ),
            ),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(20, 0, 20, 16),
                child: Text(
                  aviso.texto,
                  style: TextStyle(
                    color: context.c.onSurfaceVariant,
                    fontSize: 14,
                    height: 1.45,
                  ),
                ),
              ),
            ),
            Padding(
              padding: EdgeInsets.fromLTRB(
                16,
                0,
                16,
                16 + media.padding.bottom,
              ),
              child: Row(
                children: [
                  if (aviso.secundario != null) ...[
                    Expanded(
                      child: OutlinedButton(
                        onPressed: () => _responder(aviso.secundario!),
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size.fromHeight(50),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(14),
                          ),
                        ),
                        child: Text(aviso.secundario!.label),
                      ),
                    ),
                    const SizedBox(width: 10),
                  ],
                  Expanded(
                    flex: aviso.secundario != null ? 1 : 1,
                    child: FilledButton(
                      onPressed: () => _responder(aviso.principal),
                      style: FilledButton.styleFrom(
                        backgroundColor: context.c.primary,
                        foregroundColor: context.c.onPrimary,
                        minimumSize: const Size.fromHeight(50),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(14),
                        ),
                      ),
                      child: Text(
                        aviso.principal.label,
                        style: const TextStyle(fontWeight: FontWeight.w800),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
