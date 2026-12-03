# Plano Black Belt: roteiro para retestar tudo

Última atualização: 26/11/2026

Documentos relacionados:
[plano e decisões](black-belt-plano-desenvolvimento.md) ·
[cadastro nas lojas](black-belt-cadastro-lojas.md)

## 1. O que foi feito

Branch: `ajuste-novas-assinaturas`. **Nada foi publicado em produção.**

| Fase | Entrega | Commit | Principais arquivos |
|---|---|---|---|
| 1 | Simulação nos emuladores | `7dc6ccb0` | `functions/scripts/`, `frontend-web/src/environments/` |
| 2 | Correções de segurança | `aa22873f` | `functions/iap-functions.js`, `functions/domain/subscription-access.js`, `firestore.rules` |
| 3 | Black Belt no servidor e teste sem limites nas regras | `30d242fe` | os mesmos da fase 2 |
| 3 | Suspensão no Google retira o acesso | `ec1aecd9` | `functions/iap-functions.js` |
| 4 | App: dois planos, troca e bloqueios | `2c6c2775` | `mobile/lib/core/plan_catalog.dart`, `iap_service.dart`, `plan_service.dart`, `paywall_modal.dart` |
| 5 | Aviso de suspensão visível no app | `35ac5882` | `configuracoes_screen.dart` |
| 5 | Web: acesso, tela de bloqueio e selo do plano | `886fbfd2` | `frontend-web/src/app/core/` (`acesso-web`), `features/assinatura/` |
| Antes de publicar | Textos do site e proteção das funções de teste | último commit da branch | `features/landing/`, `features/legal/`, `functions/index.js` |

A branch foi enviada ao GitHub em 26/11/2026. Para baixar:

```bash
git fetch origin
git checkout ajuste-novas-assinaturas
```

`git log` deve mostrar os commits acima. No mesmo dia a `main` recebeu o commit `4038fef6`
(versões do app, em `mobile/pubspec.yaml` e no projeto iOS), que ainda não está nesta
branch. A simulação de junção não apontou conflitos.

## 2. Preparação

| Item | Versão usada |
|---|---|
| Node | 22.12 |
| Java (emuladores) | 17. O Firebase CLI avisa que versões futuras vão exigir 21 |
| Flutter | 3.44.1 via FVM. **Não usar** outra versão: altera `pubspec.lock` e arquivos gerados |
| Navegador | Edge ou Chrome |
| Sistema | Windows 11 |

```bash
cd functions    && npm ci
cd frontend-web && npm ci
cd mobile       && fvm flutter pub get
```

Cuidados:

- Usar sempre os emuladores. `npm start` no web (sem `:emu`) aponta para a **produção**.
- No Windows, o emulador do Firestore (processo `java`) às vezes continua aberto depois de
  encerrado. Se a porta 8080 estiver ocupada, encerre esse processo:
  `Get-NetTCPConnection -LocalPort 8080 -State Listen` mostra o número dele.
- Para o reteste não é preciso estar logado no Firebase (`firebase login`).

## 3. Testes automáticos

### 3.1 Servidor (pasta `functions`)

Rodar um por vez, com os emuladores **fechados** (cada comando abre os seus).

| Comando | Cobre | Esperado | Resultado 03/12/2026 |
|---|---|---|---|
| `npm test` | Unitários, inclusive cenários e funções de teste fechadas | 71 de 71 | ✅ 71/71 |
| `npm run test:rules` | Regras do Firestore | 22 de 22 | ✅ 22/22 |
| `npm run test:iap` | Ativação, notificações, Black Belt, suspensão | 77 de 77 | ✅ 77/77 |
| `npm run test:iap-reconciliation` | Reconciliação diária | 5 de 5 | ✅ 5/5 |
| `npm run test:exclusao` | Exclusão de conta | 4 de 4 | ✅ 4/4 |
| `npm run test:identity` | Identidade | 1 de 1 | ✅ 1/1 |
| `npm run test:admin` | Administração | **16 de 17** (ver abaixo) | ✅ 16/17 (mesma falha conhecida) |
| `npm run test:aluno` | Aluno | 3 de 3 | ✅ 3/3 |
| `npm run test:turma` | Turma | 3 de 3 | ✅ 3/3 |
| `npm run test:finance` | Financeiro | 8 de 8 | ✅ 8/8 |
| `npm run test:graduacao` | Graduação | 4 de 4 | ✅ 4/4 |
| `npm run test:modalidades` | Modalidades | 11 de 11 | ✅ 11/11 |
| `npm run test:attribution` | Atribuição | 8 de 8 | ✅ 8/8 |
| `npm run test:analytics` | Analytics | 8 de 8 | ✅ 8/8 |

