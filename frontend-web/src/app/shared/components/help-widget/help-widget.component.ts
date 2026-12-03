import { Component, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../../../core/firebase/firebase';

/** Mesmo formato de `faq_itens` usado pelo app mobile (`mobile/lib/screens/admin/faq_screen.dart`) — editar lá atualiza aqui também. */
interface FaqBotao {
  label: string;
  url: string;
}

interface FaqItem {
  id: string;
  pergunta: string;
  texto: string;
  videoUrl: string | null;
  botoes: FaqBotao[];
  ordem: number;
}

interface FaqCategoria {
  titulo: string;
  ordem: number;
  itens: FaqItem[];
}

/** Mesma extração usada no app — monta a thumbnail sem precisar de API. */
function youtubeId(url: string): string | null {
  const padroes = [
    /youtu\.be\/([A-Za-z0-9_-]{6,})/,
    /[?&]v=([A-Za-z0-9_-]{6,})/,
    /youtube\.com\/embed\/([A-Za-z0-9_-]{6,})/,
  ];
  for (const p of padroes) {
    const m = url.match(p);
    if (m) return m[1];
  }
  return null;
}

@Component({
  selector: 'app-help-widget',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './help-widget.component.html',
  styleUrls: ['./help-widget.component.css'],
})
export class HelpWidgetComponent implements OnInit {
  readonly open = signal(false);
  readonly faqAberto = signal<string | null>(null);
  readonly carregando = signal(true);
  readonly busca = signal('');
  readonly categorias = signal<FaqCategoria[]>([]);

  toggle(): void { this.open.update((v) => !v); }
  toggleFaq(id: string): void { this.faqAberto.update((v) => (v === id ? null : id)); }

  youtubeThumb(url: string): string | null {
    const id = youtubeId(url);
    return id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : null;
  }

  get categoriasFiltradas(): FaqCategoria[] {
    const q = this.busca().trim().toLowerCase();
    if (!q) return this.categorias();
    return this.categorias()
      .map((c) => ({
        ...c,
        itens: c.itens.filter(
          (i) => i.pergunta.toLowerCase().includes(q) || i.texto.toLowerCase().includes(q),
        ),
      }))
      .filter((c) => c.itens.length > 0);
  }

  ngOnInit(): void {
    this.carregar();
  }

  private async carregar(): Promise<void> {
    try {
      const snap = await getDocs(collection(db, 'faq_itens'));
      const porCategoria = new Map<string, { ordem: number; itens: FaqItem[] }>();

      snap.docs.forEach((docSnap, i) => {
        const d = docSnap.data() as Record<string, any>;
        if (d['ativo'] === false) return;
        const categoria = (d['categoria'] as string | undefined)?.trim();
        if (!categoria) return;

        const botoes: FaqBotao[] = Array.isArray(d['botoes'])
          ? d['botoes']
              .map((b: any) => ({ label: (b?.label ?? '').trim(), url: (b?.url ?? '').trim() }))
              .filter((b: FaqBotao) => b.label && b.url)
          : [];
        const videoUrl = (d['video_url'] as string | undefined)?.trim();

        const item: FaqItem = {
          id: docSnap.id,
          pergunta: d['pergunta'] ?? '',
          texto: d['texto'] ?? '',
          videoUrl: videoUrl ? videoUrl : null,
          botoes,
          ordem: typeof d['ordem'] === 'number' ? d['ordem'] : i,
        };

        if (!porCategoria.has(categoria)) {
          const categoriaOrdem = typeof d['categoria_ordem'] === 'number' ? d['categoria_ordem'] : i;
          porCategoria.set(categoria, { ordem: categoriaOrdem, itens: [] });
        }
        porCategoria.get(categoria)!.itens.push(item);
      });

      const categorias: FaqCategoria[] = Array.from(porCategoria.entries())
        .map(([titulo, { ordem, itens }]) => ({
          titulo,
          ordem,
          itens: itens.sort((a, b) => a.ordem - b.ordem),
        }))
        .sort((a, b) => a.ordem - b.ordem);

      this.categorias.set(categorias);
    } catch {
      // Widget de ajuda é só um extra — nunca trava a tela por trás dele.
      this.categorias.set([]);
    } finally {
      this.carregando.set(false);
    }
  }
}
