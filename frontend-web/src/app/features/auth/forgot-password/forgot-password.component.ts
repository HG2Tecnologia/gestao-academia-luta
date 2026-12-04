import { Component, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormControl, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { FirebaseAuthService } from '../../../core/services/firebase-auth.service';
import { AuthBrandPanelComponent } from '../auth-brand-panel/auth-brand-panel.component';

@Component({
  selector: 'app-forgot-password',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, RouterLink, AuthBrandPanelComponent],
  templateUrl: './forgot-password.component.html',
  styleUrls: ['./forgot-password.component.css'],
})
export class ForgotPasswordComponent {
  private readonly authService = inject(FirebaseAuthService);

  readonly emailCtrl = new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.email] });
  readonly enviado = signal(false);
  readonly enviando = signal(false);
  readonly erro = signal('');
  readonly year = new Date().getFullYear();

  get emailInvalido(): boolean {
    return this.emailCtrl.invalid && this.emailCtrl.touched;
  }

  /**
   * Espelho de `esqueci_senha_screen.dart::_enviarLinkEmail` (fluxo de
   * academia/funcionário) — link de redefinição do próprio Firebase Auth.
   * Igual lá, "usuário não encontrado" não é revelado por segurança: sempre
   * mostra sucesso, erro só aparece pra e-mail malformado/rate-limit.
   */
  async enviar(): Promise<void> {
    this.emailCtrl.markAsTouched();
    if (this.emailCtrl.invalid || this.enviando()) return;
    this.enviando.set(true);
    this.erro.set('');

    try {
      await this.authService.enviarLinkRedefinicaoSenha(this.emailCtrl.value!);
      this.enviado.set(true);
    } catch (erro: any) {
      if (erro?.code === 'auth/user-not-found') {
        this.enviado.set(true);
      } else if (erro?.code === 'auth/too-many-requests') {
        this.erro.set('Muitas tentativas. Tente novamente mais tarde.');
      } else if (erro?.code === 'auth/invalid-email') {
        this.erro.set('E-mail inválido.');
      } else {
        this.erro.set('Ocorreu um erro. Tente novamente.');
      }
    } finally {
      this.enviando.set(false);
    }
  }
}
