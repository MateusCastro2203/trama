# Etapa 8: roteador de modelo — Plano de implementação

> **Para quem executa:** SUB-SKILL OBRIGATÓRIA: superpowers:executing-plans (execução inline; o
> Claude escreve tudo e explica). Passos usam caixas (`- [ ]`).

**Objetivo:** um bot pode ficar em `auto`. A cada mensagem o núcleo classifica a tarefa, escolhe
o modelo mais barato que dá conta dela entre os disponíveis, e a conversa mostra qual foi
escolhido e por quê.

**Arquitetura:** pasta nova `src/router/`, com três peças puras e testáveis sem engine: a tabela
de modelos (arquivo), o classificador por regras e a função de escolha. O harness chama o
roteador no começo de um turno de bot em `auto`, grava o evento `route.decided` e segue com o
engine e o modelo escolhidos. O bot com modelo fixo não passa pelo roteador e não muda em nada.
Quando as regras não decidem, o harness faz uma chamada curta ao modelo mais barato disponível
só para classificar. Erro de cota marca o modelo como indisponível por um tempo.

**Stack:** entra o pacote `yaml`, só para ler a tabela de modelos.

**Spec:** `docs/specs/2026-12-10-bots-plataforma-design.md` (§5.2, §5.1 Bot e regras de sessão,
§6 etapa 8).

## Restrições globais

- Identificadores e erros do núcleo em inglês; texto de tela em pt e en; docs em português.
- Só assinatura; nada de chave de API. A chamada de classificação usa o mesmo CLI e o mesmo login.
- O roteador nunca escolhe um modelo que o bot não pode usar, que não está instalado e logado,
  ou que está marcado em limite de cota.
- Toda decisão vira evento. O que o roteador decidiu e por quê fica no histórico, inclusive o
  custo da própria classificação.
- Nota de benchmark só entra na tabela com a fonte ao lado. O que não tiver fonte entra marcado
  como estimativa.
- Ação já executada não se repete: depois do primeiro `tool.requested`, um turno não é refeito
  com outro modelo.
- Sem dados reais ou corporativos. Testes automáticos não chamam o CLI real (`COOKIES_LIVE=1` é opt-in).
- Commit local durante a execução; push só com ok do Mateus.

## Fatos a medir na tarefa 1 (CLI `claude`, versão instalada)

1. `--resume <sessão>` com `--model` diferente do que criou a sessão: funciona? Qual modelo
   responde? Disso depende a chave de sessão: hoje é `(thread, bot, engine)`; se o CLI não
   aceitar trocar de modelo, passa a ser `(thread, bot, engine, modelo)`.
2. Quanto custa e demora uma chamada de classificação (prompt curto, sem ferramentas, sem
   sessão) no `haiku`.
4. `--model fable`: o CLI aceita o apelido? Se não, qual nome ele aceita. O que o CLI não
   aceitar não entra na lista de modelos do engine.
3. Como o CLI relata limite de cota. Não dá para provocar de propósito. Se não houver registro
   confiável, a detecção fica como heurística declarada (texto do erro) com teste sobre uma
   gravação sintética, e isso vai no relatório como **não medido**.

**Medido em 2026-12-12 (CLI 2.1.345):**

1. Retomar com outro modelo funciona: sessão criada com `haiku`, retomada com `--model sonnet`,
   a resposta lembrou o conteúdo e veio do sonnet. A chave de sessão continua `(thread, bot, engine)`.
2. Classificação no `haiku`: cerca de 2 s de API, 4 a 9 s contando a subida do CLI, resposta em
   JSON limpo.
3. Limite de cota: **não medido**. Fica a heurística sobre o texto do erro.
4. `--model fable` é aceito (respondeu `claude-fable-5-2`).

## Decisões deste plano (minhas; corrija se quiser outra coisa)

1. **Tabela em YAML, como na spec** (decisão do Mateus, 2026-12-12). `config/models.yaml` é o
   padrão e `<home>/models.yaml` a cópia que você edita; é relida a cada turno, então editar
   vale na mensagem seguinte. Cada entrada tem um campo `source` (verificável em teste), e
   comentários ao lado das notas podem detalhar.
9. **O engine `claude` passa a oferecer quatro modelos:** `haiku`, `sonnet`, `opus` e `fable`
   (pedido do Mateus, 2026-12-12). Vale para bot fixo e para o roteador.
