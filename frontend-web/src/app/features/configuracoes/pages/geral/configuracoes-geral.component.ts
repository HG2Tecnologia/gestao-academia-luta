import { Component, inject, signal, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, Validators } from '@angular/forms';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AcademiaService } from '../../../../core/services/academia.service';
import { FirebaseAuthService } from '../../../../core/services/firebase-auth.service';
import { UsuarioService, MeuPerfilDto } from '../../../../core/services/usuario.service';
import { AcademiaDto, UpdateAcademiaConfigRequest } from '../../../../core/models/academia.model';
import { senhaForteValidator } from '../../../../shared/password-policy';
import { PasswordRequirementsComponent } from '../../../../shared/components/password-requirements/password-requirements.component';

@Component({
  selector: 'app-configuracoes-geral',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, FormsModule, PasswordRequirementsComponent],
  templateUrl: './configuracoes-geral.component.html',
})
export class ConfiguracoesGeralComponent implements OnInit {
  private readonly academiaService = inject(AcademiaService);
  private readonly authService = inject(FirebaseAuthService);
  private readonly usuarioService = inject(UsuarioService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder);

  readonly academia = signal<AcademiaDto | null>(null);
  readonly carregando = signal(true);
  readonly salvando = signal(false);
  readonly salvoOk = signal(false);
  readonly erro = signal('');

  readonly modalSenhaAberto = signal(false);
  readonly salvandoSenha = signal(false);
  readonly erroSenha = signal('');
  readonly senhaOk = signal(false);

  // Meu Perfil
  readonly meuPerfil = signal<MeuPerfilDto | null>(null);
  readonly salvandoPerfil = signal(false);
  readonly perfilOk = signal(false);
  readonly erroPerfil = signal('');

  readonly isAdmin = signal(false);

  readonly formInfo = this.fb.group({
    nome: ['', Validators.required],
    email: ['', [Validators.required, Validators.email]],
    telefone: [''],
  });

  readonly formPerfil = this.fb.group({
    nome: ['', Validators.required],
    telefone: [''],
  });

  readonly formSenha = this.fb.group({
    senhaAtual: ['', Validators.required],
    novaSenha: ['', [Validators.required, senhaForteValidator]],
    confirmarSenha: ['', Validators.required],
  });

  // ── Logo ────────────────────────────────────────────────────────
  readonly salvandoLogo = signal(false);
  readonly erroLogo = signal('');

  // ── Toggles simples (salvam na hora, com rollback em caso de erro) ──
  readonly salvandoToggle = signal<string | null>(null);

  // ── Comunicação ───────────────────────────────────────────────────
  readonly mensagemEvasao = signal('');
  readonly salvandoMsg = signal(false);
  readonly msgSalva = signal(false);

  // ── Financeiro: taxa de atraso ────────────────────────────────────
  readonly taxaAtrasoTipo = signal(0);
  readonly taxaAtrasoValor = signal(0);
  readonly salvandoTaxa = signal(false);
  readonly taxaSalva = signal(false);

  // ── Check-in: carência ─────────────────────────────────────────────
  readonly carenciaDias = signal(3);
  readonly salvandoCarencia = signal(false);
  readonly carenciaSalva = signal(false);

  // ── Check-in manual: janela ────────────────────────────────────────
  readonly checkinAntesMinutos = signal(60);
  readonly checkinDepoisMinutos = signal(0);
  readonly salvandoJanela = signal(false);
  readonly janelaSalva = signal(false);

  // ── Limite de dias por semana ──────────────────────────────────────
  readonly limiteDiasSemanaModo = signal('off');
  readonly salvandoLimite = signal(false);
  readonly limiteSalvo = signal(false);

  // ── Graduação: presenças mínimas ───────────────────────────────────
  readonly presencasMinimas = signal(40);
  readonly salvandoPresencas = signal(false);
  readonly presencasSalvas = signal(false);

  // ── Excluir conta ───────────────────────────────────────────────────
  readonly modalExcluirAberto = signal(false);
  readonly confirmacaoNomeExcluir = signal('');
  readonly excluindoConta = signal(false);
  readonly erroExcluir = signal('');

  ngOnInit(): void {
    this.isAdmin.set(this.authService.getUser()?.perfil === 'Admin');

    this.academiaService.getCurrent().subscribe({
      next: (res) => {
        if (res.dados) {
          const a = res.dados;
          this.academia.set(a);
          this.formInfo.patchValue({ nome: a.nome, email: a.email, telefone: a.telefone ?? '' });
          this.mensagemEvasao.set(a.mensagemEvasao ?? '');
          this.taxaAtrasoTipo.set(a.taxaAtrasoTipo);
          this.taxaAtrasoValor.set(a.taxaAtrasoValor);
          this.carenciaDias.set(a.bloqueioCheckinCarenciaDias);
          this.checkinAntesMinutos.set(a.checkinManualAntesMinutos);
          this.checkinDepoisMinutos.set(a.checkinManualDepoisMinutos);
          this.limiteDiasSemanaModo.set(a.limiteDiasSemanaModo);
          this.presencasMinimas.set(a.notifGraduacaoPresencasMinimas);
        }
        this.carregando.set(false);
      },
      error: () => { this.erro.set('Erro ao carregar dados da academia.'); this.carregando.set(false); },
    });

    this.usuarioService.getMeuPerfil().subscribe({
      next: (res) => {
        if (res.dados) {
          this.meuPerfil.set(res.dados);
          this.formPerfil.patchValue({ nome: res.dados.nome, telefone: res.dados.telefone ?? '' });
        }
      },
    });
  }

