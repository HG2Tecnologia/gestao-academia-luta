import 'package:shared_preferences/shared_preferences.dart';

/// Lembrete periódico de assinatura durante o trial gratuito — sem ele, a
/// pessoa só lembra de assinar quando o bloqueio final já aconteceu. Guardado
/// por academia (mesmo padrão do onboarding_service.dart), não por aparelho
/// isolado, então sobrevive a reinstalação.
class TrialReminderService {
  static const int intervalDays = 10;
  static const _keyPrefix = 'trial_reminder_last_shown_';

  static Future<bool> deveMostrar(String academiaId) async {
    final prefs = await SharedPreferences.getInstance();
    final ultimoMs = prefs.getInt('$_keyPrefix$academiaId');
    if (ultimoMs == null) return true;
    final ultimo = DateTime.fromMillisecondsSinceEpoch(ultimoMs);
    return DateTime.now().difference(ultimo).inDays >= intervalDays;
  }

  static Future<void> marcarMostrado(String academiaId) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setInt(
      '$_keyPrefix$academiaId',
      DateTime.now().millisecondsSinceEpoch,
    );
  }
}
