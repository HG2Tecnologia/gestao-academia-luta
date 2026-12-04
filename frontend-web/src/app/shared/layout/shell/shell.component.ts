import { Component, OnInit, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { SidebarComponent } from '../sidebar/sidebar.component';
import { TopbarComponent } from '../topbar/topbar.component';
import { LayoutService } from '../../../core/services/layout.service';
import { ToastComponent } from '../../components/toast/toast.component';
import { HelpWidgetComponent } from '../../components/help-widget/help-widget.component';
import { DialogComponent } from '../../components/dialog/dialog.component';
import { AvisosModalComponent } from '../../components/avisos-modal/avisos-modal.component';
import { AvisosService } from '../../../core/services/avisos.service';

@Component({
  selector: 'app-shell',
  standalone: true,
  imports: [
    RouterOutlet,
    SidebarComponent,
    TopbarComponent,
    ToastComponent,
    HelpWidgetComponent,
    DialogComponent,
    AvisosModalComponent,
  ],
  templateUrl: './shell.component.html',
  styleUrls: ['./shell.component.css'],
})
export class ShellComponent implements OnInit {
  readonly layoutService = inject(LayoutService);
  private readonly avisosService = inject(AvisosService);

  ngOnInit(): void {
    // Dispara uma vez por entrada no sistema — o próprio serviço decide se há algo pendente.
    this.avisosService.checkAndShow();
  }
}
