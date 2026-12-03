import { Component, inject, signal, computed, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { FinanceiroService } from '../../../../core/services/financeiro.service';
import { AlunoService } from '../../../../core/services/aluno.service';
import { FirebaseAuthService } from '../../../../core/services/firebase-auth.service';
import {
  PagamentoDto,
  ResumoFinanceiroDto,
  AlunoInadimplenteDto,
  AlunoSemPlanoDto,
  CreatePagamentoRequest,
  TipoPagamento,
  StatusPagamento,
} from '../../../../core/models/financeiro.model';
import { AlunoListaDto } from '../../../../core/models/aluno.model';
import { dataLocalISO } from '../../../../core/utils/date.util';

type Aba = 'pagamentos' | 'inadimplentes';

const MESES = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];

@Component({
  selector: 'app-financeiro-overview',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './financeiro-overview.component.html',
  styleUrls: ['./financeiro-overview.component.css'],
})
export class FinanceiroOverviewComponent implements OnInit {
  private readonly financeiroService = inject(FinanceiroService);
  private readonly alunoService = inject(AlunoService);
  private readonly authService = inject(FirebaseAuthService);

  readonly isAdmin = signal(false);

  // ── Navegação de mês ──────────────────────────────────────────
  private readonly hoje = new Date();
  readonly mesAtual = signal(this.hoje.getMonth() + 1);
  readonly anoAtual = signal(this.hoje.getFullYear());
  readonly nomeMes = computed(() => `${MESES[this.mesAtual() - 1]} ${this.anoAtual()}`);
  readonly ehMesAtual = computed(() => this.mesAtual() === this.hoje.getMonth() + 1 && this.anoAtual() === this.hoje.getFullYear());
  readonly ehMesFuturo = computed(() => {
    const ano = this.anoAtual(), mes = this.mesAtual(), hj = this.hoje;
    return ano > hj.getFullYear() || (ano === hj.getFullYear() && mes > hj.getMonth() + 1);
  });

  // ── Estado geral ──────────────────────────────────────────────
  readonly carregando = signal(true);
  readonly resumo = signal<ResumoFinanceiroDto | null>(null);
  readonly pagamentos = signal<PagamentoDto[]>([]);
  readonly alunos = signal<AlunoListaDto[]>([]);

  readonly abaAtiva = signal<Aba>('pagamentos');
  readonly filtroStatus = signal('');

  // ── Template da mensagem WhatsApp ─────────────────────────────
  readonly msgTemplate = signal('Olá {nome}! Temos um pagamento de {valor} {vencimento} em aberto. Poderia regularizar? Qualquer dúvida estamos à disposição! 😊');
  readonly modalMsgTemplate = signal(false);
  readonly msgTemplateEditando = signal('');

  // ── Dropdown de ações (3 pontinhos) ───────────────────────────
  readonly dropdownAcaoId = signal<string | null>(null);
  readonly dropdownPos = signal<{ top: number; right: number }>({ top: 0, right: 0 });

  // ── Modal novo pagamento ───────────────────────────────────────
  readonly modalNovoPagamento = signal(false);
  readonly salvando = signal(false);
  readonly erroSalvar = signal('');
  readonly modalExcluir = signal(false);
  readonly pagamentoParaExcluir = signal<PagamentoDto | null>(null);
  readonly excluindo = signal(false);

  // ── Modal editar valor ─────────────────────────────────────────
  readonly modalEditarValor = signal(false);
  readonly pagamentoEditando = signal<PagamentoDto | null>(null);
  readonly novoValor = signal(0);
  readonly salvandoValor = signal(false);

  readonly novoForm = signal<CreatePagamentoRequest>({
    alunoId: '', tipo: 1, status: 2, valor: 0,
    descricao: '', dataVencimento: '', dataPagamento: '', formaPagamento: '', observacoes: '',
  });

  readonly tiposPagamento = Object.entries(TipoPagamento).map(([k, v]) => ({ valor: Number(k), label: v }));
  readonly statusPagamento = Object.entries(StatusPagamento).map(([k, v]) => ({ valor: Number(k), label: v }));

  readonly dropdownAluno = signal(false);
  readonly filtroDropdownAluno = signal('');
  readonly alunoSelecionadoNome = signal('');

