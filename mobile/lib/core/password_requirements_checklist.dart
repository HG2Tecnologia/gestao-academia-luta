import 'package:flutter/material.dart';
import 'password_policy.dart';
import 'theme/context_ext.dart';

/// Lista de critérios da senha com check/x em tempo real — mostra pro usuário
/// o que já atende e o que falta, enquanto ele digita.
class PasswordRequirementsChecklist extends StatelessWidget {
  const PasswordRequirementsChecklist({
    super.key,
    required this.senha,
    this.useL10n = true,
  });

  final String senha;

  /// Telas ainda não migradas pro sistema de tema/l10n (`context.sem` não
  /// resolve) devem passar `false` e usar cores fixas próprias.
  final bool useL10n;

  @override
  Widget build(BuildContext context) {
    final l10n = useL10n ? context.l10n : null;
    final avaliacao = PasswordPolicy.avaliar(senha);
    return Wrap(
      spacing: 12,
      runSpacing: 6,
      children: PasswordRequirement.values.map((req) {
        final atende = avaliacao[req] ?? false;
        final cor = atende ? context.sem.success : context.c.onSurfaceVariant;
        return Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              atende ? Icons.check_circle_rounded : Icons.circle_outlined,
              size: 14,
              color: cor,
            ),
            const SizedBox(width: 4),
            Text(
              PasswordPolicy.labelFor(req, l10n: l10n),
              style: TextStyle(fontSize: 11.5, color: cor),
            ),
          ],
        );
      }).toList(),
    );
  }
}
