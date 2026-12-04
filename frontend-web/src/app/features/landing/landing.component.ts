import {
  AfterViewInit,
  Component,
  computed,
  ElementRef,
  inject,
  OnDestroy,
  OnInit,
  PLATFORM_ID,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { DOCUMENT, isPlatformBrowser } from '@angular/common';

@Component({
  selector: 'app-landing',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './landing.component.html',
  styleUrls: ['./landing.component.css'],
})
export class LandingComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly el = inject(ElementRef);
  private readonly document = inject(DOCUMENT);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly intervals: ReturnType<typeof setInterval>[] = [];
  private observer: IntersectionObserver | null = null;

  readonly billingPeriod = signal<'mensal' | 'trimestral' | 'anual'>('mensal');
  readonly menuAberto = signal(false);

  readonly chatOpen = signal(false);
  readonly faqAberto = signal<number | null>(null);
  readonly trialModalOpen = signal(false);
  toggleChat(): void { this.chatOpen.update(v => !v); }
  toggleFaq(i: number): void { this.faqAberto.update(v => v === i ? null : i); }
  openTrialModal(): void { this.trialModalOpen.set(true); }
  closeTrialModal(): void { this.trialModalOpen.set(false); }

  readonly faqItems = [
    {
      q: 'Como funciona o período grátis?',
      a: '30 dias com o Black Belt completo liberado — app e sistema web, sem limites, sem cartão de crédito. Ao final do período, você assina pelo app o Sensei PRO (só app) ou o Black Belt (app + web) para continuar usando; sem assinatura, o acesso é bloqueado.',
    },
    {
      q: 'Posso migrar minha planilha de alunos?',
      a: 'Sim! Manda sua planilha e a gente importa tudo pra você sem custo, em até 4 horas.',
    },
    {
      q: 'Qual a diferença entre o Sensei PRO e o Black Belt?',
      a: 'Os dois liberam o aplicativo sem limites. O Black Belt inclui também o sistema web, para gerir a academia pelo computador.',
    },
    {
      q: 'Funciona para qual modalidade?',
      a: 'Qualquer uma. Jiu-Jitsu, Muay Thai, Boxe, MMA, Karatê, Judô, Taekwondo... feito para todas as artes marciais.',
    },
    {
      q: 'Como funciona a geração de mensalidades?',
      a: 'Você define o valor e o dia de vencimento por modalidade ou plano, e o sistema gera a cobrança automaticamente todo mês. O recebimento em si (Pix, dinheiro, cartão) é do seu jeito — o sistema organiza quem pagou, quem está pendente e quem está atrasado.',
    },
    {
      q: 'Posso cancelar quando quiser?',
      a: 'Sim. A assinatura é feita direto na sua conta da App Store ou do Google Play, então cancelamento, troca de plano e reembolso são tratados por lá (ou pelo próprio app) — sem taxa de cancelamento. O acesso vale até o fim do período já pago.',
    },
    {
      q: 'Os planos trimestral e anual são parcelados?',
      a: 'Não. O valor é cobrado em uma parcela única na sua conta da loja (ex.: R$ 149,90 de uma vez no plano trimestral) — o "preço por mês" mostrado aqui é só pra facilitar a comparação, não é parcelamento no cartão.',
    },
  ];

  /** Preços das lojas. Mudou lá, mude aqui, no SEO e em plan_catalog.dart. */
  private readonly precos = {
    mensal: {
      pro: { porMes: '69,99', nota: 'Cobrado todo mês', economia: '' },
      black: { porMes: '99,99', nota: 'Cobrado todo mês', economia: '' },
    },
    trimestral: {
      pro: { porMes: '49,97', nota: 'Cobrado R$ 149,90 em parcela única a cada 3 meses', economia: '29%' },
      black: { porMes: '76,63', nota: 'Cobrado R$ 229,90 em parcela única a cada 3 meses', economia: '23%' },
    },
    anual: {
      pro: { porMes: '41,66', nota: 'Cobrado R$ 499,90 em parcela única por ano', economia: '40%' },
      black: { porMes: '62,49', nota: 'Cobrado R$ 749,90 em parcela única por ano', economia: '38%' },
    },
  };

  readonly planosPagos = computed(() => {
    const preco = this.precos[this.billingPeriod()];
    return [
      {
        chave: 'pro',
        nome: 'Sensei PRO',
        selo: 'Só app',
        descricao: 'O aplicativo completo, sem limites e sem anúncios.',
        destaque: true,
        recursos: this.recursosPro,
        ...preco.pro,
      },
      {
        chave: 'black',
        nome: 'Black Belt',
        selo: 'App + web',
        descricao: 'Tudo do PRO e o sistema web para gerir pelo computador.',
        destaque: false,
        recursos: ['Tudo do Sensei PRO', 'Sistema web no computador', 'Os mesmos dados no app e no web'],
        ...preco.black,
      },
    ];
  });

  readonly disciplinas = [
    'JIU-JITSU', 'MUAY THAI', 'BOXE', 'MMA',
    'KARATÊ', 'TAEKWONDO', 'WRESTLING', 'KICKBOXING', 'JUDÔ', 'CAPOEIRA',
  ];
  readonly disciplinasMarquee = [...this.disciplinas, ...this.disciplinas];

  private readonly recursosPro = [
    'Alunos, turmas e equipe sem limite',
    'App sem anúncios',
    'Relatório oficial de presenças',
    'Exportação financeira em PDF e Excel',
    'Alertas de evasão e de próximos da graduação',
    'Rankings personalizados sem limite',
    'Notícias da academia',
    'Regras de check-in e cobrança por modalidade',
  ];

  ngOnInit(): void {
    this.document.body.style.setProperty('background', '#0a0a0a');
    this.document.body.style.setProperty('color', '#fafaf7');
  }

  ngAfterViewInit(): void {
    if (!this.isBrowser) return;

    this.observer = new IntersectionObserver(
      (entries) =>
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add('in');
            this.observer!.unobserve(e.target);
          }
        }),
      { threshold: 0.1 },
    );
    this.el.nativeElement.querySelectorAll('[data-reveal]').forEach((el: Element) => {
      this.observer!.observe(el);
    });
  }

  ngOnDestroy(): void {
    this.intervals.forEach(clearInterval);
    this.observer?.disconnect();
    this.document.body.style.removeProperty('background');
    this.document.body.style.removeProperty('color');
  }

}