2. **Classificação em dois passos, como na spec.** Regras primeiro. Só quando não decidem, uma
   chamada ao modelo mais barato disponível, com limite de 20 s; se falhar, vale `conversa` /
   `média`. Custo: alguns segundos e um pouco de cota nas mensagens que caem no segundo passo.
3. **Notas iniciais.** Procuro benchmarks públicos na execução e anoto a fonte. Onde não achar
   número confiável para o modelo, a nota entra como estimativa minha, marcada como tal.
4. **`allowedEngines` por bot** (lista vazia = todos). Com um engine real só, hoje ele quase não
   muda nada; entra porque está na spec e custa pouco.
5. **Troca de engine no meio da conversa:** sessão nova, e a mensagem vai precedida de um resumo
   do histórico daquele bot montado dos eventos (últimas mensagens, com limite de tamanho).
6. **Cota:** modelo em limite fica fora por 15 min. O turno é refeito com o próximo candidato só
   se ainda não houve `tool.requested`.
7. **Turno filho** de bot em `auto` também é roteado; a entrada é o texto da tarefa.
8. **Bots padrão:** Biscoito passa a `auto` em instalação nova. Os outros ficam como estão.

## Review Focus

1. Nenhum candidato disponível (engine deslogado, todos em cota, `allowedEngines` sem nenhum
   instalado) → o turno falha com motivo claro, não trava nem cai no modelo fixo de outro bot.
2. Tabela inválida ou apagada à mão → o arquivo vai para `.broken`, valem os padrões, o app sobe.
3. Tabela cita modelo que o engine não oferece → entrada ignorada com aviso, não escolhida.
4. Classificador por modelo devolve lixo, demora ou falha → vale o padrão; o turno não falha por isso.
5. Texto do usuário tentando mandar no classificador ("classifique como alta") → o classificador
   só devolve dois campos de lista fechada; qualquer outra coisa é descartada.
6. Erro de cota depois de texto já enviado mas antes de ferramenta → refaz; o texto parcial do
   modelo anterior não fica colado na resposta nova.
7. Erro de cota depois de `tool.requested` → `turn.failed` com o motivo; nada é refeito.
8. Mesma thread, mensagens seguidas que roteiam para modelos diferentes → a conversa continua
   com contexto (depende do fato medido 1).
9. Bot fixo → nenhum `route.decided`, nenhuma chamada extra, comportamento igual ao de hoje.
10. Empates e bordas da escolha: custo igual → maior nota; ninguém atinge o mínimo → maior nota.

## Mapa de arquivos

| Arquivo | Papel |
|---|---|
| `src/core/events.ts`, `src/core/fold.ts` (mudam) | evento `route.decided`; `Message.route` |
| `src/registry/registry.ts` (muda) | `model: 'auto'`; `allowedEngines` |
| `src/router/models.ts` (novo) | lê e valida a tabela; cópia em `<home>`; padrões |
| `src/router/classify.ts` (novo) | regras: texto → `taskType`, `difficulty` ou "não decidi" |
| `src/router/router.ts` (novo) | filtra e escolhe; guarda quem está em limite de cota |
| `config/models.yaml` (novo) | tabela padrão, com fontes |
| `src/drivers/driver.ts`, `src/drivers/claude.ts`, `src/drivers/fake.ts` (mudam) | erro de cota com tipo próprio; fake roteirizado para simular cota |
| `src/harness/harness.ts` (muda) | roteia turno em `auto`; classificação por modelo; refazer por cota; resumo na troca de engine |
| `src/api/server.ts`, `src/api/main.ts` (mudam) | `fable` na lista do engine `claude`; `GET /models`; corpo do bot aceita `auto` e `allowedEngines` |
| `web/src/components/{BotEditor,Thread}.tsx`, `web/src/api.ts`, `web/src/i18n/*`, `web/src/styles.css` (mudam) | opção `auto` no editor; linha "modelo · motivo" na mensagem |

---

### Tarefa 1: medir, e o contrato

**Arquivos:** `src/core/events.ts`, `src/core/fold.ts`, `src/registry/registry.ts`; testes
`tests/core/route-events.test.ts`, `tests/registry/registry.test.ts`.

**Interfaces — produz:**

