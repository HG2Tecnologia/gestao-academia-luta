import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';

/**
 * Regra única de senha forte, usada em cadastro, redefinição e troca de
 * senha — espelho de `mobile/lib/core/password_policy.dart`. Mobile e web
 * precisam aplicar exatamente os mesmos critérios.
 */
export const PASSWORD_MIN_LENGTH = 8;

export interface PasswordRequirement {
  key: 'minLength' | 'uppercase' | 'lowercase' | 'number' | 'specialChar';
  label: string;
  atende: (senha: string) => boolean;
}

export const PASSWORD_REQUIREMENTS: PasswordRequirement[] = [
  {
    key: 'minLength',
    label: `Mínimo ${PASSWORD_MIN_LENGTH} caracteres`,
    atende: (senha) => senha.length >= PASSWORD_MIN_LENGTH,
  },
  {
    key: 'uppercase',
    label: 'Uma letra maiúscula',
    atende: (senha) => /[A-Z]/.test(senha),
  },
  {
    key: 'lowercase',
    label: 'Uma letra minúscula',
    atende: (senha) => /[a-z]/.test(senha),
  },
  {
    key: 'number',
    label: 'Um número',
    atende: (senha) => /[0-9]/.test(senha),
  },
  {
    key: 'specialChar',
    label: 'Um caractere especial (ex: !@#%)',
    atende: (senha) => /[^A-Za-z0-9]/.test(senha),
  },
];

export function avaliarSenha(senha: string): Record<string, boolean> {
  return Object.fromEntries(PASSWORD_REQUIREMENTS.map((r) => [r.key, r.atende(senha)]));
}

export function senhaForte(senha: string): boolean {
  return PASSWORD_REQUIREMENTS.every((r) => r.atende(senha));
}

/** Validator do Angular Forms — usar no lugar de `Validators.minLength`. */
export const senhaForteValidator: ValidatorFn = (
  control: AbstractControl,
): ValidationErrors | null => {
  const senha = control.value ?? '';
  if (!senha) return null; // combine com Validators.required separadamente
  const faltando = PASSWORD_REQUIREMENTS.filter((r) => !r.atende(senha)).map((r) => r.key);
  return faltando.length ? { senhaFraca: faltando } : null;
};