  salvarPerfil(): void {
    if (this.formPerfil.invalid) { this.formPerfil.markAllAsTouched(); return; }
    this.salvandoPerfil.set(true);
    this.perfilOk.set(false);
    this.erroPerfil.set('');
    const v = this.formPerfil.value;
    this.usuarioService.atualizarMeuPerfil({ nome: v.nome!, telefone: v.telefone || undefined }).subscribe({
      next: (res) => {
        this.salvandoPerfil.set(false);
        if (res.sucesso) { this.meuPerfil.set(res.dados ?? null); this.perfilOk.set(true); }
        else { this.erroPerfil.set(res.mensagem ?? 'Erro ao salvar.'); }
      },
      error: (err) => { this.salvandoPerfil.set(false); this.erroPerfil.set(err.error?.mensagem ?? 'Erro ao salvar.'); },
    });
  }

  salvarInfo(): void {
    if (this.formInfo.invalid) { this.formInfo.markAllAsTouched(); return; }
    this.salvando.set(true);
    this.salvoOk.set(false);
    this.erro.set('');
    const v = this.formInfo.value;
    this.academiaService.update({
      nome: v.nome!,
      email: v.email!,
      telefone: v.telefone || undefined,
    }).subscribe({
      next: (res) => {
        if (res.sucesso) { this.academia.set({ ...this.academia()!, ...res.dados }); this.salvoOk.set(true); }
        else { this.erro.set(res.mensagem ?? 'Erro ao salvar.'); }
        this.salvando.set(false);
      },
      error: (err) => { this.erro.set(err.error?.mensagem ?? 'Erro ao salvar.'); this.salvando.set(false); },
    });
  }

  abrirModalSenha(): void { this.formSenha.reset(); this.erroSenha.set(''); this.senhaOk.set(false); this.modalSenhaAberto.set(true); }
  fecharModalSenha(): void { this.modalSenhaAberto.set(false); }

  async salvarSenha(): Promise<void> {
    if (this.formSenha.invalid) { this.formSenha.markAllAsTouched(); return; }
    const v = this.formSenha.value;
    if (v.novaSenha !== v.confirmarSenha) { this.erroSenha.set('As senhas não coincidem.'); return; }
    this.salvandoSenha.set(true);
    this.erroSenha.set('');
    try {
      await this.authService.alterarSenha(v.senhaAtual!, v.novaSenha!);
      this.salvandoSenha.set(false);
      this.senhaOk.set(true);
      setTimeout(() => this.fecharModalSenha(), 1800);
    } catch (err: any) {
      this.salvandoSenha.set(false);
      const codigo = err?.code;
      if (codigo === 'auth/invalid-credential' || codigo === 'auth/wrong-password') {
        this.erroSenha.set('Senha atual incorreta.');
      } else if (codigo === 'auth/weak-password') {
        this.erroSenha.set('A nova senha é muito fraca.');
      } else {
        this.erroSenha.set('Erro ao alterar senha.');
      }
    }
  }

  iniciais(nome: string): string { return nome.split(' ').slice(0, 2).map(p => p[0]).join('').toUpperCase(); }

  // ── Logo ────────────────────────────────────────────────────────────
  selecionarLogo(input: HTMLInputElement): void {
    const file = input.files?.[0];
    if (!file) return;
    this.erroLogo.set('');
    const reader = new FileReader();
    reader.onload = () => this.salvarLogo(reader.result as string);
    reader.onerror = () => this.erroLogo.set('Não foi possível ler a imagem.');
    reader.readAsDataURL(file);
    input.value = '';
  }

  removerLogo(): void {
    this.salvarLogo(null);
  }

  private salvarLogo(logoUrl: string | null): void {
    this.salvandoLogo.set(true);
    this.academiaService.updateConfig({ logoUrl }).subscribe({
      next: () => { this.academia.update((a) => a && { ...a, logoUrl: logoUrl ?? undefined }); this.salvandoLogo.set(false); },
      error: () => { this.erroLogo.set('Erro ao salvar a logo.'); this.salvandoLogo.set(false); },
    });
  }

