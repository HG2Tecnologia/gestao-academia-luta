import { Component, inject, signal, computed, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { OnboardingWizardComponent } from './onboarding-wizard/onboarding-wizard.component';
import { FirebaseAuthService } from '../../core/services/firebase-auth.service';
import { DashboardService, DashboardResumoDto, FrequenciaDiariaDto } from '../../core/services/dashboard.service';
import { AlunoService } from '../../core/services/aluno.service';
import { AniversarianteDto } from '../../core/models/aluno.model';
import { ModalidadeService } from '../../core/services/modalidade.service';
import { PlanoService } from '../../core/services/plano.service';
import { FinanceiroService } from '../../core/services/financeiro.service';
import { ResumoFinanceiroDto, PagamentoDto } from '../../core/models/financeiro.model';
import { dataLocalISO } from '../../core/utils/date.util';
import { ModalidadeInitService } from '../../core/services/modalidade-init.service';
import { ehProfessor } from '../../core/models/stored-user.model';
import { FuncionarioService } from '../../core/services/funcionario.service';
import { AcademiaService } from '../../core/services/academia.service';

type FiltroPag = 'hoje' | 'semana' | 'mes';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, RouterLink, OnboardingWizardComponent],
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.css'],
})
export class DashboardComponent implements OnInit {
  readonly authService = inject(FirebaseAuthService);
  private readonly dashboardService = inject(DashboardService);
  private readonly alunoService = inject(AlunoService);
  private readonly modalidadeService = inject(ModalidadeService);
  private readonly planoService = inject(PlanoService);
  private readonly financeiroService = inject(FinanceiroService);
  private readonly modalidadeInitService = inject(ModalidadeInitService);
  private readonly funcionarioService = inject(FuncionarioService);
  private readonly academiaService = inject(AcademiaService);

  /** Como no app: Professor não vê financeiro nem os dados gerais da academia. */
  readonly perfilProfessor = ehProfessor(this.authService.currentUser());

  readonly resumo = signal<DashboardResumoDto | null>(null);
  readonly resumoFin = signal<ResumoFinanceiroDto | null>(null);
  readonly pagamentosMes = signal<PagamentoDto[]>([]);
  readonly aniversariantes = signal<AniversarianteDto[]>([]);
  readonly frequencia = signal<FrequenciaDiariaDto[]>([]);
  readonly carregando = signal(true);
  readonly erro = signal('');
  readonly filtroPag = signal<FiltroPag>('hoje');

  readonly temModalidades = signal(false);
  readonly temPlanos = signal(false);
  readonly temProfessores = signal(false);
  readonly wizardAberto = signal(false);
  readonly wizardIndiceInicial = signal(0);
  private readonly onboardingVisto = signal(false);
  readonly onboardingConcluido = signal(false);
  /** Mensagem não-técnica — nunca expõe `chave`/`motivo` internos da pendência. */
  readonly avisoModalidadesPendentes = signal(false);
  /** 'pendente'/'erro' — recuperável com um clique, diferente de pendente_revisao (que não se resolve só tentando de novo). */
  readonly inicializacaoModalidadesFalhou = signal(false);
  readonly tentandoNovamenteModalidades = signal(false);

  readonly hoje = new Date();

  get primeiroNome(): string {
    return this.authService.currentUser()?.nome?.split(' ')[0] ?? 'usuário';
  }
  private readonly anoAtual = this.hoje.getFullYear();
  private readonly mesAtualNum = this.hoje.getMonth() + 1;

  readonly pagamentosFiltrados = computed(() => {
    const pags = this.pagamentosMes().filter(p => p.status === 'Pendente' || p.status === 'Atrasado');
    const filtro = this.filtroPag();
    const hojeStr = dataLocalISO(this.hoje);
    if (filtro === 'hoje') {
      return pags.filter(p => p.dataVencimento === hojeStr);
    }
    if (filtro === 'semana') {
      const fim = new Date(this.hoje);
      fim.setDate(fim.getDate() + 7);
      const fimStr = dataLocalISO(fim);
      return pags.filter(p => p.dataVencimento && p.dataVencimento <= fimStr && p.dataVencimento >= hojeStr);
    }
    return pags;
  });