Falha conhecida em `test:admin`: *"telefone compartilhado por vários alunos vira UMA
notificação combinada"* (espera 1, recebe 3). O teste e a função são iguais aos da `main`.
Pela leitura do código, o teste conta notificações deixadas pelos testes anteriores do mesmo
arquivo. Não foi corrigido.

Como esses números foram obtidos: com os mesmos arquivos de teste, mas reaproveitando um
emulador que já estava aberto, em vez dos comandos `npm run` da tabela. Os comandos ainda
precisam ser confirmados no reteste.

### 3.2 Web (pasta `frontend-web`)

```bash
npm run test:acesso     # regra de acesso: esperado 22 de 22
npm run build:prod      # deve compilar (há um aviso antigo de tamanho no CSS da landing)
```

Telas em navegador real (esperado: **22 verificações, 0 falhas**):

```bash
# terminal 1, em functions
npm run emu
# terminal 2, em functions
npm run seed:emu
# terminal 3, em frontend-web
npm run start:emu
# terminal 4, em frontend-web
npm i --no-save playwright-core
npm run test:telas       # NAVEGADOR=chrome para usar o Chrome
```

O final da execução mostra a pasta com as capturas de tela.

### 3.3 App (pasta `mobile`)

```bash
fvm flutter test                       # 03/12/2026, pós-merge com a main: 215 de 215 (não 221 — a
                                        # main trouxe/removeu alguns testes no merge; 0 falhas)
fvm flutter analyze --no-pub lib test  # 03/12/2026: 0 erros, só avisos pré-existentes
fvm flutter build apk --debug          # deve gerar app-debug.apk
```

O build do Android exige `mobile/android/key.properties` (fica fora do Git). Sem o arquivo,
falha em `build.gradle.kts` com "null cannot be cast to non-null type kotlin.String".

## 4. Testes manuais nos emuladores

```bash
# functions, terminal 1
npm run emu
# functions, terminal 2
npm run seed:emu
npm run cenario                       # lista os cenários
npm run cenario -- black              # aplica um
npm run cenario -- bloqueio ligado    # trava do web (ou: desligado)
# frontend-web
npm run start:emu
# mobile (emulador Android ou simulador iOS)
fvm flutter run --dart-define=USE_FIREBASE_EMULATOR=true
```

**Dica (03/12/2026):** use um simulador/emulador "limpo", sem login salvo de uma sessão anterior
contra produção — senão o app reabre já logado numa conta antiga (não vinda do `seed:emu`) e
nenhum cenário bate.

| Login | Senha | Perfil |
|---|---|---|
| `admin.teste@academia.com` | `admin123` | Admin |
| `prof.teste@academia.com` | `prof123` | Professor |

Depois de trocar de cenário, **feche e reabra o app** e recarregue o web.

### 4.1 Cenários (com a trava do web **ligada**)

| Cenário | App deve mostrar | Web | Web [ok] | App [ok] |
|---|---|---|---|---|
| `teste` | Sem limites e sem anúncios | Entra, selo "Teste: 30 dias" | [x] | [ ] |
| `teste-acabando` | Aviso de 3 dias, sem limites | Entra, selo "Teste: 3 dias" | [x] | [ ] |
| `gratis` | Plano gratuito, limites 5 alunos, 1 turma, 1 funcionário | "Seu período de teste terminou" | [x] | [ ] |
| `pro` | "Sensei PRO · Mensal", "O sistema web faz parte do Sensei Black Belt" | "O sistema web faz parte do Black Belt" | [x] | [ ] |
| `black` | "Sensei Black Belt · Mensal", "Inclui o sistema web" | Entra, selo "Black Belt" | [x] | [ ] |
| `pro-cancelado` | Aviso de assinatura cancelada, acesso mantido | Bloqueado como `pro` | [x] | [ ] |
| `black-cancelado` | Aviso de cancelada, acesso mantido | Entra | [x] | [ ] |
| `pro-carencia` | Aviso de problema no pagamento, acesso mantido | Bloqueado como `pro` | [x] | [ ] |
| `black-carencia` | Aviso de problema no pagamento, acesso mantido | Entra | [x] | [ ] |
| `suspenso` | Plano gratuito; tocar no plano em Configurações abre "Meu plano" com o aviso "Assinatura suspensa" | "Assinatura suspensa" | [x] | [ ] |
| `expirado` | Plano gratuito | "Seu período de teste terminou" | [x] | [ ] |
| `reembolsado` | Plano gratuito | "Seu período de teste terminou" | [x] | [ ] |
| `cortesia-web` | Plano gratuito | Entra, selo "Acesso cortesia" | [x] | [ ] |
| `cortesia` | Sensei PRO | Bloqueado como `pro` | [x] | [ ] |

