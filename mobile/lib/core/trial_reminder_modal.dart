import 'package:flutter/material.dart';

import 'paywall_modal.dart';
import 'plan_service.dart';
import 'theme/context_ext.dart';

/// Lembrete que aparece a cada [TrialReminderService.intervalDays] durante o
/// trial, para quem está gostando do app mas esqueceria de assinar sozinho
/// antes do bloqueio final.
Future<void> mostrarLembreteTrial(BuildContext context) async {
  final dias = PlanService.instance.daysLeftInTrial;
  final assinar = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      backgroundColor: ctx.c.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      icon: Icon(
        Icons.workspace_premium_rounded,
        color: ctx.c.primary,
        size: 40,
      ),
      title: const Text(
        'Como está sendo o teste grátis?',
        textAlign: TextAlign.center,
      ),
      content: Text(
        dias > 0
            ? 'Faltam $dias dia${dias == 1 ? '' : 's'} do seu teste grátis do '
                  'Sensei Manager. Se já está ajudando a sua academia, '
                  'aproveite para assinar agora e não perder o acesso quando '
                  'o teste acabar.'
            : 'Seu teste grátis está no fim. Assine agora para não perder o '
                  'acesso.',
        textAlign: TextAlign.center,
      ),
      actionsAlignment: MainAxisAlignment.center,
      actions: [
        TextButton(
          onPressed: () => Navigator.of(ctx).pop(false),
          child: const Text('Ainda quero testar'),
        ),
        FilledButton(
          onPressed: () => Navigator.of(ctx).pop(true),
          child: const Text('Assinar agora'),
        ),
      ],
    ),
  );
  if (!context.mounted) return;
  if (assinar == true) {
    await mostrarPaywall(context);
  }
}
