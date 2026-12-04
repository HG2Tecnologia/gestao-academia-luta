import { Injectable, inject } from '@angular/core';
import { Observable, from, map } from 'rxjs';
import { doc, getDoc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase/firebase';
import { FirebaseAuthService } from './firebase-auth.service';
import { BaseResponse } from '../models/auth.model';
import { AcademiaDto, UpdateAcademiaConfigRequest, UpdateAcademiaRequest } from '../models/academia.model';

function ok<T>(dados: T): BaseResponse<T> {
  return { sucesso: true, dados, erros: [] };
}

/** camelCase (web/TS) → snake_case (campos reais do doc, gravados pelo app mobile). */
const CONFIG_KEYS: Record<keyof UpdateAcademiaConfigRequest, string> = {
  logoUrl: 'logoUrl',
  mensagemEvasao: 'mensagem_evasao',
  bloqueioCheckinAtivo: 'bloqueio_checkin_ativo',
  bloqueioCheckinCarenciaDias: 'bloqueio_checkin_carencia_dias',
  checkinManualAtivo: 'checkin_manual_ativo',
  checkinManualAntesMinutos: 'checkin_manual_antes_minutos',
  checkinManualDepoisMinutos: 'checkin_manual_depois_minutos',
  taxaAtrasoAtiva: 'taxa_atraso_ativa',
  taxaAtrasoTipo: 'taxa_atraso_tipo',
  taxaAtrasoValor: 'taxa_atraso_valor',
  cobrancaPorModalidadeAtiva: 'cobranca_por_modalidade_ativa',
  limiteDiasSemanaModo: 'limite_dias_semana_modo',
  faltaAutomaticaAtiva: 'falta_automatica_ativa',
  grausColoridosDisponivel: 'graus_coloridos_disponivel',
  notifEvasaoAtivo: 'notif_evasao_ativo',
  notifGraduacaoAtivo: 'notif_graduacao_ativo',
  notifGraduacaoPresencasMinimas: 'notif_graduacao_presencas_minimas',
  reconhecimentoFacialAtivo: 'reconhecimento_facial_ativo',
  onboardingBemVindoVisto: 'onboarding_bem_vindo_visto',
  onboardingConcluido: 'onboarding_concluido',
};

/**
 * Espelho do doc raiz `academias/{id}` em
 * `mobile/lib/screens/admin/configuracoes_screen.dart`. O doc mistura
 * snake_case (maioria dos campos) com um único camelCase (`logoUrl`,
 * que guarda a imagem em base64 inline, não uma URL de storage) —
 * mantido assim de propósito pra bater com o que o mobile já grava.
 * `update()`/`updateConfig()` sempre usam `updateDoc` (nunca `set`), pra só
 * tocar nos campos explicitamente passados e nunca sobrescrever o resto.
 */
@Injectable({ providedIn: 'root' })
export class AcademiaService {
  private readonly authService = inject(FirebaseAuthService);

  private get academiaId(): string {
    const id = this.authService.currentUser()?.academiaId;
    if (!id) throw new Error('Sem academia associada à sessão atual.');
    return id;
  }

  getCurrent(): Observable<BaseResponse<AcademiaDto>> {
    const academiaId = this.academiaId;
    return from(getDoc(doc(db, 'academias', academiaId))).pipe(
      map((snap) => {
        const a = snap.data() ?? {};
        return ok<AcademiaDto>({
          id: snap.id,
          nome: a['nome'] ?? '',
          subdominio: a['subdominio'] ?? '',
          logoUrl: a['logoUrl'] ?? undefined,
          email: a['email'] ?? '',
          telefone: a['telefone'] ?? undefined,
          cnpj: a['cnpj'] ?? undefined,
          ativo: a['ativo'] !== false,
          criadoEm: a['criado_em']?.toDate?.()?.toISOString?.() ?? '',
          mensagemEvasao: a['mensagem_evasao'] ?? undefined,
          bloqueioCheckinAtivo: a['bloqueio_checkin_ativo'] === true,
          bloqueioCheckinCarenciaDias: a['bloqueio_checkin_carencia_dias'] ?? 3,
          checkinManualAtivo: a['checkin_manual_ativo'] === true,
          checkinManualAntesMinutos: a['checkin_manual_antes_minutos'] ?? 60,
          checkinManualDepoisMinutos: a['checkin_manual_depois_minutos'] ?? 0,
          taxaAtrasoAtiva: a['taxa_atraso_ativa'] === true,
          taxaAtrasoTipo: a['taxa_atraso_tipo'] ?? 0,
          taxaAtrasoValor: a['taxa_atraso_valor'] ?? 0,
          cobrancaPorModalidadeAtiva: a['cobranca_por_modalidade_ativa'] === true,
          limiteDiasSemanaModo: a['limite_dias_semana_modo'] ?? 'off',
          faltaAutomaticaAtiva: a['falta_automatica_ativa'] !== false,
          grausColoridosDisponivel: a['graus_coloridos_disponivel'] === true,
          notifEvasaoAtivo: a['notif_evasao_ativo'] === true,
          notifGraduacaoAtivo: a['notif_graduacao_ativo'] === true,
          notifGraduacaoPresencasMinimas: a['notif_graduacao_presencas_minimas'] ?? 40,
          reconhecimentoFacialAtivo: a['reconhecimento_facial_ativo'] !== false,
          onboardingBemVindoVisto: a['onboarding_bem_vindo_visto'] === true,
          onboardingConcluido: a['onboarding_concluido'] === true,
        });
      }),
    );
  }

  update(data: UpdateAcademiaRequest): Observable<BaseResponse<AcademiaDto>> {
    const academiaId = this.academiaId;
    const payload = {
      nome: data.nome,
      email: data.email,
      telefone: data.telefone ?? null,
      cnpj: data.cnpj ?? null,
    };
    return from(updateDoc(doc(db, 'academias', academiaId), payload)).pipe(
      map(() =>
        ok<AcademiaDto>({
          id: academiaId,
          nome: data.nome,
          subdominio: '',
          email: data.email,
          telefone: data.telefone,
          cnpj: data.cnpj,
          ativo: true,
          criadoEm: '',
          bloqueioCheckinAtivo: false,
          bloqueioCheckinCarenciaDias: 3,
          checkinManualAtivo: false,
          checkinManualAntesMinutos: 60,
          checkinManualDepoisMinutos: 0,
          taxaAtrasoAtiva: false,
          taxaAtrasoTipo: 0,
          taxaAtrasoValor: 0,
          cobrancaPorModalidadeAtiva: false,
          limiteDiasSemanaModo: 'off',
          faltaAutomaticaAtiva: true,
          grausColoridosDisponivel: false,
          notifEvasaoAtivo: false,
          notifGraduacaoAtivo: false,
          notifGraduacaoPresencasMinimas: 40,
          reconhecimentoFacialAtivo: true,
          onboardingBemVindoVisto: false,
          onboardingConcluido: false,
        }),
      ),
    );
  }

  /** Grava só os campos avançados informados — ex.: `{ reconhecimentoFacialAtivo: true }`. */
  updateConfig(data: UpdateAcademiaConfigRequest): Observable<void> {
    const academiaId = this.academiaId;
    const payload: Record<string, any> = {};
    for (const [chave, valor] of Object.entries(data)) {
      payload[CONFIG_KEYS[chave as keyof UpdateAcademiaConfigRequest]] = valor;
    }
    return from(updateDoc(doc(db, 'academias', academiaId), payload));
  }

  /** Marca que o assistente de boas-vindas já foi aberto (fechado ou pulado) — não reabre sozinho depois disso. */
  marcarBemVindoVisto(): Observable<void> {
    return this.updateConfig({ onboardingBemVindoVisto: true });
  }

  /** Marca o assistente passo a passo como concluído de fato (último passo, não só fechado/pulado). */
  marcarOnboardingConcluido(): Observable<void> {
    return this.updateConfig({ onboardingBemVindoVisto: true, onboardingConcluido: true });
  }
}