Confirmado via `npm run test:telas` (22/22, NAVEGADOR=chrome) em 03/12/2026 + conferência visual
das capturas (`black`, `pro`, `suspenso`, `cortesia-web`, `professor-bloqueado`): textos, botões
(App Store/Google Play/WhatsApp/"Já assinei, verificar novamente"/Sair) e selo do plano batem com
o esperado em todos os 14 cenários. Coluna App ainda pendente (ver mensagem pro Claude Desktop).

### 4.2 Outros pontos

| Verificação | Esperado | [ok] |
|---|---|---|
| Trava desligada com `gratis`, `pro` e `black` | Todos entram; o selo mostra o plano | [x] |
| Professor com `gratis` no web | "Peça a quem administra a academia" | [x] |
| Digitar `/app/alunos` com `pro` | Volta para a tela de bloqueio | [x] |
| "Já assinei, verificar novamente" após aplicar `black` | Entra no sistema | [x] |
| "Sair" na tela de bloqueio | Volta ao login | [x] |
| Link público de assinatura de contrato com `gratis` | Abre normalmente | [x] |
| Tela de planos do app (em depuração) | Seletor "PRO só app" e "Black Belt app + web", três períodos | [ ] |
| Preços de reserva do Black Belt | R$ 99,99 / 229,90 / 749,90 | [ ] |
| App com `pro` abrindo a tela de planos | Abre na aba Black Belt; no PRO, o Mensal aparece travado como plano atual | [ ] |
| Professor no app com `black`, depois de reabrir | Sem bloqueios de plano | [ ] |

Nos emuladores **não há compra**: o app mostra os preços de reserva.

### 4.3 Textos do site (`http://localhost:4200`)

| Verificação | Esperado | [ok] |
|---|---|---|
| Seção de preços | Três planos: Grátis, Sensei PRO e Black Belt | [x] |
| Mensal / trimestral / anual no PRO | R$ 69,99 / 149,90 / 499,90 | [x] |
| Mensal / trimestral / anual no Black Belt | R$ 99,99 / 229,90 / 749,90 | [x] |
| Preços do PRO nas lojas | Iguais aos do site | [ ] (não verificado — sem compra real) |
| Limites do grátis | 5 alunos, 1 turma, 1 funcionário | [x] |
| Lista do grátis confere com o app | Anotar o que o site promete e o app não entrega | [ ] |
| Perguntas frequentes | Teste de 30 dias com web; cancelamento pelas lojas | [ ] (não achei seção de FAQ na landing — confirmar se existe) |
| Termos e privacidade | Citam os dois planos; texto revisado | [ ] |
| Cadastro | "30 dias grátis" | [x] |
| Celular | Preços em uma coluna, sem rolagem lateral | [x] |

Confirmado em 03/12/2026 (Chrome, `localhost:4200`, emulador): os 6 preços (3 períodos × 2 planos)
batem exatamente com a tabela acima, inclusive os descontos (trimestral até -29%, anual até -40%).
Grátis mostra "Sistema web (Black Belt)" como recurso bloqueado (cadeado), confirmando a trava
cruzada documentada. Não achei uma seção dedicada de FAQ na landing atual — pode ter sido
removida/renomeada, ou nunca existiu; vale confirmar com quem mexeu no site antes de marcar como
pendência real.

## 5. Testes nas lojas (fase 8)

