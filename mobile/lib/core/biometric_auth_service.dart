import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:local_auth/local_auth.dart';

/// Login por Face ID (iOS) ou digital (Android): guarda o identificador
/// (e-mail/telefone) e a senha já validados num login manual, só no Keychain
/// (iOS) / Keystore (Android) via `flutter_secure_storage` — nunca em
/// `SharedPreferences`/texto puro. O prompt biométrico nativo é a única
/// forma de recuperar essas credenciais de volta.
abstract final class BiometricAuthService {
  static const _storage = FlutterSecureStorage();
  static const _keyIdentificador = 'biometria_identificador';
  static const _keySenha = 'biometria_senha';
  static final _localAuth = LocalAuthentication();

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

  static Future<bool> estaAtivada() async {
    try {
      final v = await _storage.read(key: _keyIdentificador);
      return v != null && v.isNotEmpty;
    } catch (_) {
      return false;
    }
  }

  static Future<void> ativar({
    required String identificador,
    required String senha,
  }) async {
    await _storage.write(key: _keyIdentificador, value: identificador);
    await _storage.write(key: _keySenha, value: senha);
  }

  static Future<void> desativar() async {
    await _storage.delete(key: _keyIdentificador);
    await _storage.delete(key: _keySenha);
  }

  /// Mostra o prompt nativo; se aprovado, devolve (identificador, senha)
  /// salvos. Retorna null se cancelado, recusado ou se não havia nada salvo.
  static Future<(String, String)?> autenticar() async {
    try {
      final aprovado = await _localAuth.authenticate(
        localizedReason: 'Confirme pra entrar no Sensei Manager',
        options: const AuthenticationOptions(
          biometricOnly: true,
          stickyAuth: true,
        ),
      );
      if (!aprovado) return null;
      final identificador = await _storage.read(key: _keyIdentificador);
      final senha = await _storage.read(key: _keySenha);
      if (identificador == null || senha == null) return null;
      return (identificador, senha);
    } catch (_) {
      return null;
    }
  }
}