  readonly totalFiltrado = computed(() =>
    this.pagamentosFiltrados().reduce((s, p) => s + p.valor, 0)
  );

  readonly freqMax = computed(() => Math.max(...this.frequencia().map(f => f.total), 1));

  readonly freqBars = computed(() =>
    this.frequencia().map(f => ({
      data: f.data,
      total: f.total,
      pct: Math.max(4, Math.round((f.total / this.freqMax()) * 100)),
      label: f.data.slice(8, 10) + '/' + f.data.slice(5, 7),
    }))
  );

  readonly passos = computed(() => [
    {
      id: 'modalidade',
      titulo: 'Crie uma modalidade',
      descricao: 'Ex: Jiu-Jitsu, Muay Thai, Boxe. As turmas dependem das modalidades.',
      link: '/app/modalidades',
      linkLabel: 'Criar modalidade',
      feito: this.temModalidades(),
    },
    {
      id: 'plano',
      titulo: 'Crie um plano de mensalidade',
      descricao: 'Defina os valores e periodicidade dos planos que seus alunos podem contratar.',
      link: '/app/planos',
      linkLabel: 'Criar plano',
      feito: this.temPlanos(),
    },
    {
      id: 'professor',
      titulo: 'Convide um professor',
      descricao: 'Cadastre quem vai dar aula — ou pule se por enquanto só você administra.',
      link: '/app/funcionarios/novo',
      linkLabel: 'Convidar professor',
      feito: this.temProfessores(),
    },
    {
      id: 'turma',
      titulo: 'Monte uma turma',
      descricao: 'Agrupe alunos por modalidade, nível e horário.',
      link: '/app/turmas/novo',
      linkLabel: 'Criar turma',
      feito: (this.resumo()?.turmasAtivas ?? 0) > 0,
    },
    {
      id: 'aluno',
      titulo: 'Cadastre seu primeiro aluno',
      descricao: 'Agora que a estrutura está pronta, comece a matricular!',
      link: '/app/alunos/novo',
      linkLabel: 'Cadastrar aluno',
      feito: (this.resumo()?.totalAlunos ?? 0) > 0,
    },
  ]);

  readonly setupCompleto = computed(() => this.passos().every(p => p.feito));
  readonly passosFeitos = computed(() => this.passos().filter(p => p.feito).length);

  /** Banner de retomada: já viu o assistente, não concluiu, setup ainda incompleto, e o assistente não está aberto agora. */
  readonly mostrarRetomada = computed(() =>
    !this.perfilProfessor && !this.carregando() && !this.setupCompleto() &&
    this.onboardingVisto() && !this.onboardingConcluido() && !this.wizardAberto(),
  );

  readonly mesNomes = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
  readonly mesAtual = new Date().getMonth();

  ngOnInit(): void {
    this.atualizar();
    if (!this.perfilProfessor) {
      this.verificarStatusModalidades();
      this.academiaService.getCurrent().subscribe({
        next: (res) => {
          const visto = res.dados?.onboardingBemVindoVisto === true;
          this.onboardingVisto.set(visto);
          this.onboardingConcluido.set(res.dados?.onboardingConcluido === true);
          // Primeira vez: abre o assistente sozinho. Depois disso, só reabre se o Admin pedir (card de retomada).
          this.wizardAberto.set(!visto);
        },
      });
    }
  }

  /** Abre o assistente — do zero ou retomando no primeiro passo ainda pendente. */
  abrirWizard(): void {
    const indicePendente = this.passos().findIndex((p) => !p.feito);
    this.wizardIndiceInicial.set(indicePendente === -1 ? 0 : indicePendente + 1); // +1 pois a etapa 0 é "boas-vindas"
    this.wizardAberto.set(true);
  }

  /** Fechado antes do fim (pulou, ou saiu pra fazer uma ação real) — marca como visto, mas não como concluído. */
  fecharWizard(): void {
    this.wizardAberto.set(false);
    if (!this.onboardingVisto()) {
      this.onboardingVisto.set(true);
      this.academiaService.marcarBemVindoVisto().subscribe({ error: () => {} });
    }
  }

