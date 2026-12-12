# Etapa 9: time de exemplo — Plano de implementação

> **Para quem executa:** SUB-SKILL OBRIGATÓRIA: superpowers:executing-plans (execução inline; o
> Claude escreve tudo e explica). Passos usam caixas (`- [ ]`).

**Objetivo:** um time de três bots (um que coordena, um que coleta, um que escreve) gera um
diário da semana a partir de uma pasta de notas sintéticas. A mesma entrada roda duas vezes, com
o time em `auto` e com o time fixo no maior modelo, e um relatório compara custo e qualidade.

**Arquitetura:** o time é só configuração: três bots com instruções e ferramentas, usando o
`delegate` que já existe. O que entra de código é o que falta para *medir*: a conversa passa a
guardar o modelo de cada turno e mostra o custo de um pedido inteiro (turno raiz mais filhos); um
módulo puro soma custo e aplica a rubrica sobre os eventos; um script roda as duas variantes pela
API HTTP, como qualquer cliente, e grava o relatório.

**Stack:** nada novo.

**Spec:** `docs/specs/2026-12-10-bots-plataforma-design.md` (§6 etapa 9, §5.1 Time, §5.2 última
linha: o que cada turno já grava).

## Restrições globais

- Identificadores e erros do núcleo em inglês; texto de tela em pt e en; docs em português.
- Só assinatura; nada de chave de API.
- Notas sintéticas, sem dado real ou corporativo. Nomes de pessoas nas notas são inventados.
- O time não ganha caminho próprio no núcleo: usa `delegate`, o gateway e o roteador como
  qualquer bot. Se o time precisar de algo que um bot comum não tem, isso é um achado, não um atalho.
- Número no relatório só se foi medido nesta execução. Rubrica automática mede cobertura de
  fatos, não "qualidade" em geral, e o relatório diz isso.
- Testes automáticos não chamam o CLI real. A comparação real é opt-in e gasta cota (a variante
  fixa roda cerca de 7 turnos no maior modelo).
- Commit local durante a execução; push só com ok do Mateus.

## Fatos a medir na tarefa 1 (CLI `claude`, versão instalada)

1. O modelo chama `delegate` várias vezes **em paralelo** numa mesma resposta? Se sim: o
   núcleo aguenta filhos simultâneos do mesmo bot (cinco turnos do coletor ao mesmo tempo)?
   Se não aguentar, é correção desta etapa.
2. Quanto demora o pedido inteiro com o time em `haiku` (5 coletas + 1 redação). O limite de
   10 min por turno filho e de 8 filhos por pedido basta?
3. O coordenador em `haiku` segue o roteiro (listar, delegar uma nota por vez, mandar tudo ao
   redator) sem pular notas? Se não seguir, as instruções mudam antes de qualquer código.

**Medido em 2026-12-12 (CLI 2.1.345, time inteiro em `claude/haiku`):**

1. As delegações saíram **uma depois da outra**, não em paralelo: cada coleta começou quando a
   anterior terminou. Filhos simultâneos do mesmo bot ficam cobertos por teste automático, não
   por medida real.
2. O pedido inteiro levou 27 s (1 listagem, 5 coletas de cerca de 3 s, 1 redação de 3,5 s). Os
   limites atuais sobram.
3. O coordenador em `haiku` seguiu o roteiro na primeira tentativa: listou, delegou as cinco
   notas na ordem, mandou tudo ao redator e devolveu o diário. Uma rodada só.

## Decisões tomadas na execução

- O id de um bot nasce do nome, no registry. Por isso o time é instalado na ordem de dependência
  e o coordenador recebe os ids que os outros realmente ganharam; um bot é reconhecido pelo nome.
- A resposta da instalação separa `existing` (nome já em uso) de `notCreated` (limite de bots),
  em vez de um `skipped` só.
- `requestCost` recebe registros de turno (`turnRecords(events)`), não eventos: a janela só tem
  as mensagens dobradas e usa a mesma função.
- As funções da comparação ficam em `src/team/compare.ts`; `scripts/compare-team.ts` só as chama.
- A tabela de modelos é pedida uma vez pela janela, não uma vez por conversa.
- O teste "fluxo inteiro com o fake" ficou em `tests/team/compare.test.ts` (núcleo real, driver
  fake com roteiro que delega), não em `tests/api`.
- Depois da revisão: a nota da rubrica é só a cobertura de fatos. Nome desconhecido não desconta
  mais; vira uma lista "a conferir", porque o detector acusava títulos e deixava passar pessoas
  inventadas no começo de frase.
