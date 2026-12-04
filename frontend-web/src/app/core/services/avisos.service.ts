import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Timestamp, collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase/firebase';

/**
 * Espelho de `mobile/lib/core/avisos_service.dart` — mesma coleção `avisos`
 * no Firestore, mesmo modelo de dados. O "visto" fica só no `localStorage`
 * deste navegador (independente do `SharedPreferences` do app): um aviso
 * confirmado no web continua pendente no app até ser confirmado lá também,
 * e vice-versa — isso é intencional, não precisa de nenhum campo novo no
 * servidor pra funcionar.
 */

export interface AvisoBotao {
  label: string;
  url: string | null;
  rota: string | null;
}

export interface Aviso {
  id: string;
  publicadoEm: Date;
  audiencia: string; // 'todos' | 'aluno' | 'academia'
  icone: string;
  tag: string;
  titulo: string;
  texto: string;
  principal: AvisoBotao;
  secundario: AvisoBotao | null;
}

const TAG_INFO: Record<string, { cor: string; label: string }> = {
  versao: { cor: '#60a5fa', label: 'Versão' },
  novidade: { cor: '#4ade80', label: 'Novidade' },
  correcao: { cor: '#fbbf24', label: 'Correção' },
  informacao: { cor: '#D4AF37', label: 'Informação' },
};

export function tagInfo(tag: string): { cor: string; label: string } {
  return TAG_INFO[tag] ?? { cor: '#D4AF37', label: tag || 'Aviso' };
}

const ICONES: Record<string, string> = {
  versao: '✨',
  novidade: '🎉',
  correcao: '🛠️',
  informacao: 'ℹ️',
  whatsapp: '💬',
};

function resolverIcone(chave: string | undefined): string {
  return (chave && ICONES[chave]) || '📣';
}

function textoOuNull(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s : null;
}

function paraBotao(label: unknown, url: unknown, rota: unknown, labelPadrao = 'Entendi'): AvisoBotao {
  return {
    label: typeof label === 'string' && label ? label : labelPadrao,
    url: textoOuNull(url),
    rota: textoOuNull(rota),
  };
}

const STORAGE_KEY = 'avisos_vistos_v1';

function lerVistos(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function marcarVisto(aviso: Aviso): void {
  try {
    const vistos = lerVistos();
    vistos[aviso.id] = aviso.publicadoEm.toISOString();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(vistos));
  } catch {
    // Pior caso: o aviso aparece de novo na próxima vez — não é crítico.
  }
}

@Injectable({ providedIn: 'root' })
export class AvisosService {
  private readonly router = inject(Router);

  readonly pendentes = signal<Aviso[]>([]);
  readonly indice = signal(0);
  readonly avisoAtual = computed(() => this.pendentes()[this.indice()] ?? null);

  /** Chamado uma vez ao entrar no sistema (`ShellComponent`). Nunca bloqueia o uso em caso de falha. */
  async checkAndShow(): Promise<void> {
    try {
      const snap = await getDocs(query(collection(db, 'avisos'), where('ativo', '==', true)));
      const todos = snap.docs
        .map((doc) => this.fromDoc(doc.id, doc.data() as Record<string, any>))
        .filter((a): a is Aviso => a !== null)
        .sort((a, b) => a.publicadoEm.getTime() - b.publicadoEm.getTime());

      // Web é só perfil de equipe (sem Aluno) — mesmo critério de audiência do app para 'academia'.
      const visiveis = todos.filter((a) => a.audiencia === 'todos' || a.audiencia === 'academia');
      if (visiveis.length === 0) return;

      const vistos = lerVistos();
      const pendentes = visiveis.filter((a) => vistos[a.id] !== a.publicadoEm.toISOString());
      if (pendentes.length === 0) return;

      this.indice.set(0);
      this.pendentes.set(pendentes);
    } catch {
      // Widget de avisos é só um extra — nunca trava o sistema.
    }
  }

  async responder(botao: AvisoBotao): Promise<void> {
    const atual = this.avisoAtual();
    if (!atual) return;
    marcarVisto(atual);

    if (botao.rota) {
      this.fechar();
      this.router.navigateByUrl(botao.rota);
      return;
    }
    if (botao.url) {
      window.open(botao.url, '_blank', 'noopener');
    }
    if (this.indice() < this.pendentes().length - 1) {
      this.indice.update((i) => i + 1);
    } else {
      this.fechar();
    }
  }

  private fechar(): void {
    this.pendentes.set([]);
    this.indice.set(0);
  }

  private fromDoc(id: string, d: Record<string, any>): Aviso | null {
    const ts = d['publicado_em'];
    const publicadoEm = ts instanceof Timestamp ? ts.toDate() : null;
    if (!publicadoEm) return null;

    const temSecundario = typeof d['botao_secundario_label'] === 'string' && d['botao_secundario_label'];
    return {
      id,
      publicadoEm,
      audiencia: d['audiencia'] ?? 'todos',
      icone: resolverIcone(d['icone']),
      tag: d['tag'] ?? '',
      titulo: d['titulo'] ?? '',
      texto: d['texto'] ?? '',
      principal: paraBotao(d['botao_principal_label'], d['botao_principal_url'], d['botao_principal_rota']),
      secundario: temSecundario
        ? paraBotao(d['botao_secundario_label'], d['botao_secundario_url'], d['botao_secundario_rota'])
        : null,
    };
  }
}
