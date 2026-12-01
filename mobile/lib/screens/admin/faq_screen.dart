import 'package:flutter/material.dart';
import '../../core/theme/context_ext.dart';

class _FaqItem {
  final String pergunta;
  final List<String> passos;
  const _FaqItem(this.pergunta, this.passos);

  bool combina(String busca) {
    if (busca.isEmpty) return true;
    final alvo = busca.toLowerCase();
    if (pergunta.toLowerCase().contains(alvo)) return true;
    return passos.any((p) => p.toLowerCase().contains(alvo));
  }
}

class _FaqCategoria {
  final String titulo;
  final IconData icone;
  final List<_FaqItem> itens;
  const _FaqCategoria(this.titulo, this.icone, this.itens);
}

const _faqCategorias = <_FaqCategoria>[
  _FaqCategoria('Alunos', Icons.people_alt_rounded, [
    _FaqItem('Como criar um aluno', [
      'Vá em Alunos e toque no botão de adicionar (+).',
      'Preencha nome e os dados que tiver disponíveis (e-mail, telefone, CPF, data de nascimento, plano).',
      'Se o acesso ao app estiver ativado e você informar e-mail ou telefone, uma senha temporária já é gerada automaticamente nesse momento — não precisa fazer mais nada.',
      'Se você não informar e-mail nem telefone no cadastro, o acesso ao app NÃO é gerado sozinho. Depois, entre na ficha do aluno e use o botão "Gerar acesso ao app" assim que tiver pelo menos um e-mail ou telefone cadastrado.',
      'A senha temporária é só pro primeiro login — o próprio aluno troca por uma senha definitiva ao entrar pela primeira vez.',
    ]),
    _FaqItem('Como editar um aluno', [
      'Vá em Alunos, toque no aluno desejado para abrir a ficha.',
      'Toque em editar (ícone de lápis) e atualize os campos necessários.',
      'Salve — as alterações valem imediatamente, inclusive pro perfil que o próprio aluno vê no app dele.',
    ]),
    _FaqItem('Como desativar um aluno (sem excluir o histórico)', [
      'Abra a ficha do aluno em Alunos.',
      'Use a opção de alterar status/matrícula pra marcar como inativo.',
      'Desativar remove o aluno das listagens operacionais (turmas, chamada) mas mantém todo o histórico de presenças, graduações e financeiro intacto — dá pra reativar depois.',
    ]),
    _FaqItem('Como excluir um aluno definitivamente', [
      'Abra a ficha do aluno em Alunos.',
      'Use a opção de excluir aluno (geralmente dentro de um menu de mais ações na ficha).',
      'Confirme a exclusão. Atenção: diferente de desativar, a exclusão é permanente — prefira desativar se só quiser tirar o aluno da operação do dia a dia mantendo o histórico.',
    ]),
    _FaqItem('Como gerar/reenviar a senha de acesso ao app do aluno', [
      'Abra a ficha do aluno em Alunos.',
      'Toque em "Gerar acesso ao app" (se ele ainda não tem acesso) ou "Redefinir senha" (se já tem e perdeu a senha).',
      'Isso só funciona se o aluno tiver e-mail ou telefone cadastrado — sem nenhum dos dois, não tem como gerar acesso.',
      'Repasse a senha temporária gerada pro aluno; no primeiro login ele já troca por uma senha própria.',
    ]),
    _FaqItem('Como criar/gerenciar grupo familiar (irmãos, pai e filho, etc.)', [
      'Abra a ficha de um dos alunos da família em Alunos.',
      'Procure a opção de grupo familiar e crie um novo grupo, ou vincule esse aluno a um grupo já existente.',
      'Alunos do mesmo grupo podem ser usados em regras de desconto/cobrança combinada, dependendo da configuração do seu plano financeiro.',
    ]),
  ]),
  _FaqCategoria('Turmas e chamada', Icons.groups_rounded, [
    _FaqItem('Como criar uma turma', [
      'Vá em Turmas e toque em adicionar (+).',
      'Defina nome, modalidade e, se quiser, os horários fixos dela (dias da semana e hora).',
      'Depois de criada, matricule os alunos entrando na turma e adicionando-os pela aba Alunos da turma.',
    ]),
    _FaqItem('Como fazer chamada manual', [
      'Entre na turma desejada e abra a aba Presença.',
      'Marque cada aluno presente na data (por padrão já vem no dia de hoje).',
      'Dá pra navegar entre datas diferentes pra marcar/corrigir presença de outro dia.',
    ]),
    _FaqItem('Como fazer chamada por reconhecimento facial (foto)', [
      'A função precisa estar ativada em Configurações (reconhecimento facial) — veja a categoria Configurações aqui no FAQ.',
      'Dentro da turma, use o atalho de "fazer chamada por foto".',
      'Tire ou escolha uma foto da turma — o app detecta os rostos localmente, no próprio aparelho (nenhuma foto é enviada pra nenhum servidor).',
      'O app sugere automaticamente quem é quem comparando com fotos de referência já cadastradas; corrija manualmente qualquer rosto que ele não tenha acertado e confirme.',
      'Alunos sem consentimento de reconhecimento facial registrado pedem confirmação do responsável/admin na hora.',
    ]),
    _FaqItem('Por que a lista de presença às vezes aparece vazia ao entrar pela turma', [
      'Se você entrar direto pelo atalho de "fazer chamada" a partir da listagem de turmas, a tela já abre na aba Presença.',
      'Se mesmo assim a lista vier vazia, saia e entre de novo na turma — isso já foi corrigido numa atualização recente; se persistir, avise o suporte.',
    ]),
  ]),
  _FaqCategoria('Equipe (professores e secretaria)', Icons.badge_rounded, [
    _FaqItem('Como adicionar um funcionário (professor ou secretaria)', [
      'Vá em Equipe e toque em adicionar (+).',
      'Preencha nome, e-mail ou telefone, e escolha o perfil (Professor ou Secretaria).',
      'Defina as permissões dele (quais turmas pode ver, se pode dar presença, se pode mexer no financeiro, etc.).',
      'Salve — o acesso ao app funciona do mesmo jeito que o do aluno: com e-mail ou telefone cadastrado, a senha temporária já sai pronta.',
    ]),
    _FaqItem('Como mudar as permissões de um funcionário já cadastrado', [
      'Vá em Equipe, toque no funcionário.',
      'Ajuste as permissões (acesso a todas as turmas, dar presença, financeiro, etc.) e salve.',
    ]),
    _FaqItem('Como redefinir a senha de um funcionário', [
      'Vá em Equipe, abra a ficha do funcionário.',
      'Toque em "Redefinir senha" ou "Gerar acesso ao app" (se ele ainda não tiver acesso).',
    ]),
    _FaqItem('Como remover um funcionário', [
      'Vá em Equipe, abra a ficha do funcionário e use a opção de remover.',
      'Isso tira o acesso dele ao app; o histórico de ações dele (ex.: presenças que ele deu) continua registrado.',
    ]),
  ]),
  _FaqCategoria('Modalidades', Icons.sports_martial_arts_rounded, [
    _FaqItem('Como criar uma modalidade (Jiu-Jitsu, Muay Thai, etc.)', [
      'Vá em Configurações (ou no menu de Modalidades, dependendo de onde seu plano disponibiliza) e toque em "Nova modalidade".',
      'Dê um nome e, se quiser, escolha um ícone/imagem personalizada pra ela (ou use o ícone padrão).',
      'Salve — a partir daí ela já aparece como opção ao criar turmas, faixas/graduações e planos.',
    ]),
    _FaqItem('Como editar ou remover uma modalidade', [
      'Entre na lista de modalidades, toque na modalidade desejada.',
      'Edite o nome/ícone, ou use a opção de remover se ela não estiver mais em uso por nenhuma turma/faixa.',
    ]),
  ]),
  _FaqCategoria('Faixas e graduação', Icons.military_tech_rounded, [
    _FaqItem('Como criar a estrutura de faixas de uma modalidade', [
      'Vá na área de Faixas (dentro de Configurações ou da modalidade) e toque em "Criar primeira faixa" (ou adicionar, se já houver outras).',
      'Defina o nome da faixa, cor e a ordem dela na graduação.',
      'Repita pra cada faixa da modalidade, na ordem certa (da mais iniciante pra mais avançada).',
    ]),
    _FaqItem('Como graduar um aluno (trocar de faixa)', [
      'A tela de Dashboard mostra quem já está apto a graduar, com base nas presenças mínimas configuradas.',
      'Entre na ficha do aluno e registre a graduação pra faixa seguinte.',
      'O histórico de graduações do aluno fica salvo e visível no perfil dele.',
    ]),
  ]),
  _FaqCategoria('Financeiro', Icons.payments_rounded, [
    _FaqItem('Como criar um plano de mensalidade', [
      'Vá em Financeiro > Planos e toque em adicionar.',
      'Defina nome, valor, periodicidade (mensal, etc.) e, se quiser, vincule a uma modalidade específica.',
      'Depois de criado, vincule o plano ao aluno na ficha dele (ou já na hora de criar o aluno).',
    ]),
    _FaqItem('Como lançar/ver cobranças e mensalidades', [
      'Vá em Financeiro — lá ficam as cobranças geradas automaticamente a partir dos planos e do dia de vencimento de cada aluno.',
      'Dá pra marcar uma cobrança como paga, editar valor/vencimento, ou lançar uma cobrança avulsa.',
    ]),
    _FaqItem('O que fazer se aparecerem cobranças duplicadas', [
      'Vá em Financeiro, procure a opção "Unificar duplicadas".',
      'O app identifica cobranças duplicadas do mesmo aluno/competência e te deixa confirmar antes de unificar — não é uma ação automática silenciosa.',
    ]),
  ]),
  _FaqCategoria('Notícias', Icons.newspaper_rounded, [
    _FaqItem('Como criar e publicar uma notícia pro app dos alunos', [
      'Vá em Mais > Notícias e toque em adicionar (+).',
      'Preencha título, resumo (obrigatórios) e, se quiser, um conteúdo mais longo e uma imagem de capa.',
      'Marque "Publicar agora" pra ela já aparecer pros alunos, ou deixe como rascunho pra publicar depois.',
      'Imagens muito pesadas são comprimidas automaticamente antes de salvar — não precisa se preocupar com o tamanho do arquivo escolhido.',
    ]),
    _FaqItem('Como editar ou despublicar uma notícia', [
      'Vá em Mais > Notícias, toque na notícia já criada.',
      'Edite os campos e salve, ou use a opção de despublicar pra tirar ela da visualização dos alunos sem apagar.',
    ]),
  ]),
  _FaqCategoria('Relatórios', Icons.fact_check_rounded, [
    _FaqItem('Como ver o relatório de presença da academia', [
      'Vá em Mais > Relatório de Presenças.',
      'Escolha o período (últimos 30/60/90 dias ou um intervalo personalizado) e, se quiser, ordene por frequência ou nome.',
    ]),
  ]),
  _FaqCategoria('Configurações', Icons.settings_rounded, [
    _FaqItem('Como ativar o reconhecimento facial (chamada por foto)', [
      'Vá em Mais > Configurações.',
      'Ative a opção de reconhecimento facial — ela já vem ligada por padrão pra toda academia nova, mas se alguém desativou antes, é só ligar de novo aqui.',
      'Depois de ativada, o atalho de chamada por foto aparece dentro de cada turma.',
    ]),
    _FaqItem('Como ativar falta automática', [
      'Vá em Mais > Configurações e ative "Falta automática".',
      'Com isso, aluno que não teve presença marcada numa aula com horário definido entra automaticamente como falta, sem precisar que o professor marque manualmente.',
    ]),
    _FaqItem('Como configurar cobrança por modalidade', [
      'Vá em Mais > Configurações e ative "Cobrança por modalidade".',
      'Isso permite ter planos/valores diferentes por modalidade em vez de um valor único pra academia toda.',
    ]),
    _FaqItem('Como configurar notificação de evasão e de graduação', [
      'Vá em Mais > Configurações.',
      'Ative a notificação de evasão (aluno sumindo) e defina o número mínimo de presenças pra considerar apto a graduar na notificação de graduação.',
    ]),
  ]),
];

