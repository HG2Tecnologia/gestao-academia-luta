import { Component, Input } from '@angular/core';

/**
 * Painel fotográfico com overlay escuro, compartilhado pelas 4 telas de
 * autenticação (kit `sensei-manager-auth-kit`). Cada tela projeta seu
 * próprio conteúdo (headline/benefícios) via `<ng-content>`; só a imagem de
 * fundo e a máscara escura são fixas aqui.
 */
@Component({
  selector: 'app-auth-brand-panel',
  standalone: true,
  template: `
    <div class="auth-photo-col" [class.auth-photo-col--right]="align === 'end'">
      <div class="auth-photo-bg" [style.background-image]="imageUrl"></div>
      <div class="auth-photo-overlay"></div>
      <div class="auth-photo-content">
        <ng-content></ng-content>
      </div>
    </div>
  `,
  styleUrls: ['./auth-brand-panel.component.css'],
})
export class AuthBrandPanelComponent {
  /** Imagem de fundo (desktop, >=1024px — abaixo disso o painel inteiro fica oculto). */
  @Input() image = 'images/auth-dojo.webp';
  /** 'start' empurra o conteúdo pro topo (padrão); 'end' pro rodapé, como no login. */
  @Input() align: 'start' | 'end' = 'start';

  get imageUrl(): string {
    return `url(${this.image})`;
  }
}