- A instalação devolve também `stale`: bot do time que já existia e não cita o id atual de um colega.
- Um fato da rubrica é uma lista de grupos: todo grupo precisa casar, e cada grupo aceita
  variações. `anyOf` sozinho não distinguia "Marina" de "Marina cuida dos convidados".

## Decisões deste plano (minhas; corrija se quiser outra coisa)

1. **`post_to_thread` e endereçar com `@bot` ficam fora.** A spec empurrou os dois para cá, mas
   o "pronto quando" da etapa não precisa deles: `delegate` já devolve o resultado ao
   coordenador e os turnos filhos já aparecem na conversa. Se você quiser threads com vários
   bots de verdade (escrever `@redator` na conversa do coordenador), vira uma etapa própria.
2. **O time:** `Pauteiro` (coordena; `delegate` + conector `notes` para listar), `Coletor`
   (conector `notes`; lê **uma** nota e devolve os fatos em lista), `Redator` (sem ferramentas;
   escreve o diário só com os fatos recebidos). O Pauteiro delega uma coleta por nota e depois
   uma redação.
3. **Notas:** a pasta de exemplo ganha quinta e sexta (hoje tem segunda a quarta), para o diário
   ter uma semana. O conector continua o mesmo `notes`.
4. **Como o time chega a uma instalação que já existe:** botão "Adicionar time de exemplo" na
   lista de bots, que cria os três a partir de `config/example-team.json` (pula os que já existem).
   Instalação nova não ganha o time sozinha.
5. **"Maior modelo" = `claude/fable`.** A variante fixa são cópias dos três bots
   (`pauteiro-fixo`, …) com esse modelo.
6. **Custo, duas medidas:** (a) soma do peso de custo por turno, como a spec pede; (b) peso ×
   tokens de entrada e saída, incluindo as chamadas de classificação. A (b) é a que diz algo
   sobre gasto; a (a) fica porque é a da spec.
7. **Rubrica:** lista fechada de fatos que estão nas notas (dia do piloto, quem cuida dos
   convidados, a consulta lenta, a migração concluída, a sala e a hora…) mais duas checagens de
   forma (cobre os cinco dias; não cita nome de pessoa que não está nas notas). Conferida por
   código, sem modelo julgando. Mede cobertura e invenção, não estilo.
8. **A comparação é um script** (`pnpm compare-team`), não uma tela: sobe um núcleo em pasta
   isolada, cria as duas variantes, manda o mesmo pedido às duas e grava
   `docs/reports/<data>-time-auto-vs-fixo.md`. Uma rodada por variante: é uma amostra, não
   estatística, e o relatório diz isso.
9. **Na janela:** sob a resposta do bot que recebeu o pedido, uma linha com o total do pedido:
   `6 turnos · custo 9 · haiku ×5, sonnet ×1`.

## Review Focus

1. Coordenador delega duas vezes a mesma nota, ou pula uma → a rubrica acusa a falta; o custo
   conta os turnos repetidos. Nada trava.
2. Um coletor falha (nota não existe, conector fora) → o coordenador recebe o erro como texto e o
   pedido termina; o total na janela conta o turno que falhou.
3. Filhos em paralelo do mesmo bot → eventos de cada um ficam no turno certo; nenhum some.
4. Custo de turno sem `turn.usage` (falhou, foi cancelado) ou de modelo que não está na tabela →
   a medida (a) conta o turno; a (b) soma zero para ele e o relatório marca "sem uso registrado".
5. Turno refeito por limite de cota (dois `route.decided`) → conta o modelo que respondeu.
6. Botão do time com bots já existentes (nome ou id em uso), ou com o limite de 50 bots → cria
   os que cabem, diz quais pulou, não deixa meio time sem aviso.
7. Conversa antiga, gravada antes desta etapa → o total aparece só quando dá para calcular; a
   dobra não quebra com eventos sem os campos novos.
8. Rubrica: fato escrito de outro jeito ("dia vinte", "20/"), maiúsculas, acentos → as variações
   previstas contam; o relatório lista o trecho que casou, para conferência humana.
9. Script interrompido no meio → não deixa núcleo nem CLI rodando.

## Mapa de arquivos

| Arquivo | Papel |
|---|---|
| `config/example-team.json` (novo) | os três bots do time, com marcadores `{coletor}` e `{redator}` nas instruções |
| `config/example-team-rubric.json` (novo) | pedido padrão, fatos esperados (com variações), nomes permitidos |
| `config/notes-sample/quinta.md`, `sexta.md` (novos) | completam a semana |
| `src/core/fold.ts` (muda) | `Message.model`: `engine/modelo` do turno (fixo ou escolhido) |
| `src/team/example-team.ts` (novo) | lê e valida o arquivo do time; monta os bots de uma variante |
| `src/team/measure.ts` (novo) | puro: eventos + tabela → custo por pedido; texto + rubrica → nota |
| `src/api/server.ts`, `src/api/main.ts` (mudam) | `POST /example-team` |
| `scripts/compare-team.ts` (novo), `package.json` | roda as duas variantes e grava o relatório |
| `web/src/components/{BotList,Thread}.tsx`, `web/src/api.ts`, `web/src/i18n/*` (mudam) | botão do time; linha de total do pedido |