class AdminFaqScreen extends StatefulWidget {
  const AdminFaqScreen({super.key});

  @override
  State<AdminFaqScreen> createState() => _AdminFaqScreenState();
}

class _AdminFaqScreenState extends State<AdminFaqScreen> {
  final _buscaCtrl = TextEditingController();
  String _busca = '';

  @override
  void dispose() {
    _buscaCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final categorias = _faqCategorias
        .map(
          (cat) => _FaqCategoria(
            cat.titulo,
            cat.icone,
            cat.itens.where((i) => i.combina(_busca)).toList(),
          ),
        )
        .where((cat) => cat.itens.isNotEmpty)
        .toList();

    return Scaffold(
      backgroundColor: context.c.surface,
      appBar: AppBar(
        backgroundColor: context.c.surfaceContainer,
        foregroundColor: context.c.onSurface,
        title: const Text('FAQ — Como usar o app', style: TextStyle(fontSize: 16)),
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
            child: TextField(
              controller: _buscaCtrl,
              onChanged: (v) => setState(() => _busca = v.trim()),
              decoration: InputDecoration(
                hintText: 'Buscar (ex.: criar aluno, financeiro...)',
                prefixIcon: const Icon(Icons.search_rounded),
                filled: true,
                fillColor: context.c.surfaceContainer,
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                  borderSide: BorderSide.none,
                ),
              ),
            ),
          ),
          Expanded(
            child: categorias.isEmpty
                ? Center(
                    child: Text(
                      'Nada encontrado para "$_busca".',
                      style: TextStyle(color: context.c.onSurfaceVariant),
                    ),
                  )
                : ListView.builder(
                    padding: const EdgeInsets.fromLTRB(12, 0, 12, 24),
                    itemCount: categorias.length,
                    itemBuilder: (_, i) {
                      final cat = categorias[i];
                      return Theme(
                        data: Theme.of(
                          context,
                        ).copyWith(dividerColor: Colors.transparent),
                        child: ExpansionTile(
                          initiallyExpanded: _busca.isNotEmpty,
                          leading: Icon(cat.icone, color: context.c.primary),
                          title: Text(
                            cat.titulo,
                            style: TextStyle(
                              fontWeight: FontWeight.w700,
                              color: context.c.onSurface,
                            ),
                          ),
                          children: [
                            for (final item in cat.itens)
                              ExpansionTile(
                                initiallyExpanded: _busca.isNotEmpty,
                                title: Text(
                                  item.pergunta,
                                  style: TextStyle(
                                    fontSize: 13.5,
                                    color: context.c.onSurface,
                                  ),
                                ),
                                children: [
                                  Padding(
                                    padding: const EdgeInsets.fromLTRB(
                                      20,
                                      0,
                                      16,
                                      16,
                                    ),
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        for (
                                          var p = 0;
                                          p < item.passos.length;
                                          p++
                                        )
                                          Padding(
                                            padding: const EdgeInsets.only(
                                              bottom: 6,
                                            ),
                                            child: Row(
                                              crossAxisAlignment:
                                                  CrossAxisAlignment.start,
                                              children: [
                                                Text(
                                                  '${p + 1}. ',
                                                  style: TextStyle(
                                                    color: context.c.primary,
                                                    fontWeight:
                                                        FontWeight.w700,
                                                    fontSize: 13,
                                                  ),
                                                ),
                                                Expanded(
                                                  child: Text(
                                                    item.passos[p],
                                                    style: TextStyle(
                                                      color: context
                                                          .c
                                                          .onSurfaceVariant,
                                                      fontSize: 13,
                                                      height: 1.35,
                                                    ),
                                                  ),
                                                ),
                                              ],
                                            ),
                                          ),
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                          ],
                        ),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}
