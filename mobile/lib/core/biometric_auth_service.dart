import 'dart:io' show Platform;

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:local_auth/local_auth.dart';

/// Login por Face ID (iOS) ou digital (Android): guarda o identificador
/// (e-mail/telefone) e a senha já validados num login manual, só no Keychain
/// (iOS) / Keystore (Android) via `flutter_secure_storage` — nunca em
/// `SharedPreferences`/texto puro. O prompt biométrico nativo é a única
/// forma de recuperar essas credenciais de volta.
///
/// As credenciais são guardadas por `contexto` ('aluno' ou 'academia' — o
/// mesmo valor usado pela tela de login) em vez de uma única chave global.
/// Sem isso, ativar a biometria como Admin e depois tentar usá-la na tela de
/// login do Aluno (no mesmo aparelho) devolvia a senha do Admin — bug real
/// reportado: biometria ativada num perfil logava automaticamente com as
/// credenciais de outro.
abstract final class BiometricAuthService {
  static const _storage = FlutterSecureStorage();
  static final _localAuth = LocalAuthentication();

  static String _keyIdentificador(String contexto) =>
      'biometria_identificador_$contexto';
  static String _keySenha(String contexto) => 'biometria_senha_$contexto';

  /// true quando o aparelho tem hardware biométrico com algo cadastrado
  /// (Face ID/digital já configurados no sistema).
  static Future<bool> suportado() async {
    try {
      final podeChecar = await _localAuth.canCheckBiometrics;
      final suportadoPeloAparelho = await _localAuth.isDeviceSupported();
      return podeChecar && suportadoPeloAparelho;
    } catch (_) {
      return false;
    }
  }

  static Future<bool> estaAtivada({required String contexto}) async {
    try {
      final v = await _storage.read(key: _keyIdentificador(contexto));
      return v != null && v.isNotEmpty;
    } catch (_) {
      return false;
    }
  }

  static Future<void> ativar({
    required String contexto,
    required String identificador,
    required String senha,
  }) async {
    await _storage.write(
      key: _keyIdentificador(contexto),
      value: identificador,
    );
    await _storage.write(key: _keySenha(contexto), value: senha);
  }

  static Future<void> desativar({required String contexto}) async {
    await _storage.delete(key: _keyIdentificador(contexto));
    await _storage.delete(key: _keySenha(contexto));
  }

  /// Mostra o prompt nativo; se aprovado, devolve (identificador, senha)
  /// salvos para este contexto. Retorna null se cancelado, recusado ou se
  /// não havia nada salvo.
  static Future<(String, String)?> autenticar({required String contexto}) async {
    try {
      final aprovado = await _localAuth.authenticate(
        localizedReason: 'Confirme pra entrar no Sensei Manager',
        options: const AuthenticationOptions(
          biometricOnly: true,
          stickyAuth: true,
        ),
      );
      if (!aprovado) return null;
      final identificador = await _storage.read(
        key: _keyIdentificador(contexto),
      );
      final senha = await _storage.read(key: _keySenha(contexto));
      if (identificador == null || senha == null) return null;
      return (identificador, senha);
    } catch (_) {
      return null;
    }
  }

  static IconData get icone =>
      Platform.isIOS ? Icons.face_rounded : Icons.fingerprint_rounded;

  static String get label => Platform.isIOS ? 'Face ID' : 'digital';

  /// 'aluno' ou 'academia' (Admin/Secretaria/Professor compartilham a mesma
  /// tela de login) — mesmo valor usado como `contexto` em toda a tela de
  /// login, a partir do perfil da sessão atual.
  static String contextoFromPerfil(String perfil) =>
      perfil == 'Aluno' ? 'aluno' : 'academia';
}

/// Pede a senha atual (reautentica) e, se confirmada, ativa o login
/// biométrico com ela — usado pelas telas de Configurações/Perfil quando a
/// pessoa quer ativar manualmente (sem precisar esperar o diálogo
/// automático que só aparece depois de um login manual).
Future<bool> ativarBiometriaComSenhaAtual(
  BuildContext context, {
  required String contexto,
}) async {
  final user = FirebaseAuth.instance.currentUser;
  if (user == null || user.email == null) return false;

  final senhaCtrl = TextEditingController();
  final senha = await showDialog<String>(
    context: context,
    builder: (ctx) => AlertDialog(
      icon: Icon(BiometricAuthService.icone),
      title: Text('Ativar login por ${BiometricAuthService.label}'),
      content: TextField(
        controller: senhaCtrl,
        obscureText: true,
        autofocus: true,
        decoration: const InputDecoration(
          labelText: 'Confirme sua senha atual',
        ),
        onSubmitted: (v) => Navigator.of(ctx).pop(v),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(ctx).pop(),
          child: const Text('Cancelar'),
        ),
        FilledButton(
          onPressed: () => Navigator.of(ctx).pop(senhaCtrl.text),
          child: const Text('Ativar'),
        ),
      ],
    ),
  );
  if (senha == null || senha.isEmpty) return false;

  try {
    final credential = EmailAuthProvider.credential(
      email: user.email!,
      password: senha,
    );
    await user.reauthenticateWithCredential(credential);
    await BiometricAuthService.ativar(
      contexto: contexto,
      identificador: user.email!,
      senha: senha,
    );
    return true;
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Senha incorreta.')));
    }
    return false;
  }
}