  readonly alunosFiltradosDropdown = computed(() => {
    const filtro = this.filtroDropdownAluno().toLowerCase().trim();
    return filtro ? this.alunos().filter(a => a.nome.toLowerCase().includes(filtro)) : this.alunos();
  });

  // ── Alunos sem plano ───────────────────────────────────────────
  readonly alunosSemPlano = signal<AlunoSemPlanoDto[]>([]);
  readonly modalAlunosSemPlano = signal(false);

  // ── Modo de seleção / marcar pago em lote ───────────────────────
  readonly modoSelecao = signal(false);
  readonly selecionados = signal<Set<string>>(new Set());
  readonly marcandoLote = signal(false);

  // ── Modal estornar / desconsiderar ───────────────────────────────
  readonly modalEstornar = signal(false);
  readonly modalDesconsiderar = signal(false);
  readonly pagamentoAcao = signal<PagamentoDto | null>(null);
  readonly processandoAcao = signal(false);

  // ── Ferramentas administrativas (duplicatas / órfãs / retroativa) ──
  readonly modalDuplicatas = signal(false);
  readonly modalOrfas = signal(false);
  readonly modalRetroativa = signal(false);
  readonly executandoFerramenta = signal(false);
  readonly resultadoFerramenta = signal('');
  readonly erroFerramenta = signal('');
  private readonly agora = new Date();
  readonly retroativaAno = signal(this.agora.getFullYear());
  readonly retroativaMes = signal(this.agora.getMonth() + 1);

  ngOnInit(): void {
    this.isAdmin.set(this.authService.getUser()?.perfil === 'Admin');
    this.atualizar();
  }

  /** Rebusca tudo da tela — os dados não são em tempo real. */
  atualizar(): void {
    this.carregarTudo();
    this.alunoService.getAll({ pageSize: 500 }).subscribe({
      next: res => this.alunos.set(res.dados?.itens ?? []),
    });
    this.financeiroService.getAlunosSemPlano().then((lista) => this.alunosSemPlano.set(lista)).catch(() => {});
  }

  // ── Navegação de mês ──────────────────────────────────────────
  irMesAnterior(): void {
    if (this.mesAtual() === 1) { this.mesAtual.set(12); this.anoAtual.update(a => a - 1); }
    else { this.mesAtual.update(m => m - 1); }
    this.carregarTudo();
  }

  irProximoMes(): void {
    if (this.mesAtual() === 12) { this.mesAtual.set(1); this.anoAtual.update(a => a + 1); }
    else { this.mesAtual.update(m => m + 1); }
    this.carregarTudo();
  }

  irMesAtual(): void {
    this.mesAtual.set(this.hoje.getMonth() + 1);
    this.anoAtual.set(this.hoje.getFullYear());
    this.carregarTudo();
  }

  // ── Carregamento ──────────────────────────────────────────────
  carregarTudo(): void {
    this.carregando.set(true);
    const ano = this.anoAtual();
    const mes = this.mesAtual();

    // Auto-gera cobranças só para o mês atual (silenciosamente)
    if (this.ehMesAtual()) {
      this.financeiroService.gerarCobrancasMensais().subscribe({ error: () => {} });
    }

    this.financeiroService.getResumo(ano, mes).subscribe({
      next: res => { this.resumo.set(res.dados ?? null); this.carregando.set(false); },
      error: () => this.carregando.set(false),
    });

    this.financeiroService.listar({ ano, mes, pageSize: 200 }).subscribe({
      next: res => this.pagamentos.set(res.dados ?? []),
    });
  }

  selecionarAba(aba: Aba): void {
    this.abaAtiva.set(aba);
  }

