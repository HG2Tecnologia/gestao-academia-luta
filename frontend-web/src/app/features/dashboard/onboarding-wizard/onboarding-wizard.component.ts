import { Component, EventEmitter, Input, Output, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';

export interface OnboardingPasso {
  id: string;
  titulo: string;
  descricao: string;
  link: string;
  linkLabel: string;
  feito: boolean;
}

type Etapa = { tipo: 'boas-vindas' } | { tipo: 'passo'; passo: OnboardingPasso } | { tipo: 'fim' };

/**
 * Assistente de configuração em tela cheia — substitui o antigo modal único
 * de boas-vindas. Paleta/tokens vêm de `~/Downloads/sensei-manager-lp-kit-v2`
 * (fundo #101010, superfícies #191919, dourado #D4A437) pra alinhar com a
 * nova landing page/login, intencionalmente isolado do tema claro do resto
 * do dashboard (é uma sobreposição de tela cheia, não um reskin da página).
 */
@Component({
  selector: 'app-onboarding-wizard',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './onboarding-wizard.component.html',
  styleUrls: ['./onboarding-wizard.component.css'],
})
export class OnboardingWizardComponent {
  @Input() nome = 'usuário';
  @Input() set indiceInicial(v: number) {
    this.indiceAtual.set(v);
  }
  @Input() set passos(valor: OnboardingPasso[]) {
    this._passos.set(valor);
  }
  get passos(): OnboardingPasso[] {
    return this._passos();
  }

  /** Fechado antes do fim (pulou) — pode ser retomado depois pelo card na dashboard. */
  @Output() fechar = new EventEmitter<void>();
  /** Chegou ao fim e confirmou — marca o assistente como concluído de verdade. */
  @Output() concluir = new EventEmitter<void>();
  /** Navegou pra uma ação real (ex.: criar modalidade) — o pai decide fechar o assistente pra não tampar a tela de destino. */
  @Output() irPara = new EventEmitter<string>();

  private readonly _passos = signal<OnboardingPasso[]>([]);
  readonly indiceAtual = signal(0);

  readonly etapas = computed<Etapa[]>(() => [
    { tipo: 'boas-vindas' },
    ...this._passos().map((passo) => ({ tipo: 'passo' as const, passo })),
    { tipo: 'fim' },
  ]);

  readonly etapaAtual = computed(() => this.etapas()[this.indiceAtual()]);
  /** Evita o template re-estreitar `etapaAtual().passo` em cada chamada (perde o narrowing do @switch). */
  readonly passoAtual = computed<OnboardingPasso | null>(() => {
    const etapa = this.etapaAtual();
    return etapa.tipo === 'passo' ? etapa.passo : null;
  });
  readonly totalEtapas = computed(() => this.etapas().length);
  readonly ehPrimeira = computed(() => this.indiceAtual() === 0);
  readonly ehUltima = computed(() => this.indiceAtual() === this.totalEtapas() - 1);
  readonly progressoPct = computed(() => ((this.indiceAtual() + 1) / this.totalEtapas()) * 100);

  voltar(): void {
    if (!this.ehPrimeira()) this.indiceAtual.update((i) => i - 1);
  }

  avancar(): void {
    if (this.ehUltima()) {
      this.concluir.emit();
      return;
    }
    this.indiceAtual.update((i) => i + 1);
  }

  pular(): void {
    this.fechar.emit();
  }

  irParaAcao(link: string): void {
    this.irPara.emit(link);
  }

  irParaEtapa(indice: number): void {
    this.indiceAtual.set(indice);
  }
}