Só depois de publicar o servidor (fase 6) e cadastrar os produtos (fase 7). Usar **uma
academia de teste**: compra de teste libera o plano de verdade no banco (marcada como
`sandbox`). Os tempos de renovação acelerada estão na documentação da
[Apple](https://developer.apple.com/help/app-store-connect/test-in-app-purchases/manage-sandbox-apple-account-settings/)
e do [Google](https://developer.android.com/google/play/billing/test).

| Cenário | Esperado | Apple [ok] | Google [ok] |
|---|---|---|---|
| Compra de cada um dos seis produtos | Plano certo; web só no Black Belt | [ ] | [ ] |
| Upgrade PRO para Black Belt | Web na hora; **uma só assinatura na loja** | [ ] | [ ] |
| Downgrade Black Belt para PRO | Web até a renovação, depois sem web | [ ] | [ ] |
| Troca só de período | Vale na renovação, sem segunda cobrança | [ ] | [ ] |
| Cancelamento | Acesso até o fim do período | [ ] | [ ] |
| Falha de cobrança com carência | Acesso mantido, com aviso | [ ] | [ ] |
| Fim da carência / suspensão (Google) | Perde o acesso; volta ao pagar | [ ] | [ ] |
| Expiração | Volta ao grátis | [ ] | [ ] |
| Reembolso | Perde o acesso | [ ] | [ ] |
| "Restaurar compra" | Mantém o plano correto | [ ] | [ ] |
| Mesma compra em outra academia | Mensagem de assinatura em uso | [ ] | [ ] |
| Comprar com assinatura ativa na outra loja | Compra bloqueada, sem cobrança | [ ] | [ ] |
| Comprar com outra conta da loja | Compra bloqueada, sem cobrança | [ ] | [ ] |
| Cupom do PRO mensal (Android) | Continua aplicando o desconto | [ ] | [ ] |
| Assinante PRO antigo, após a publicação | Continua PRO, sem web | [ ] | [ ] |

## 6. Depois de publicar o servidor

| Verificação | Esperado | [ok] |
|---|---|---|
| Cadastro de academia nova no app (versão atual das lojas) e no web | Conclui sem erro | [ ] |
| URLs das três funções `testar*` sem autenticação | Recusadas (403) | [ ] |
| "Restaurar compra" em uma conta PRO existente | Continua PRO | [ ] |
| Academia no teste cadastrando o sexto aluno (app novo) | Permitido | [ ] |

## 7. O que não foi verificado e pontos de atenção

**Não verificado em 26/11/2026**

- Compilação para iOS, versão Android assinada para publicação e uso em aparelho. Só a
  compilação Android em depuração foi feita.
- Qualquer compra real ou de teste na Apple ou no Google: as respostas das lojas foram
  simuladas nos testes.
- No iPhone, a detecção de assinatura em outra conta da loja.
- O fluxo completo `npm run emu` + app.

**Decisão tomada no desenvolvimento, a confirmar pelos sócios**

- Quem compra o PRO durante o teste continua com o web até o teste acabar.

**Limitações conhecidas**

- A trava do web é de interface. App e web usam o mesmo login e o mesmo banco, e as regras
  não distinguem um do outro.
- Se a leitura do plano falhar no web (rede, por exemplo), o acesso é liberado.
- O web reavalia o plano a cada 60 segundos de navegação.
- A tela de planos do app está só em português.
- Apple em nova tentativa de cobrança sem carência mantém o acesso. A pesquisa indica que
  poderia ser retirado; aguarda decisão (ver o plano).
- No grátis, o atalho de presença por QR Code do painel do Admin abre a tela de planos.
- Os termos de uso foram reescritos nas cláusulas de plano e precisam de revisão.
- Os preços do site são fixos no código: mudou na loja, é preciso mudar no site.

## 8. Anotações do reteste

| Data | Quem | Seção | O que aconteceu |
|---|---|---|---|
| 03/12/2026 | Claude (sessão principal, macOS) | 1 | Atualizei a branch com a `main` (merge `be20f14b`): 9 conflitos resolvidos (principalmente `iap-functions.js` — mesclei a proteção "uma compra por academia" do HEAD com a classificação ativação/renovação/troca_plano + e-mail de aviso da `main`, mantendo as duas features). |
| 03/12/2026 | Claude (sessão principal, macOS) | 3.1 | Todas as 14 suítes de `functions` rodadas pós-merge (ver tabela acima) — todas no número esperado, incluindo a falha conhecida e documentada em `test:admin` (notificação combinada de telefone compartilhado). Nenhuma regressão da `main`. |
| 03/12/2026 | Claude (sessão principal, macOS) | 3.2 | `test:acesso` 22/22, `build:prod` compilou limpo, `test:telas` 22/22 (Chrome) — ver capturas em `/var/folders/.../sensei-capturas-web`. |
| 03/12/2026 | Claude (sessão principal, macOS) | 3.3 | `flutter test`: 215/215 (não 221 — ver nota na seção 3.3), `flutter analyze`: 0 erros. |
| 03/12/2026 | Claude (sessão principal, macOS) | 4.1, 4.2 | Coluna Web dos 14 cenários + itens de 4.2 confirmados via `test:telas` e conferência visual. Coluna App delegada à sessão "Sensei Manager - APP/TESTES" (Claude Desktop), em andamento. |
| 03/12/2026 | Claude Desktop (sessão "APP/TESTES", mesma máquina) | 3.3 / macOS | 1º build pro simulador iOS (QA iPhone 16 Pro, Flutter 3.44.1) falhou no Swift Package Manager (conflito `tocropviewcontroller` entre `image_cropper` e `dkimagepickercontroller`); rebuild com `FLUTTER_SWIFT_PACKAGE_MANAGER=false` corrigiu, a confirmar. Observado também: `fvm flutter pub get` no 3.44.1 mexe sozinho no `pubspec.lock` (characters, matcher, meta etc.) — não commitar essas mudanças de lockfile sem revisar. |
| 03/12/2026 | Claude (sessão principal, macOS) | 4.3 | Os 6 preços (3 períodos × PRO/Black Belt) batem exatamente com a tabela. Grátis mostra "Sistema web (Black Belt)" travado. Não achei seção de FAQ dedicada na landing atual (pendência a confirmar, não necessariamente um bug). Termos/privacidade ainda não revisados nesta rodada. |