  // ── Dropdown ações ────────────────────────────────────────────
  toggleDropdownAcao(id: string, event: MouseEvent): void {
    event.stopPropagation();
    if (this.dropdownAcaoId() === id) { this.dropdownAcaoId.set(null); return; }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.dropdownPos.set({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
    this.dropdownAcaoId.set(id);
  }

  fecharDropdownAcao(): void { this.dropdownAcaoId.set(null); }

  // ── WhatsApp ──────────────────────────────────────────────────
  abrirWhatsApp(p: PagamentoDto): void {
    if (!p.telefoneAluno) return;
    const tel = p.telefoneAluno.replace(/\D/g, '');
    const nome = p.nomeAluno.split(' ')[0];
    const valor = this.formatarMoeda(p.valor);
    const venc = p.dataVencimento ? `com vencimento em ${this.formatarData(p.dataVencimento)}` : '';
    const msg = this.msgTemplate()
      .replace('{nome}', nome)
      .replace('{valor}', valor)
      .replace('{vencimento}', venc);
    window.open(`https://wa.me/55${tel}?text=${encodeURIComponent(msg)}`, '_blank');
    this.fecharDropdownAcao();
  }

  previewMsg(): string {
    return this.msgTemplateEditando()
      .replace('{nome}', 'João')
      .replace('{valor}', 'R$ 150,00')
      .replace('{vencimento}', 'com vencimento em 20/06/2025');
  }

  abrirModalMsgTemplate(): void {
    this.msgTemplateEditando.set(this.msgTemplate());
    this.modalMsgTemplate.set(true);
  }

  salvarMsgTemplate(): void {
    this.msgTemplate.set(this.msgTemplateEditando());
    this.modalMsgTemplate.set(false);
  }

  // ── Pagamentos ────────────────────────────────────────────────
  get pagamentosFiltrados(): PagamentoDto[] {
    const s = this.filtroStatus();
    return s ? this.pagamentos().filter(p => p.status === s) : this.pagamentos();
  }

  abrirModalNovoPagamento(): void {
    this.novoForm.set({ alunoId: '', tipo: 1, status: 2, valor: 0, descricao: '', dataVencimento: '', dataPagamento: '', formaPagamento: '', observacoes: '' });
    this.alunoSelecionadoNome.set('');
    this.filtroDropdownAluno.set('');
    this.erroSalvar.set('');
    this.modalNovoPagamento.set(true);
  }

  selecionarAluno(aluno: AlunoListaDto): void {
    this.novoForm.update(f => ({ ...f, alunoId: aluno.id }));
    this.alunoSelecionadoNome.set(aluno.nome);
    this.dropdownAluno.set(false);
    this.filtroDropdownAluno.set('');
  }

  updateForm(campo: string, valor: string | number): void {
    this.novoForm.update(f => ({ ...f, [campo]: valor }));
  }

  salvarPagamento(): void {
    const form = this.novoForm();
    if (!form.alunoId) { this.erroSalvar.set('Selecione um aluno.'); return; }
    if (!form.valor || form.valor <= 0) { this.erroSalvar.set('Informe um valor válido.'); return; }
    this.salvando.set(true);
    this.erroSalvar.set('');
    this.financeiroService.criar(form).subscribe({
      next: () => { this.modalNovoPagamento.set(false); this.salvando.set(false); this.carregarTudo(); },
      error: () => { this.erroSalvar.set('Erro ao salvar pagamento.'); this.salvando.set(false); },
    });
  }

  confirmarExcluir(p: PagamentoDto): void {
    this.pagamentoParaExcluir.set(p);
    this.modalExcluir.set(true);
    this.fecharDropdownAcao();
  }

  /** Cobrança auto-gerada (`origem === 'auto'`) tem ID determinístico — excluir o doc de verdade só libera o ID, que a próxima geração automática recria. Por isso, pra essa, "excluir" desconsidera (status 4) em vez de apagar; só cobrança avulsa é excluída de fato. */
  executarExcluir(): void {
    const p = this.pagamentoParaExcluir();
    if (!p) return;
    this.excluindo.set(true);
    this.excluirOuDesconsiderar(p);
  }

  marcarComoPago(p: PagamentoDto): void {
    const hoje = dataLocalISO();
    this.financeiroService.atualizar(p.id, { status: 1, dataPagamento: hoje }).subscribe({
      next: () => { this.fecharDropdownAcao(); this.carregarTudo(); },
    });
  }

  abrirEditarValor(p: PagamentoDto): void {
    this.pagamentoEditando.set(p);
    this.novoValor.set(p.valor);
    this.modalEditarValor.set(true);
    this.fecharDropdownAcao();
  }

  salvarNovoValor(): void {
    const p = this.pagamentoEditando();
    if (!p || this.novoValor() <= 0) return;
    this.salvandoValor.set(true);
    this.financeiroService.atualizar(p.id, { status: p.status === 'Pago' ? 1 : p.status === 'Pendente' ? 2 : p.status === 'Atrasado' ? 3 : p.status === 'Desconsiderado' ? 4 : 5, valor: this.novoValor() }).subscribe({
      next: () => { this.modalEditarValor.set(false); this.salvandoValor.set(false); this.carregarTudo(); },
      error: () => this.salvandoValor.set(false),
    });
  }

  // ── Helpers ────────────────────────────────────────────────────
  formatarMoeda(valor: number): string {
    return valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  formatarData(data?: string): string {
    if (!data) return '—';
    const [y, m, d] = data.split('-');
    return `${d}/${m}/${y}`;
  }

  badgeStatus(status: string): string {
    const map: Record<string, string> = {
      Pago: 'badge-pago', Pendente: 'badge-pendente',
      Atrasado: 'badge-atrasado', Desconsiderado: 'badge-desconsiderado', Previsto: 'badge-previsto',
    };
    return map[status] ?? '';
  }

  get inadimplentes(): AlunoInadimplenteDto[] {
    return this.resumo()?.inadimplentes ?? [];
  }

  // ── Alunos sem plano ───────────────────────────────────────────
  abrirAlunosSemPlano(): void {
    this.fecharDropdownAcao();
    this.modalAlunosSemPlano.set(true);
  }

  // ── Estornar / Desconsiderar / Restaurar ────────────────────────
  abrirEstornar(p: PagamentoDto): void {
    this.pagamentoAcao.set(p);
    this.modalEstornar.set(true);
    this.fecharDropdownAcao();
  }

  confirmarEstornar(): void {
    const p = this.pagamentoAcao();
    if (!p) return;
    this.processandoAcao.set(true);
    this.financeiroService.estornar(p.id).subscribe({
      next: () => { this.modalEstornar.set(false); this.processandoAcao.set(false); this.carregarTudo(); },
      error: () => this.processandoAcao.set(false),
    });
  }

  abrirDesconsiderar(p: PagamentoDto): void {
    this.pagamentoAcao.set(p);
    this.modalDesconsiderar.set(true);
    this.fecharDropdownAcao();
  }

  confirmarDesconsiderar(): void {
    const p = this.pagamentoAcao();
    if (!p) return;
    this.processandoAcao.set(true);
    this.financeiroService.desconsiderar(p.id).subscribe({
      next: () => { this.modalDesconsiderar.set(false); this.processandoAcao.set(false); this.carregarTudo(); },
      error: () => this.processandoAcao.set(false),
    });
  }

  restaurar(p: PagamentoDto): void {
    this.fecharDropdownAcao();
    this.financeiroService.restaurar(p.id).subscribe({ next: () => this.carregarTudo() });
  }

  excluirOuDesconsiderar(p: PagamentoDto): void {
    this.financeiroService.excluirOuDesconsiderar(p).subscribe({
      next: () => { this.modalExcluir.set(false); this.excluindo.set(false); this.pagamentoParaExcluir.set(null); this.carregarTudo(); },
      error: () => this.excluindo.set(false),
    });
  }

  // ── Seleção / marcar pago em lote ───────────────────────────────
  toggleModoSelecao(): void {
    this.modoSelecao.update((v) => !v);
    this.selecionados.set(new Set());
  }

  toggleSelecionado(id: string): void {
    this.selecionados.update((s) => {
      const novo = new Set(s);
      if (novo.has(id)) novo.delete(id); else novo.add(id);
      return novo;
    });
  }

  marcarPagoEmLote(): void {
    const ids = [...this.selecionados()];
    if (!ids.length) return;
    this.marcandoLote.set(true);
    this.financeiroService.marcarPagoEmLote(ids).subscribe({
      next: () => {
        this.marcandoLote.set(false);
        this.modoSelecao.set(false);
        this.selecionados.set(new Set());
        this.carregarTudo();
      },
      error: () => this.marcandoLote.set(false),
    });
  }

  // ── Exportar financeiro (CSV, compatível com Excel) ─────────────
  exportarCsv(): void {
    const linhas = this.pagamentosFiltrados;
    const cabecalho = ['Aluno', 'Tipo', 'Valor', 'Vencimento', 'Status', 'Data de pagamento'];
    const escapar = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const corpo = linhas.map((p) => [
      p.nomeAluno,
      p.tipo,
      this.formatarMoeda(p.valor),
      this.formatarData(p.dataVencimento),
      p.status,
      this.formatarData(p.dataPagamento),
    ].map((v) => escapar(String(v))).join(';'));
    const csv = '﻿' + [cabecalho.map(escapar).join(';'), ...corpo].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `financeiro-${this.anoAtual()}-${String(this.mesAtual()).padStart(2, '0')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ── Ferramentas administrativas ──────────────────────────────────
  abrirModalDuplicatas(): void {
    this.resultadoFerramenta.set('');
    this.erroFerramenta.set('');
    this.modalDuplicatas.set(true);
  }

  confirmarCorrigirDuplicatas(): void {
    this.executandoFerramenta.set(true);
    this.erroFerramenta.set('');
    this.financeiroService.corrigirDuplicatas().subscribe({
      next: (res) => {
        const r = res.dados!;
        this.resultadoFerramenta.set(
          `${r.gruposComDuplicata} grupo(s) com duplicata · ${r.resolvidasAutomaticamente} corrigida(s) automaticamente · ${r.ignoradasRevisaoManual} para revisão manual.`,
        );
        this.executandoFerramenta.set(false);
        this.carregarTudo();
      },
      error: () => { this.erroFerramenta.set('Não foi possível corrigir as mensalidades duplicadas. Tente novamente.'); this.executandoFerramenta.set(false); },
    });
  }

  abrirModalOrfas(): void {
    this.resultadoFerramenta.set('');
    this.erroFerramenta.set('');
    this.modalOrfas.set(true);
  }

  confirmarLimparOrfas(): void {
    this.executandoFerramenta.set(true);
    this.erroFerramenta.set('');
    this.financeiroService.limparOrfas().subscribe({
      next: (res) => {
        const r = res.dados!;
        this.resultadoFerramenta.set(`${r.cobrancasAnalisadas} cobrança(s) pendente(s) analisada(s) · ${r.cobrancasCanceladas} cancelada(s) por estarem órfãs.`);
        this.executandoFerramenta.set(false);
        this.carregarTudo();
      },
      error: () => { this.erroFerramenta.set('Não foi possível limpar as cobranças órfãs. Tente novamente.'); this.executandoFerramenta.set(false); },
    });
  }

  abrirModalRetroativa(): void {
    this.retroativaAno.set(this.anoAtual());
    this.retroativaMes.set(this.mesAtual());
    this.resultadoFerramenta.set('');
    this.erroFerramenta.set('');
    this.modalRetroativa.set(true);
  }

  retroativaMesAnterior(): void {
    if (this.retroativaMes() === 1) { this.retroativaMes.set(12); this.retroativaAno.update((a) => a - 1); }
    else this.retroativaMes.update((m) => m - 1);
  }

  retroativaProximoMes(): void {
    if (this.retroativaMes() === 12) { this.retroativaMes.set(1); this.retroativaAno.update((a) => a + 1); }
    else this.retroativaMes.update((m) => m + 1);
  }

  get retroativaLabel(): string {
    return `${MESES[this.retroativaMes() - 1]} ${this.retroativaAno()}`;
  }

  confirmarLimpezaRetroativa(): void {
    const periodo = `${this.retroativaAno()}-${String(this.retroativaMes()).padStart(2, '0')}`;
    this.executandoFerramenta.set(true);
    this.erroFerramenta.set('');
    this.financeiroService.limpezaRetroativa(periodo).subscribe({
      next: (res) => {
        this.resultadoFerramenta.set(`${res.dados!.desconsideradas} cobrança(s) retroativa(s) desconsiderada(s).`);
        this.executandoFerramenta.set(false);
        this.carregarTudo();
      },
      error: () => { this.erroFerramenta.set('Não foi possível limpar as cobranças retroativas. Tente novamente.'); this.executandoFerramenta.set(false); },
    });
  }
}
