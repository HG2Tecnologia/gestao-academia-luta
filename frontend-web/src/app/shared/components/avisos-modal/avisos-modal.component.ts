import { Component, inject } from '@angular/core';
import { AvisoBotao, AvisosService, tagInfo } from '../../../core/services/avisos.service';

@Component({
  selector: 'app-avisos-modal',
  standalone: true,
  templateUrl: './avisos-modal.component.html',
  styleUrls: ['./avisos-modal.component.css'],
})
export class AvisosModalComponent {
  readonly avisosService = inject(AvisosService);

  readonly tagInfo = tagInfo;

  responder(botao: AvisoBotao): void {
    this.avisosService.responder(botao);
  }
}