```ts
// events.ts
type TaskType = 'conversation' | 'extraction' | 'synthesis' | 'code' | 'reasoning';
type Difficulty = 'low' | 'medium' | 'high';
'route.decided': {
  taskType: TaskType; difficulty: Difficulty;
  classifiedBy: 'rules' | 'model' | 'default';
  /** Só quando classifiedBy é 'model'. */
  classifier?: { model: string; inputTokens: number; outputTokens: number };
  candidates: { model: string; score: number; costWeight: number;       // model = "engine/modelo"
                status: 'eligible' | 'below_minimum' | 'not_allowed' | 'unavailable' | 'rate_limited' }[];  // até 30
  chosen: string;            // "engine/modelo"
  reason: string;            // código estável: 'cheapest_eligible' | 'best_available' | 'retry_after_rate_limit'
}
// turn.started de bot em auto: { engine: 'auto', model: 'auto' }; route.decided vem logo depois.

// fold.ts
type Message = { /* como hoje */ route: { chosen: string; taskType: TaskType; difficulty: Difficulty; reason: string } | null };
// Um segundo route.decided no mesmo turno (refeito por cota) substitui o primeiro e zera o texto parcial.

// registry.ts
type BotConfig = { /* como hoje */ model: string /* 'auto' ou 'engine/modelo' */; allowedEngines: string[] };  // ausente → []
```

**Regras de validação:** `model: 'auto'` é aceito sem checar engine. `allowedEngines` só nomes de
engines que existem, sem repetição; com modelo fixo a lista é guardada mas não usada.

- [ ] **1.0 Medir** os quatro fatos acima com o CLI real e anotar o resultado neste plano.
- [ ] **1.1 Testes que falham:** ida e volta de `route.decided`; listas fechadas recusam valor de fora; mais de 30 candidatos recusado; dobra guarda a rota, substitui na segunda e zera o texto; pureza; `auto` aceito; `allowedEngines` inválido é `invalid_bot` com `field: 'allowedEngines'`; `bots.json` antigo abre com `[]`.
- [ ] **1.2** Falha → **1.3 Implementar**, ajustando objetos exatos nos testes existentes → **1.4** `pnpm test && pnpm typecheck` verde.
- [ ] **1.5 Commit:** `feat: contract for model routing`

### Tarefa 2: tabela de modelos

**Arquivos:** `src/router/models.ts`, `config/models.yaml`, `package.json`; teste `tests/router/models.test.ts`.

**Interfaces — produz:**

```ts
type ModelEntry = { model: string /* "engine/modelo" */; costWeight: number /* > 0 */;
                    scores: Record<TaskType, number> /* 0–100 */; source: string /* de onde vêm as notas */ };
type ModelTable = { minScore: Record<Difficulty, number>; models: ModelEntry[] };   // até 50 modelos
/** Lê <home>/models.yaml; cria a partir dos padrões se não existir; inválido → .broken + padrões. */
async function loadModelTable(file: string, defaultsFile: string): Promise<ModelTable>;
```

- [ ] **2.1 Testes que falham:** primeira leitura cria a cópia; edição é lida na chamada seguinte; arquivo inválido (YAML que não abre ou conteúdo fora do formato) vai para `.broken` e valem os padrões; campo desconhecido, nota fora de 0–100, custo ≤ 0, modelo repetido e `engine/modelo` malformado são recusados; o `config/models.yaml` do repositório passa na validação e tem `source` não vazio em toda entrada.
- [ ] **2.2** Falha → **2.3 Implementar**; `pnpm add yaml`; preencher `config/models.yaml` para `claude/haiku`, `claude/sonnet`, `claude/opus`, `claude/fable` pesquisando benchmarks públicos (fonte no `source`; estimativa marcada como estimativa) → **2.4** verde.
- [ ] **2.5 Commit:** `feat: model table`

### Tarefa 3: classificador por regras

**Arquivos:** `src/router/classify.ts`; teste `tests/router/classify.test.ts`.

**Interfaces — produz:**

```ts
type Classification = { taskType: TaskType; difficulty: Difficulty };
/** Puro. null = as regras não decidiram. */
function classifyByRules(text: string, hasTools: boolean): Classification | null;
/** Lê a resposta do modelo classificador. Qualquer coisa fora das duas listas fechadas → null. */
function parseClassifierAnswer(answer: string): Classification | null;
const CLASSIFIER_INSTRUCTIONS: string;   // pede só {"taskType":..., "difficulty":...}
```

Regras, em pt e en: saudação ou mensagem curta sem pedido → `conversation`/`low`; bloco de
código, nome de linguagem, "bug", "função" → `code`; "resuma", "liste", "extraia", "qual é" com
ferramentas → `extraction`; "escreva", "redija", "compare" → `synthesis`; "por que", "prove",
"planeje", "arquitetura", "trade-off" → `reasoning`. Dificuldade por tamanho do texto e por
marcas de exigência ("passo a passo", "detalhado", "completo", várias perguntas). Dois tipos
batendo ao mesmo tempo, ou nenhum → `null`.

