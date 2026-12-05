/// Regra única de senha forte, usada em cadastro, redefinição e troca de
/// senha — mobile e web precisam aplicar exatamente os mesmos critérios
/// (ver `frontend-web/src/app/shared/password-policy.ts`).
library;

import '../l10n/app_localizations.dart';

enum PasswordRequirement {
  minLength,
  uppercase,
  lowercase,
  number,
  specialChar,
}

class PasswordPolicy {
  PasswordPolicy._();

  static const int minLength = 8;
  static final RegExp _uppercase = RegExp(r'[A-Z]');
  static final RegExp _lowercase = RegExp(r'[a-z]');
  static final RegExp _number = RegExp(r'[0-9]');
  static final RegExp _specialChar = RegExp(r'[^A-Za-z0-9]');

  static bool _atende(PasswordRequirement req, String senha) {
    switch (req) {
      case PasswordRequirement.minLength:
        return senha.length >= minLength;
      case PasswordRequirement.uppercase:
        return _uppercase.hasMatch(senha);
      case PasswordRequirement.lowercase:
        return _lowercase.hasMatch(senha);
      case PasswordRequirement.number:
        return _number.hasMatch(senha);
      case PasswordRequirement.specialChar:
        return _specialChar.hasMatch(senha);
    }
  }

  static Map<PasswordRequirement, bool> avaliar(String senha) => {
    for (final req in PasswordRequirement.values) req: _atende(req, senha),
  };

  static bool isValid(String senha) =>
      avaliar(senha).values.every((atende) => atende);

  /// Validator pronto pra `TextFormField`/`Form` — retorna a primeira
  /// exigência não atendida, ou `null` se a senha estiver forte o bastante.
  /// Passe [l10n] nas telas que já usam `AppLocalizations`; sem ele, cai nas
  /// mensagens padrão em português (telas ainda não migradas pro l10n).
  static String? validator(String? senha, {AppLocalizations? l10n}) {
    final v = senha ?? '';
    if (v.isEmpty) return l10n?.commonRequiredField ?? 'Obrigatório';
    if (v.length < minLength) {
      return l10n?.passwordReqMinLength(minLength) ??
          'Mínimo $minLength caracteres';
    }
    if (!_uppercase.hasMatch(v)) {
      return l10n?.passwordReqUppercase ?? 'Inclua ao menos uma letra maiúscula';
    }
    if (!_lowercase.hasMatch(v)) {
      return l10n?.passwordReqLowercase ?? 'Inclua ao menos uma letra minúscula';
    }
    if (!_number.hasMatch(v)) {
      return l10n?.passwordReqNumber ?? 'Inclua ao menos um número';
    }
    if (!_specialChar.hasMatch(v)) {
      return l10n?.passwordReqSpecialChar ??
          'Inclua ao menos um caractere especial';
    }
    return null;
  }

  static String labelFor(PasswordRequirement req, {AppLocalizations? l10n}) {
    switch (req) {
      case PasswordRequirement.minLength:
        return l10n?.passwordReqMinLength(minLength) ??
            'Mínimo $minLength caracteres';
      case PasswordRequirement.uppercase:
        return l10n?.passwordReqUppercase ?? 'Uma letra maiúscula';
      case PasswordRequirement.lowercase:
        return l10n?.passwordReqLowercase ?? 'Uma letra minúscula';
      case PasswordRequirement.number:
        return l10n?.passwordReqNumber ?? 'Um número';
      case PasswordRequirement.specialChar:
        return l10n?.passwordReqSpecialChar ??
            'Um caractere especial (ex: !@#%)';
    }
  }
}