---

### Tarefa 1: medir, notas e o time no papel

**Arquivos:** `config/notes-sample/*`, `config/example-team.json`,
`config/example-team-rubric.json`, `src/team/example-team.ts`; teste `tests/team/example-team.test.ts`
(e os testes que contam três notas).

**Interfaces — produz:**

```ts
type TeamFile = { bots: { id: string; name: string; instructions: string; model: string;
                          mcpServers: string[]; internalTools: InternalTool[] }[] };   // 3 bots
type Variant = { suffix: string /* '' ou '-fixo' */; model: string | null /* null = o do arquivo */ };
function loadExampleTeam(file: string): Promise<TeamFile>;
/** Troca {coletor} e {redator} pelos ids da variante e aplica o modelo. */
function teamBots(team: TeamFile, variant: Variant): BotInput & { id: string }[];
type Rubric = { request: string; facts: { id: string; anyOf: string[] }[]; days: string[]; allowedNames: string[] };
```

- [ ] **1.0 Medir** os três fatos com o CLI real, criando o time à mão pela API num núcleo isolado. Anotar aqui. Ajustar as instruções até o roteiro ser seguido.
- [ ] **1.1 Testes que falham:** o arquivo do time passa na validação do registry (cada bot é um `BotInput` válido); as instruções do coordenador citam os ids da variante e nenhum marcador sobra; variante `-fixo` troca modelo e ids e nada mais; a rubrica só cita fatos que estão literalmente nas notas (teste lê as notas); o conector lista cinco notas.
- [ ] **1.2** Falha → **1.3 Implementar** e escrever notas, time e rubrica → **1.4** `pnpm test && pnpm typecheck` verde.
- [ ] **1.5 Commit:** `feat: example team and a week of sample notes`

### Tarefa 2: medir um pedido

**Arquivos:** `src/core/fold.ts`, `src/team/measure.ts`; testes `tests/core/fold.test.ts`,
`tests/team/measure.test.ts`.

**Interfaces — produz:**

```ts
// fold.ts
type Message = { /* como hoje */ model: string | null };   // 'claude/haiku'; null em mensagem do usuário, turno em auto sem rota, ou evento antigo sem engine
// turn.started fixo → engine/modelo; route.decided → chosen (a segunda substitui).

// measure.ts — puro
type RequestCost = {
  turns: number;
  weightSum: number;                       // medida (a)
  weightedTokens: number;                  // medida (b), em peso × mil tokens
  byModel: { model: string; turns: number }[];
  unmeasured: number;                      // turnos sem uso registrado ou com modelo fora da tabela
};
/** O turno raiz `rootTurnId` e todos os que descendem dele. */
function requestCost(events: CanonicalEvent[], rootTurnId: string, table: ModelTable): RequestCost;
type RubricResult = { covered: { id: string; matched: string }[]; missing: string[];
                      daysCovered: string[]; unknownNames: string[]; score: number /* 0–100 */ };
function applyRubric(text: string, rubric: Rubric): RubricResult;
```

`score` = fatos cobertos ÷ fatos, em porcentagem, menos 10 por nome desconhecido, mínimo 0.

- [ ] **2.1 Testes que falham:** dobra guarda o modelo (fixo, roteado, refeito, evento antigo); custo de pedido com filhos e netos; turno que falhou sem uso; modelo fora da tabela; classificação entra na (b) e não na (a); pedido de outra raiz na mesma thread fica de fora; rubrica com variações, acentos e caixa; nome desconhecido desconta; texto vazio dá zero.
- [ ] **2.2** Falha → **2.3 Implementar**, ajustando objetos exatos nos testes existentes → **2.4** verde.
- [ ] **2.5 Commit:** `feat: cost of a whole request and a fact rubric`

### Tarefa 3: o time na API e na janela

**Arquivos:** `src/api/server.ts`, `src/api/main.ts`, `web/src/api.ts`,
`web/src/components/BotList.tsx` (ou onde está "Novo bot"), `web/src/components/Thread.tsx`,
`web/src/i18n/{pt,en}.ts`, `web/src/styles.css`; testes `tests/api/server.test.ts`, `tests/web/*.test.tsx`.