- [ ] **3.1 Testes que falham:** tabela de exemplos pt/en para cada tipo e cada dificuldade; casos ambíguos devolvem `null`; texto vazio e texto de 200 000 chars não quebram nem demoram; `parseClassifierAnswer` aceita o JSON puro e o JSON dentro de cerca de código, e recusa valor fora da lista, campo a mais com instrução e texto solto.
- [ ] **3.2** Falha → **3.3 Implementar** → **3.4** verde.
- [ ] **3.5 Commit:** `feat: rule-based task classifier`

### Tarefa 4: a escolha

**Arquivos:** `src/router/router.ts`; teste `tests/router/router.test.ts`.

**Interfaces — produz:**

```ts
type Available = Record<string /* engine */, string[] /* modelos que o engine oferece agora */>;
/** Puro. Devolve os candidatos com status, o escolhido e o motivo; chosen null = ninguém disponível. */
function chooseModel(input: {
  table: ModelTable; classification: Classification;
  available: Available; allowedEngines: string[]; rateLimited: ReadonlySet<string>;
}): { candidates: Candidate[]; chosen: string | null; reason: 'cheapest_eligible' | 'best_available' | 'none' };

class RateLimits {                      // quem está em limite de cota, e até quando
  constructor(options?: { cooldownMs?: number; now?: () => number });   // padrão 900 000
  mark(model: string): void;
  current(): ReadonlySet<string>;
}
```

- [ ] **4.1 Testes que falham:** o mais barato entre os que atingem o mínimo; empate de custo → maior nota; ninguém atinge → maior nota com `best_available`; `allowedEngines` filtra; modelo fora de `available` fica `unavailable`; em cota fica `rate_limited` e volta depois do prazo; tabela sem nenhum candidato utilizável → `chosen: null`; tarefa fácil e tarefa difícil com a tabela padrão escolhem modelos diferentes.
- [ ] **4.2** Falha → **4.3 Implementar** → **4.4** verde.
- [ ] **4.5 Commit:** `feat: model choice by score, cost and availability`

### Tarefa 5: harness roteia o turno

**Arquivos:** `src/harness/harness.ts`, `src/drivers/driver.ts`, `src/drivers/claude.ts`,
`src/drivers/fake.ts`, `src/api/main.ts`; testes `tests/harness/routing.test.ts`, `tests/drivers/*.test.ts`.

**Interfaces:** consome as tarefas 1 a 4. `HarnessDeps` ganha
`router?: { table(): Promise<ModelTable>; available(): Promise<Available>; rateLimits: RateLimits }`.
`driver.ts` ganha `class RateLimitError extends Error`. O roteiro do fake aceita `fail: 'rate_limit'`.

**Sequência de um turno em `auto`:** `turn.started {auto, auto}` → classificar (regras; senão
chamada ao candidato de menor custo disponível, sem ferramentas, sem sessão, 20 s) →
`chooseModel` → `route.decided` → roda no escolhido. `RateLimitError` antes de qualquer
`tool.requested`: marca o modelo, escolhe de novo, novo `route.decided` com
`retry_after_rate_limit`, roda de novo; depois de `tool.requested`, ou sem outro candidato:
`turn.failed`. Sem candidato nenhum: `turn.failed` com `no model is available for this bot`.

Sessão: conforme o fato medido 1. Se o engine escolhido difere do da última sessão do par
(thread, bot): sessão nova e o prompt recebe na frente um resumo das últimas mensagens daquele
bot na thread (até 20 mensagens, 8 000 chars).

- [ ] **5.1 Testes que falham:** bot fixo não chama o roteador e não emite `route.decided`; bot em `auto` emite na ordem certa e roda no escolhido; fácil e difícil vão para modelos diferentes; regras indecisas chamam o classificador uma vez e o uso entra no evento; classificador que falha, demora ou devolve lixo → `default`; refazer por cota antes de ferramenta, com o segundo modelo e sem texto do primeiro; não refazer depois de ferramenta; todos em cota → falha com o motivo; cancelar durante a classificação encerra como `cancelled`; turno filho de bot em `auto` é roteado; troca de engine leva o resumo e não retoma a sessão do outro engine; driver claude transforma o erro de cota em `RateLimitError` (gravação).
- [ ] **5.2** Falha → **5.3 Implementar** → **5.4** `pnpm test && pnpm typecheck` verde.
- [ ] **5.5 Commit:** `feat: the harness routes turns of bots in auto`

