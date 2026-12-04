import 'package:flutter_test/flutter_test.dart';
import 'package:tatame/core/acesso_service.dart';

void main() {
  final agora = DateTime.utc(2026, 12, 4, 12);
  const ligada = {'bloqueio_ativo': true};
  const semAcesso = {'acesso_liberado': false, 'plano_tipo': 0};

  bool bloqueada(Map<String, dynamic>? config, Map<String, dynamic>? academia) =>
      academiaBloqueada(config: config, academia: academia, agora: agora);

  test('só bloqueia com a chave ligada e o servidor negando', () {
    expect(bloqueada(ligada, semAcesso), isTrue);
    expect(bloqueada(null, semAcesso), isFalse);
    expect(bloqueada({'bloqueio_ativo': false}, semAcesso), isFalse);
    // Academia recém-cadastrada, ainda sem o campo calculado.
    expect(bloqueada(ligada, {'plano_tipo': 0}), isFalse);
  });

  test('quem acabou de assinar entra antes de o servidor recalcular', () {
    final paga = {...semAcesso, 'plano_tipo': 1};
    expect(bloqueada(ligada, paga), isFalse);
    expect(
      bloqueada(ligada, {...paga, 'plano_expiracao': '2026-12-01T00:00:00Z'}),
      isTrue,
    );
    expect(
      bloqueada(ligada, {
        ...paga,
        'plano_expiracao': '2026-12-01T00:00:00Z',
        'plano_status': 'periodo_carencia',
      }),
      isFalse,
    );
  });

  test('redireciona as telas do app e deixa livres as de entrada', () async {
    final servico = AcessoService(
      academiaAtual: () async => 'a1',
      lerAcademia: (_) async => semAcesso,
      lerConfig: () async => ligada,
    );
    expect(await servico.redirecionar('/aluno/inicio'), kRotaAcessoBloqueado);
    expect(await servico.redirecionar('/admin/alunos'), kRotaAcessoBloqueado);
    expect(await servico.redirecionar('/boas-vindas'), isNull);
    expect(await servico.redirecionar(kRotaAcessoBloqueado), isNull);
  });

  test('falha de leitura não derruba quem estava dentro nem libera bloqueado',
      () async {
    var falhar = true;
    final servico = AcessoService(
      academiaAtual: () async => 'a1',
      lerAcademia: (_) async => semAcesso,
      lerConfig: () async => falhar ? throw Exception('sem rede') : ligada,
    );
    expect(await servico.bloqueado(), isFalse);
    falhar = false;
    expect(await servico.bloqueado(), isTrue);
    falhar = true;
    servico.invalidar();
    expect(await servico.bloqueado(), isTrue);
  });
}
