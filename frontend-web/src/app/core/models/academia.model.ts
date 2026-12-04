export interface AcademiaDto {
  id: string;
  nome: string;
  subdominio: string;
  logoUrl?: string;
  email: string;
  telefone?: string;
  cnpj?: string;
  ativo: boolean;
  criadoEm: string;

  // Configurações avançadas — mesmo doc raiz lido/gravado pelo app mobile
  // (`mobile/lib/screens/admin/configuracoes_screen.dart`).
  mensagemEvasao?: string;
  bloqueioCheckinAtivo: boolean;
  bloqueioCheckinCarenciaDias: number;
  checkinManualAtivo: boolean;
  checkinManualAntesMinutos: number;
  checkinManualDepoisMinutos: number;
  taxaAtrasoAtiva: boolean;
  taxaAtrasoTipo: number; // 0=percentual, 1=fixo
  taxaAtrasoValor: number;
  cobrancaPorModalidadeAtiva: boolean;
  limiteDiasSemanaModo: string; // 'off' | 'aviso' | 'bloqueio'
  faltaAutomaticaAtiva: boolean;
  grausColoridosDisponivel: boolean;
  notifEvasaoAtivo: boolean;
  notifGraduacaoAtivo: boolean;
  notifGraduacaoPresencasMinimas: number;
  reconhecimentoFacialAtivo: boolean;

  // Onboarding — não existe no app mobile (lá o modal é sempre reavaliado
  // client-side, sem persistir), mas o web precisa persistir pra não
  // reabrir toda vez que o Admin dá F5 no dashboard.
  onboardingBemVindoVisto: boolean;
}

export interface UpdateAcademiaRequest {
  nome: string;
  email: string;
  telefone?: string;
  cnpj?: string;
}

/** Payload parcial para `AcademiaService.updateConfig` — só os campos avançados, gravados independentemente dos dados básicos. */
export type UpdateAcademiaConfigRequest = Partial<{
  logoUrl: string | null;
  mensagemEvasao: string | null;
  bloqueioCheckinAtivo: boolean;
  bloqueioCheckinCarenciaDias: number;
  checkinManualAtivo: boolean;
  checkinManualAntesMinutos: number;
  checkinManualDepoisMinutos: number;
  taxaAtrasoAtiva: boolean;
  taxaAtrasoTipo: number;
  taxaAtrasoValor: number;
  cobrancaPorModalidadeAtiva: boolean;
  limiteDiasSemanaModo: string;
  faltaAutomaticaAtiva: boolean;
  grausColoridosDisponivel: boolean;
  notifEvasaoAtivo: boolean;
  notifGraduacaoAtivo: boolean;
  notifGraduacaoPresencasMinimas: number;
  reconhecimentoFacialAtivo: boolean;
  onboardingBemVindoVisto: boolean;
}>;