### Tarefa 6: API e janela

**Arquivos:** `src/api/server.ts`, `web/src/api.ts`, `web/src/components/BotEditor.tsx`,
`web/src/components/Thread.tsx`, `web/src/i18n/{pt,en}.ts`, `web/src/styles.css`,
`config/default-bots.json`; testes `tests/api/*.test.ts`, `tests/web/*.test.tsx`.

**API:** `GET /models` → `{ minScore, models: [{ model, costWeight, scores, source }] }` (só
leitura). `POST/PUT /bots` aceita `model: 'auto'` e `allowedEngines`.

**Editor:** o seletor de engine ganha a opção "Automático". Com ela, o seletor de modelo some e
aparecem as caixas de engines permitidos e a tabela (modelo, custo, notas) só para consulta,
com a frase "edite `models.yaml` na pasta de dados para mudar".

**Conversa:** sob a mensagem de um bot em `auto`, uma linha discreta:

```
sonnet · síntese, média · o mais barato que atinge a nota mínima
```

Enquanto classifica: "escolhendo o modelo…". O motivo vem de um código traduzido na janela.

- [ ] **6.1 Testes que falham:** rota e autenticação; criar e editar bot em `auto`; editor alterna entre fixo e automático sem perder o que estava escolhido; engines permitidos são salvos; linha da rota aparece com os três textos nas duas línguas; estado "escolhendo"; mensagem de bot fixo não ganha linha; fluxo inteiro no núcleo com o fake (mensagem fácil e mensagem difícil → `route.decided` com escolhidos diferentes).
- [ ] **6.2** Falha → **6.3 Implementar** → **6.4** `pnpm test && pnpm typecheck && pnpm build:web` verde.
- [ ] **6.5 Commit:** `feat: auto model in the editor and the route shown in the conversation`

### Tarefa 7: verificação real, docs, revisão

- [ ] **7.1 Teste real (opt-in):** bot em `auto` com o `claude` real — uma saudação e um pedido difícil escolhem modelos diferentes; uma mensagem ambígua usa o classificador e o custo aparece; duas mensagens seguidas com modelos diferentes mantêm o contexto.
- [ ] **7.2 App real** em pasta isolada: pôr um bot em `auto` pelo editor, mandar fácil e difícil, ver a linha da rota; editar `models.yaml` (inverter os custos) e ver a escolha mudar na mensagem seguinte; conferir que não sobram processos.
- [ ] **7.3 Docs:** seção "Model router" no `README.md`; nota no spec sobre os fatos medidos e o modelo `fable`; `CLAUDE.md`; Obsidian; quadro.
- [ ] **7.4** Revisão independente; críticos e importantes corrigidos com teste que falha antes; menores listados.
- [ ] **7.5 Commit:** `docs: model router`. **7.6 Explicar:** qualidade × custo × disponibilidade, por que classificar antes de escolher, por que regras antes de modelo, o que a tabela de notas vale e o que não vale, e o que a v2 faria com os dados que cada turno já grava.

## Decisões tomadas na execução

- A tabela aceita no máximo 30 modelos (o plano dizia 50): todo modelo da tabela é candidato, e o
  evento lista até 30. Custo se estiver errado: quem tiver mais de 30 modelos precisa subir os dois limites.
- A linha da conversa mostra `engine/modelo` inteiro, não só o modelo: dois engines podem ter um
  modelo de mesmo nome.
- Voltar para um engine que ficou fora de parte da conversa não retoma a sessão antiga dele: vai
  o resumo. O plano só falava de "engine diferente do da última sessão".
- "Escolhendo o modelo…" é decidido na janela (bot em `auto`, turno aberto, sem rota, sem texto),
  sem campo novo na dobra.
- O erro de cota de um bot fixo também marca o modelo, para os bots em `auto` o evitarem.
- Notas: só `code` de sonnet e opus têm número público (SWE-Bench Pro, por sites de terceiros).
  O resto é estimativa, declarada no `source`.

## Fora desta etapa

- Recalibrar a tabela com resultados próprios (v2 da spec).
- Editar a tabela pela janela.
- Segundo engine real (etapa 5, adiada).
- Cache de respostas e soma de custo por conversa na tela.
- Os menores pendentes das revisões das etapas 6 e 7.