  // ── Toggles genéricos ────────────────────────────────────────────────
  toggle(campo: keyof UpdateAcademiaConfigRequest, valorAtual: boolean): void {
    const novo = !valorAtual;
    this.salvandoToggle.set(campo);
    this.academia.update((a) => a && { ...a, [campo]: novo });
    this.academiaService.updateConfig({ [campo]: novo } as UpdateAcademiaConfigRequest).subscribe({
      next: () => this.salvandoToggle.set(null),
      error: () => {
        this.academia.update((a) => a && { ...a, [campo]: valorAtual });
        this.salvandoToggle.set(null);
      },
    });
  }

  // ── Mensagem de retorno ───────────────────────────────────────────────
  salvarMensagemEvasao(): void {
    this.salvandoMsg.set(true);
    this.msgSalva.set(false);
    this.academiaService.updateConfig({ mensagemEvasao: this.mensagemEvasao().trim() || null }).subscribe({
      next: () => { this.salvandoMsg.set(false); this.msgSalva.set(true); },
      error: () => this.salvandoMsg.set(false),
    });
  }

  // ── Taxa de atraso ──────────────────────────────────────────────────
  salvarTaxaAtraso(): void {
    this.salvandoTaxa.set(true);
    this.taxaSalva.set(false);
    this.academiaService.updateConfig({
      taxaAtrasoTipo: this.taxaAtrasoTipo(),
      taxaAtrasoValor: this.taxaAtrasoValor(),
    }).subscribe({
      next: () => { this.salvandoTaxa.set(false); this.taxaSalva.set(true); },
      error: () => this.salvandoTaxa.set(false),
    });
  }

  // ── Carência de check-in ──────────────────────────────────────────────
  salvarCarencia(): void {
    this.salvandoCarencia.set(true);
    this.carenciaSalva.set(false);
    this.academiaService.updateConfig({ bloqueioCheckinCarenciaDias: this.carenciaDias() }).subscribe({
      next: () => { this.salvandoCarencia.set(false); this.carenciaSalva.set(true); },
      error: () => this.salvandoCarencia.set(false),
    });
  }

  // ── Janela de check-in manual ──────────────────────────────────────────
  salvarJanela(): void {
    this.salvandoJanela.set(true);
    this.janelaSalva.set(false);
    this.academiaService.updateConfig({
      checkinManualAntesMinutos: this.checkinAntesMinutos(),
      checkinManualDepoisMinutos: this.checkinDepoisMinutos(),
    }).subscribe({
      next: () => { this.salvandoJanela.set(false); this.janelaSalva.set(true); },
      error: () => this.salvandoJanela.set(false),
    });
  }

  // ── Limite de dias por semana ──────────────────────────────────────────
  selecionarLimiteDiasSemana(modo: string): void {
    this.limiteDiasSemanaModo.set(modo);
    this.salvandoLimite.set(true);
    this.limiteSalvo.set(false);
    this.academiaService.updateConfig({ limiteDiasSemanaModo: modo }).subscribe({
      next: () => { this.salvandoLimite.set(false); this.limiteSalvo.set(true); },
      error: () => this.salvandoLimite.set(false),
    });
  }

  // ── Presenças mínimas pra graduação ─────────────────────────────────────
  salvarPresencasMinimas(): void {
    this.salvandoPresencas.set(true);
    this.presencasSalvas.set(false);
    this.academiaService.updateConfig({ notifGraduacaoPresencasMinimas: this.presencasMinimas() }).subscribe({
      next: () => { this.salvandoPresencas.set(false); this.presencasSalvas.set(true); },
      error: () => this.salvandoPresencas.set(false),
    });
  }

  // ── Excluir conta ───────────────────────────────────────────────────────
  private static normalizarNome(v: string): string {
    return v.trim().replace(/\s+/g, ' ').toLowerCase();
  }

  get confirmacaoNomeConfere(): boolean {
    const nomeAcademia = this.academia()?.nome ?? '';
    return nomeAcademia.trim().length > 0 &&
      ConfiguracoesGeralComponent.normalizarNome(this.confirmacaoNomeExcluir()) === ConfiguracoesGeralComponent.normalizarNome(nomeAcademia);
  }

  abrirModalExcluir(): void {
    this.confirmacaoNomeExcluir.set('');
    this.erroExcluir.set('');
    this.modalExcluirAberto.set(true);
  }

  fecharModalExcluir(): void {
    if (this.excluindoConta()) return;
    this.modalExcluirAberto.set(false);
  }

  async confirmarExcluirConta(): Promise<void> {
    const academiaId = this.academia()?.id;
    if (!academiaId || !this.confirmacaoNomeConfere) return;
    this.excluindoConta.set(true);
    this.erroExcluir.set('');
    try {
      await this.authService.excluirMinhaConta(academiaId, this.confirmacaoNomeExcluir());
      this.router.navigate(['/login']);
    } catch (err: any) {
      const codigo: string = err?.code ?? '';
      this.erroExcluir.set(
        codigo.includes('failed-precondition')
          ? 'O nome digitado não confere com o nome da academia.'
          : 'Erro ao excluir conta. Tente novamente.',
      );
    } finally {
      this.excluindoConta.set(false);
    }
  }
}
