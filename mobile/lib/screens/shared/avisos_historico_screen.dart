import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';
import '../../core/avisos_service.dart';
import '../../core/theme/context_ext.dart';

/// Tile reutilizável pra abrir o histórico de avisos manualmente (Perfil /
/// Configurações) — substitui o antigo `ReleaseNotesMenuTile`.
class AvisosMenuTile extends StatelessWidget {
  const AvisosMenuTile({super.key});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: context.c.surfaceContainerHigh,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => const AvisosHistoricoScreen()),
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
          child: Row(
            children: [
              Icon(
                Icons.auto_awesome_rounded,
                size: 20,
                color: context.sem.goldOnSurface,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  'Avisos e novidades',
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

/// Lista todos os avisos publicados (não só os pendentes) — substitui o
/// antigo modal estático de "novidades da versão" que vivia em
/// Configurações/Perfil.
class AvisosHistoricoScreen extends StatelessWidget {
  const AvisosHistoricoScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: context.c.surface,
      appBar: AppBar(
        backgroundColor: context.c.surfaceContainer,
        foregroundColor: context.c.onSurface,
        title: const Text('Avisos e novidades', style: TextStyle(fontSize: 16)),
      ),
      body: StreamBuilder<QuerySnapshot<Map<String, dynamic>>>(
        stream: FirebaseFirestore.instance
            .collection('avisos')
            .where('ativo', isEqualTo: true)
            .snapshots(),
        builder: (context, snap) {
          if (snap.connectionState == ConnectionState.waiting) {
            return Center(
              child: CircularProgressIndicator(color: context.c.primary),
            );
          }
          final avisos = (snap.data?.docs ?? const [])
              .map(Aviso.fromDoc)
              .whereType<Aviso>()
              .toList()
            ..sort((a, b) => b.publicadoEm.compareTo(a.publicadoEm));
          if (avisos.isEmpty) {
            return Center(
              child: Text(
                'Nenhum aviso publicado ainda.',
                style: TextStyle(color: context.c.onSurfaceVariant),
              ),
            );
          }
          return ListView.separated(
            padding: const EdgeInsets.all(16),
            itemCount: avisos.length,
            separatorBuilder: (_, __) => const SizedBox(height: 10),
            itemBuilder: (_, i) {
              final a = avisos[i];
              return Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: context.c.surfaceContainerHigh,
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(color: context.c.outlineVariant),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(a.icone, color: context.c.primary, size: 22),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            a.titulo,
                            style: TextStyle(
                              color: context.c.onSurface,
                              fontWeight: FontWeight.w700,
                              fontSize: 14,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            a.texto,
                            style: TextStyle(
                              color: context.c.onSurfaceVariant,
                              fontSize: 13,
                              height: 1.35,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              );
            },
          );
        },
      ),
    );
  }
}
