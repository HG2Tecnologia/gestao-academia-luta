# Bloqueio de acesso sem assinatura

Branch: `bloqueio-sem-assinatura` (a partir da `main`). O Black Belt fica fora: vai demorar.

## Decisão (04/12/2026)

- A academia tem 30 dias de teste. Depois, ou assina ou fica sem acesso. Acaba o plano gratuito.
- O bloqueio vale para a academia inteira, inclusive os alunos.
- Não há prazo extra além dos 30 dias.

## Quem tem acesso

| Situação | Acesso |
|---|---|
| Menos de 30 dias desde `criado_em` (ou `config/geral.trial_dias`) | liberado |
| `plano_tipo >= 1` sem expiração, com expiração futura ou em `periodo_carencia` | liberado |
| Sem `criado_em` | liberado, marcado `sem_data_de_cadastro` para corrigir |
| Demais casos | bloqueado |

Cortesia, parceria e liberação manual valem enquanto o plano estiver marcado e dentro da validade.

## O que cada um vê quando bloqueado

- **Dono e equipe:** planos, Restaurar compras, trocar de academia, suporte, Sair e excluir conta.
- **Aluno:** aviso de acesso suspenso, Sair e excluir conta, sem oferta de compra.
- **Web:** tela de bloqueio orientando a assinar pelo app.

## Como o servidor decide

- `functions/domain/acesso-academia.js`: a regra.
- `functions/acesso-functions.js`: grava `acesso_liberado` e `acesso_motivo` em cada academia, ao
  mudar o documento e de hora em hora.
- Chave `config/geral.bloqueio_ativo` (booleano). **Bloqueia apenas** quando ela é `true` e a academia
  tem `acesso_liberado == false`. Ausente significa desligado.
- Regras do Firestore: o cliente não altera `acesso_liberado`, `acesso_motivo` nem `criado_em`.

## Fases

- [ ] **1. Corrigir dados:** Dojô Coelho (paga no Android e está como manual até 17/12) e Equipe
  Karate PROMOVIDA (sem ID de transação).
- [x] **2. Servidor:** regra, funções, proteção dos campos e lista de quem seria bloqueado
  (`functions/scripts/listar-bloqueados.js`). Não publicado.
- [x] **3. App:** tela de bloqueio no login, na abertura e ao voltar para o app. A trava fica no
  roteador (`mobile/lib/core/acesso_service.dart`); a tela é
  `mobile/lib/screens/acesso_bloqueado_screen.dart`. Se a leitura falhar, não bloqueia quem estava
  dentro. Testado em emulador Android; falta aparelho real (compra e Restaurar compras) e iOS.
- [ ] **4. Web:** a mesma trava. Fica fora desta branch: o sócio está trabalhando na web.
  Para ela: bloquear só quando `config/geral.bloqueio_ativo == true`, a academia tiver
  `acesso_liberado == false` e não houver plano pago ativo (mesma regra de
  `mobile/lib/core/acesso_service.dart`).
- [ ] **5. Regras do Firestore:** recusar acesso aos dados de academia bloqueada.
- [ ] **6. Textos:** tirar o plano gratuito do site, do app e das lojas.
- [ ] **7. Testes e publicação:** emuladores e aparelhos, lojas e, depois da aprovação, ligar a chave.

## Como testar no simulador do iOS (sem tocar na produção)

1. Na raiz do repositório, com as dependências de `functions/` instaladas:
   `./functions/node_modules/.bin/firebase emulators:start --project sensei-manager-d64c0 --only firestore,auth`
2. Em outro terminal, em `functions/`: `node scripts/testar-bloqueio.js semear`
3. Em `mobile/`, com o Flutter do FVM: `fvm flutter run --dart-define=USE_FIREBASE_EMULATOR=true`
4. Entrar com `dono@teste.com` (Sou uma Academia) ou `aluno@teste.com` (Sou Aluno). Senha: `teste123`.

| Cenário | Como | Esperado |
|---|---|---|
| Dono com teste vencido | entrar como dono | tela "Assine para continuar" |
| Planos | "Ver planos" e fechar | abre os planos; fechar não libera |
| Assinou | `node scripts/testar-bloqueio.js assinou`, "Verificar novamente" | entra no painel |
| Perdeu o plano | `... perdeu`, sair do app e voltar | bloqueia |
| Aluno | sair e entrar como aluno | "Acesso suspenso", sem oferta de compra |
| Chave desligada | `... desligar`, "Verificar novamente" | entra |

Também testar no iOS: compra com conta sandbox, "Restaurar compras" e exclusão de conta pela tela
de bloqueio. A compra sandbox depende das funções publicadas ou do emulador de funções com os
segredos; não publicar nada só para o teste.

## Riscos

- Versões antigas do app não têm a tela de bloqueio: com a fase 5 ligada, verão erros.
- A Apple pode questionar um app que bloqueia tudo, mesmo com Restaurar compras e excluir conta.
- No cadastro, o cliente ainda escolhe o valor de `criado_em`. Fechar na fase 5.
- Fase 5 precisa manter liberados, mesmo bloqueado, a leitura do documento da academia e o que a
  assinatura e a exclusão de conta usam.
- Avisar antes quem ainda usa e vai ser bloqueado.

## Registro

| Data | O que foi feito |
|---|---|
| 04/12/2026 | Fase 2. Testes: 66 unitários, 1 de integração da função e 15 das regras no emulador. Sem commit e sem deploy |
| 04/12/2026 | Fase 3: tela de bloqueio e trava no roteador do app. 191 testes do app passando. Não testado em aparelho. Sem commit |
| 04/12/2026 | Fase 3 testada em emulador Android com Firestore e Auth locais: dono bloqueado, lista de planos, botão voltar não escapa, assinatura simulada libera, perda da assinatura bloqueia ao voltar ao app, aluno bloqueado sem oferta de compra, chave desligada libera. Falta compra real e Restaurar compras em aparelho com conta de teste da loja, e iOS. Depois do teste, o título da tela do dono virou "Assine para continuar" (191 testes do app passando) |
