import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PASSWORD_REQUIREMENTS } from '../../password-policy';

/** Checklist em tempo real dos critérios de senha forte. */
@Component({
  selector: 'app-password-requirements',
  standalone: true,
  imports: [CommonModule],
  template: `
    <ul class="flex flex-wrap gap-x-4 gap-y-1 mt-1.5 list-none p-0 m-0">
      @for (req of requirements; track req.key) {
        <li
          class="flex items-center gap-1 text-xs"
          [class.text-green-600]="req.atende(senha)"
          [class.text-surface-400]="!req.atende(senha)"
        >
          <span>{{ req.atende(senha) ? '✓' : '○' }}</span>
          <span>{{ req.label }}</span>
        </li>
      }
    </ul>
  `,
})
export class PasswordRequirementsComponent {
  @Input() senha = '';
  readonly requirements = PASSWORD_REQUIREMENTS;
}
