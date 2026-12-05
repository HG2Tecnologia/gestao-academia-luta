import 'package:cloud_firestore/cloud_firestore.dart';

import 'auth_storage.dart';
import 'firestore_service.dart';

const kRotaAcessoBloqueado = '/acesso-bloqueado';

/// Rotas que funcionam mesmo com a academia bloqueada: entrar, sair, cadastrar
/// e trocar senha.
const _rotasLivres = {
  kRotaAcessoBloqueado,
  '/splash',
  '/boas-vindas',
  '/login',
  '/primeiro-acesso',
  '/cadastrar',
  '/troca-senha-obrigatoria',
  '/esqueci-senha',
  '/alterar-senha',
};

/// A academia só é bloqueada quando a chave `config/geral.bloqueio_ativo` está
/// ligada E o servidor marcou `acesso_liberado: false`. O plano pago é
/// conferido de novo aqui para quem acabou de assinar entrar na hora, sem
/// esperar o servidor recalcular.
bool academiaBloqueada({
  required Map<String, dynamic>? config,
  required Map<String, dynamic>? academia,
  DateTime? agora,
}) {
  if (config?['bloqueio_ativo'] != true) return false;
  if (academia == null || academia['acesso_liberado'] != false) return false;
  return !_planoPagoAtivo(academia, agora ?? DateTime.now());
}

/// Mesmo critério de `PlanService.isPro`.
bool _planoPagoAtivo(Map<String, dynamic> academia, DateTime agora) {
  if (((academia['plano_tipo'] as num?) ?? 0) < 1) return false;
  if (academia['plano_status'] == 'periodo_carencia') return true;
  final expiracao = DateTime.tryParse('${academia['plano_expiracao'] ?? ''}');
  return expiracao == null || expiracao.isAfter(agora);
}

class AcessoService {
  AcessoService({
    Future<String?> Function()? academiaAtual,
    Future<Map<String, dynamic>?> Function(String)? lerAcademia,
    Future<Map<String, dynamic>?> Function()? lerConfig,
  }) : _academiaAtual =
           academiaAtual ??
           (() async => (await AuthStorage.getUser())?.academiaId),
       _lerAcademia = lerAcademia ?? ((id) => firestoreService.getAcademia(id)),
       _lerConfig =
           lerConfig ??
           (() async => (await FirebaseFirestore.instance
                   .collection('config')
                   .doc('geral')
                   .get())
               .data());

  static final AcessoService instance = AcessoService();

  static const _validade = Duration(minutes: 1);
  static const _prazoLeitura = Duration(seconds: 8);

  final Future<String?> Function() _academiaAtual;
  final Future<Map<String, dynamic>?> Function(String) _lerAcademia;
  final Future<Map<String, dynamic>?> Function() _lerConfig;

  String? _academiaId;
  bool _bloqueada = false;
  DateTime? _conferidoEm;

  /// Força a próxima consulta a ler o servidor de novo.
  void invalidar() => _conferidoEm = null;

  Future<bool> bloqueado() async {
    final academiaId = await _academiaAtual();
    if (academiaId == null) return false;
    final mesma = academiaId == _academiaId;
    final conferido = _conferidoEm;
    if (mesma &&
        conferido != null &&
        DateTime.now().difference(conferido) < _validade) {
      return _bloqueada;
    }
    try {
      final config = await _lerConfig().timeout(_prazoLeitura);
      final academia = await _lerAcademia(academiaId).timeout(_prazoLeitura);
      _bloqueada = academiaBloqueada(config: config, academia: academia);
      _academiaId = academiaId;
      _conferidoEm = DateTime.now();
      return _bloqueada;
    } catch (_) {
      // Sem conseguir ler (rede, por exemplo), não derruba quem estava dentro;
      // mantém o último resultado conhecido desta academia.
      return mesma && _bloqueada;
    }
  }

  /// Para o `redirect` do roteador.
  Future<String?> redirecionar(String local) async {
    if (_rotasLivres.contains(local)) return null;
    return await bloqueado() ? kRotaAcessoBloqueado : null;
  }
}