**API:** `POST /example-team` → `201 { created: BotConfig[], skipped: string[] }`. Cria, na ordem
do arquivo, os bots cujo id e nome estão livres. Sem nada para criar: `200` com `created: []`.
Limite de bots atingido no meio: para, devolve o que criou e `skipped` com o resto.

**Janela:** botão "Adicionar time de exemplo" ao lado de "Novo bot"; depois do clique a lista
recarrega e uma linha diz o que foi criado e o que já existia. Na conversa, sob a mensagem de um
turno raiz terminado que teve filhos:

```
6 turnos · custo 9 · claude/haiku ×5, claude/sonnet ×1
```

A tabela vem de `GET /models`, pedida uma vez por conversa aberta; sem tabela, a linha mostra só
turnos e modelos.

- [ ] **3.1 Testes que falham:** rota e autenticação; criar do zero; criar com um já existente; limite de bots; botão chama, recarrega e mostra o resultado; erro do botão aparece traduzido; linha de total com e sem tabela; turno raiz sem filhos não ganha linha; pedido ainda rodando não ganha linha; fluxo inteiro no núcleo com o fake (time criado pela rota, pedido roteirizado, três níveis de mensagens na conversa).
- [ ] **3.2** Falha → **3.3 Implementar** → **3.4** `pnpm test && pnpm typecheck && pnpm build:web` verde.
- [ ] **3.5 Commit:** `feat: example team button and the cost of a request in the conversation`

### Tarefa 4: o script de comparação

**Arquivos:** `scripts/compare-team.ts`, `package.json` (`"compare-team": "node scripts/compare-team.ts"`);
teste `tests/team/compare.test.ts`.

**Interfaces:** consome as tarefas 1 e 2 e a API HTTP. O miolo é uma função testável:

```ts
/** Roda o pedido numa variante contra um núcleo já no ar e devolve o que mediu. */
async function runVariant(api: { base: string; token: string }, variant: Variant, team: TeamFile,
                          rubric: Rubric, table: ModelTable): Promise<{ text: string; cost: RequestCost;
                          rubric: RubricResult; seconds: number; failed: string | null }>;
function renderReport(input: { date: string; cliVersion: string; results: Record<'auto' | 'fixed', VariantResult> }): string;
```

O script: sobe `src/api/main.ts` em pasta temporária, espera `COOKIES_LISTENING`, roda `auto` e
depois `fixed`, grava o relatório, encerra o núcleo com SIGTERM e apaga a pasta. `--keep` mantém
a pasta para olhar as conversas.

- [ ] **4.1 Testes que falham:** `runVariant` contra o núcleo real com o driver fake e roteiro (cria os bots da variante, manda o pedido, espera o fim, mede); variante que falha devolve `failed` e não lança; `renderReport` com as duas colunas, a ressalva de amostra única e os trechos que casaram; núcleo encerrado mesmo quando `runVariant` lança.
- [ ] **4.2** Falha → **4.3 Implementar** → **4.4** verde.
- [ ] **4.5 Commit:** `feat: script that compares the team in auto and fixed on the largest model`

### Tarefa 5: rodada real, docs, revisão

- [ ] **5.1 Comparação real:** `pnpm compare-team` com o `claude` real (gasta cota; a variante fixa roda no `fable`). Relatório salvo em `docs/reports/`. Se uma variante falhar, o relatório registra a falha em vez de ser refeito até dar certo.
- [ ] **5.2 App real** em pasta isolada: clicar no botão do time, pedir o diário ao Pauteiro, ver coletas e redação aninhadas e a linha de total; conferir que não sobram processos.
- [ ] **5.3 Docs:** seção "Example team" no `README.md` (o time, como rodar a comparação, como ler o relatório e o que ele não prova); nota no spec sobre `post_to_thread` e `@bot`; `CLAUDE.md`; Obsidian; quadro.
- [ ] **5.4** Revisão independente; críticos e importantes corrigidos com teste que falha antes; menores listados.
- [ ] **5.5 Commit:** `docs: example team and the first comparison`. **5.6 Explicar:** o que é orquestração, por que o coordenador não lê as notas ele mesmo, o que o `auto` economizou e o que custou nesta amostra, e por que uma rodada não prova nada sobre qualidade.

## Fora desta etapa

- `post_to_thread`, `@bot` e threads com vários bots endereçáveis (ver decisão 1).
- Modelo julgando a qualidade do texto; várias rodadas por variante.
- Recalibrar a tabela com os resultados (v2 da spec).
- Os menores pendentes das revisões das etapas 6 a 8.
- Segundo engine real (etapa 5, adiada).