  /** Chegou ao fim do assistente e confirmou. */
  concluirWizard(): void {
    this.wizardAberto.set(false);
    this.onboardingVisto.set(true);
    this.onboardingConcluido.set(true);
    this.academiaService.marcarOnboardingConcluido().subscribe({ error: () => {} });
  }

  /** Rebusca tudo da tela — os dados não são em tempo real. */
  atualizar(): void {
    this.carregar();
    if (this.perfilProfessor) return;
    this.alunoService.getAniversariantes().subscribe({
      next: (res) => this.aniversariantes.set(res.dados ?? []),
    });
    this.modalidadeService.getAll().subscribe({
      next: (res) => this.temModalidades.set((res.dados?.length ?? 0) > 0),
    });
    this.planoService.listar().subscribe({
      next: (res) => this.temPlanos.set((res.dados?.length ?? 0) > 0),
    });
    this.funcionarioService.getProfessores().subscribe({
      next: (res) => this.temProfessores.set((res.dados?.length ?? 0) > 0),
    });
    this.financeiroService.getResumo(this.anoAtual, this.mesAtualNum).subscribe({
      next: (res) => this.resumoFin.set(res.dados ?? null),
    });
    this.financeiroService.listar({ ano: this.anoAtual, mes: this.mesAtualNum, pageSize: 200 }).subscribe({
      next: (res) => this.pagamentosMes.set(res.dados ?? []),
    });
    this.dashboardService.getFrequencia(14).subscribe({
      next: (res) => this.frequencia.set(res.dados ?? []),
    });
  }

  /**
   * Checa o status real (`modalidades_status`), não a quantidade de
   * modalidades — uma inicialização parcial já deixa pelo menos 1
   * modalidade criada, então "lista vazia" não cobria esse caso. O
   * `ModalidadeInitService` decide sozinho se vale a pena chamar de novo
   * (cooldown + limite de tentativas), então aqui só reflete o resultado
   * na tela, sem nenhuma lógica de quando repetir.
   */
  private async verificarStatusModalidades(): Promise<void> {
    const academiaId = this.authService.currentUser()?.academiaId;
    if (!academiaId) return;

    await this.modalidadeInitService.verificarERetomarSeNecessario();

    const status = await this.modalidadeInitService.obterStatusAtual(academiaId);
    this.avisoModalidadesPendentes.set(status === 'pendente_revisao');
    this.inicializacaoModalidadesFalhou.set(status === 'erro' || status === 'pendente');
    this.modalidadeService.getAll().subscribe({
      next: (res) => this.temModalidades.set((res.dados?.length ?? 0) > 0),
    });
  }

  /** Botão manual — não espera o cooldown/limite automático, pra não deixar quem teve uma falha temporária preso esperando. */
  async tentarNovamenteModalidades(): Promise<void> {
    const academiaId = this.authService.currentUser()?.academiaId;
    if (!academiaId || this.tentandoNovamenteModalidades()) return;

    this.tentandoNovamenteModalidades.set(true);
    try {
      await this.modalidadeInitService.forcarAgora(academiaId);
      const status = await this.modalidadeInitService.obterStatusAtual(academiaId);
      this.avisoModalidadesPendentes.set(status === 'pendente_revisao');
      this.inicializacaoModalidadesFalhou.set(status === 'erro' || status === 'pendente');
      this.modalidadeService.getAll().subscribe({
        next: (res) => this.temModalidades.set((res.dados?.length ?? 0) > 0),
      });
    } finally {
      this.tentandoNovamenteModalidades.set(false);
    }
  }

  carregar(): void {
    this.carregando.set(true);
    this.erro.set('');
    this.dashboardService.getResumo().subscribe({
      next: (res) => { this.resumo.set(res.dados ?? null); this.carregando.set(false); },
      error: () => { this.erro.set('Erro ao carregar dados.'); this.carregando.set(false); },
    });
  }

  formatarMoeda(v: number): string {
    return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  formatarData(d?: string): string {
    if (!d) return '—';
    const [y, m, day] = d.split('-');
    return `${day}/${m}/${y}`;
  }
}
