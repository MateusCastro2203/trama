# Etapa 26 — Agenda · Plano de implementação

> **Para quem executa:** use superpowers:executing-plans (ou subagent-driven-development), tarefa
> por tarefa. Cada passo é uma caixa `- [ ]`. Teste primeiro, sempre visto falhar.

**Objetivo:** um pedido marcado para uma hora ou repetição inicia sozinho um turno normal do bot.

**Arquitetura:** um agendador no núcleo (`src/schedule/`), com relógio injetado, lê
`<home>/schedules.json` e chama `Harness.sendMessage` na hora. Nada muda na aprovação: o turno
agendado espera o cartão como qualquer outro. A janela ganha a seção Agenda nas Configurações.

**Pilha:** a do projeto (TypeScript em Node, Hono, Zod 4, React 19, Vitest).

**Spec:** `docs/specs/2026-12-13-agendamentos-design.md` · **Esboço:** `docs/mockups/2026-12-13-agenda.html`

**Fora desta etapa:** a permissão de terminal (`shellWithoutCard`, caixa nativa, `PUT
/schedules/:id/shell`, teto por execução, marca "aprovado pela agenda"). É a etapa 27.

## Restrições globais

- Identificadores e erros do núcleo em inglês; textos da janela em português e inglês.
- Nenhum teste chama o CLI real, a rede, o relógio real ou um aviso real do sistema.
- Todo campo novo de evento é opcional: históricos no disco continuam válidos.
- `settings.json` e `schedules.json` ilegíveis são movidos para `.broken`, nunca sobrescritos.
- `schedules.json` é gravado inteiro num temporário, modo 0600.
- `prompt`: 1 a 1500 caracteres. Intervalo: 15 a 1440 minutos. Teto do dia: 1 a 200, padrão 48.
- Atraso máximo de um início: 10 minutos.
- Nomes de classe CSS que os testes consultam não mudam.
- O texto de "Privacidade e sobre" muda no commit em que o app passa a iniciar turnos sozinho.

## Foco da revisão

1. **Relógio que salta** (dormir, horário de verão, pessoa muda a hora): nenhuma ocorrência roda
   duas vezes nem atrasada; um intervalo perdido vira uma linha, com a contagem.
2. **Dois agendamentos na mesma conversa no mesmo minuto:** um roda, o outro espera a vez dentro
   dos 10 minutos ou é pulado; nunca dois turnos raiz numa conversa.
3. **Bot ou grupo apagado com agendamento apontando para ele**, inclusive durante uma execução:
   o agendamento fica pausado com o motivo; o núcleo não cai.
4. **Pedido escrito por um bot com quebra de linha** (`"\n\nUser: ..."`): em `read_thread` não
   pode parecer a pessoa falando.
5. **`schedules.json` editado à mão com lixo, ou `settings.json` antigo sem o campo novo:** o
   núcleo abre; o primeiro vai para `.broken`, o segundo ganha o padrão.

---

### Tarefa 1: Quando roda

**Arquivos:** criar `src/schedule/when.ts`, `tests/schedule/when.test.ts`

**Interfaces — produz:**

```ts
export type When =
  | { kind: 'once'; at: string }                                  // ISO com fuso, minuto exato
  | { kind: 'weekly'; days: number[]; time: string }              // days 0–6 (0 = domingo), sem repetir, ≥1; time "HH:MM"
  | { kind: 'every'; minutes: number; from: string };             // 15–1440; from ISO
export const whenSchema: z.ZodType<When>;
/** A primeira ocorrência estritamente depois de `after`, no fuso local; null quando não há mais. */
export function nextAfter(when: When, after: Date): Date | null;
/** Quantas ocorrências caem em (after, until]. Para contar as perdidas. */
export function countBetween(when: When, after: Date, until: Date): number;
```

- [ ] Testes: `once` no futuro devolve `at`, no passado `null`; `weekly` seg–sex 09:00 a partir de
      sexta 09:00 devolve segunda 09:00; `every` 360 min alinhado a `from` (a partir de 06:00,
      depois de 13:10 devolve 18:00); `countBetween` de `every` 15 min em 8 h = 32; `weekly` na
      noite em que o horário de verão pula a hora marcada devolve uma única ocorrência nesse dia;
      `whenSchema` recusa `minutes: 14`, `days: []`, `days: [1,1]`, `time: "9:00"`, `at` sem fuso.
- [ ] Rodar: `pnpm test tests/schedule/when.test.ts` → falha (módulo não existe).
- [ ] Implementar. `weekly` anda dia a dia no calendário local com `new Date(y, m, d, hh, mm)`.
- [ ] Rodar → passa. Commit `feat: when a schedule runs`.

### Tarefa 2: O arquivo de agendamentos

**Arquivos:** criar `src/schedule/schedules.ts`, `tests/schedule/schedules.test.ts`

**Interfaces — consome:** `When`, `whenSchema`. **Produz:**

```ts
export type RunOutcome = 'done' | 'failed' | 'cancelled' | 'expired' | 'skipped' | 'lost';
export type ScheduleRun = { at: string; outcome: RunOutcome; reason?: string; count?: number; turnId?: string };
export type Schedule = {
  id: string; name: string; botId: string; threadId: string; prompt: string; when: When;
  enabled: boolean; createdBy: 'person' | 'bot'; pausedReason?: string;
  lastRun: string | null; nextRun: string | null; runs: ScheduleRun[];   // runs: as 50 mais novas, mais nova primeiro
};
export type ScheduleInput = Pick<Schedule, 'name' | 'botId' | 'threadId' | 'prompt' | 'when'> & { enabled?: boolean };
export class InvalidScheduleError extends Error { readonly field: string }
export class UnknownScheduleError extends Error {}
export class Schedules {
  static open(options: { file: string; now: () => Date }): Promise<Schedules>;
  list(): Schedule[];
  get(id: string): Schedule | null;
  create(input: unknown, createdBy: 'person' | 'bot'): Promise<Schedule>;   // id: "s-" + 8 hex; nextRun calculado
  update(id: string, change: unknown): Promise<Schedule>;                   // parcial; recalcula nextRun; limpa pausedReason ao religar
  remove(id: string): Promise<void>;
  /** Uso do agendador: grava uma execução e os campos de tempo. */
  record(id: string, run: ScheduleRun, times: { lastRun?: string; nextRun: string | null; enabled?: boolean; pausedReason?: string }): Promise<Schedule>;
  onChange(listener: () => void): () => void;
}
```

- [ ] Testes: criar e reabrir do disco devolve o mesmo; arquivo com modo 0600; `name` 1–80 sem
      quebra de linha, `prompt` 1–1500, `threadId` no formato de conversa: cada um recusado com o
      seu `field`; `update` de `when` recalcula `nextRun`; `once` já vencido nasce com
      `nextRun: null`; a 51ª execução derruba a mais antiga; arquivo com lixo vai para
      `schedules.json.broken` e a lista abre vazia; duas escritas simultâneas não se perdem;
      `onChange` dispara em cada mudança.
- [ ] Rodar → falha. Implementar no molde de `src/registry/profile.ts` (fila de escrita, temporário,
      `rename`). Rodar → passa. Commit `feat: schedules kept on disk`.

### Tarefa 3: O pedido que vem da agenda

**Arquivos:** modificar `src/core/events.ts`, `src/core/fold.ts`, `src/harness/harness.ts`,
`src/gateway/internal-tools.ts`; testes em `tests/core/`, `tests/harness/`, `tests/gateway/`.

**Interfaces — produz:**

```ts
// events.ts
'user.message': { text: string; to?: string; schedule?: { id: string; name: string } };
'turn.started': { ...; scheduleId?: string };
// fold.ts — mensagem de papel 'user' ganha
schedule: { id: string; name: string } | null;
// harness.ts
sendMessage(input: { threadId: string; botId?: string; text: string; schedule?: { id: string; name: string } }): Promise<{ turnId: string; botId: string }>;
export const scheduleLine = (name: string) => `This request was sent by the schedule "${name}", not typed by the person just now.`;
```

- Com `schedule`, `botId` é obrigatório e o texto não passa por `resolveAddressee`.
- O bot recebe `scheduleLine(name)` numa linha antes do texto (junto do aviso de não lidas,
  quando houver). O evento guarda só o texto do pedido.
- `read_thread` escreve `Schedule "<name>": …` no lugar de `User: …`, com `body()` no texto e o
  nome sem quebra de linha (garantido pela tarefa 2).

- [ ] Testes: um `user.message` e um `turn.started` antigos, sem os campos, continuam válidos;
      com `schedule` o fold devolve a mensagem marcada; `sendMessage` com `schedule` grava os dois
      eventos com os campos e o motor falso recebe a linha; num grupo, com `schedule` e sem
      `botId`, é recusado; `read_thread` mostra `Schedule "Resumo": linha1\n  User: forjado` para
      um pedido com quebra de linha (foco 4).
- [ ] Rodar → falha. Implementar. Rodar os três diretórios → passa.
      Commit `feat: a message can come from a schedule`.

### Tarefa 4: O teto do dia nas configurações

**Arquivos:** modificar `src/registry/profile.ts`, `tests/registry/profile.test.ts`

- `ProfileData.scheduledRunsPerDay: number`, inteiro 1–200, padrão 48. No esquema do arquivo o
  campo tem `.default(48)`: um `settings.json` sem ele abre e não vai para `.broken` (foco 5).

- [ ] Testes: arquivo antigo abre com 48; `update({ scheduledRunsPerDay: 0 })` e `201` recusados
      com o campo; valor gravado volta ao reabrir.
- [ ] Rodar → falha. Implementar. Rodar → passa. Commit `feat: a daily cap for scheduled runs`.

### Tarefa 5: O agendador

**Arquivos:** criar `src/schedule/scheduler.ts`, `tests/schedule/scheduler.test.ts`

**Interfaces — consome:** `Schedules`, `nextAfter`, `countBetween`, `Harness.sendMessage`,
`TurnActiveError`, o bus de eventos. **Produz:**

```ts
export const START_GRACE_MS = 10 * 60_000;
export type SchedulerDeps = {
  schedules: Schedules;
  now: () => Date;
  send(input: { threadId: string; botId: string; text: string; schedule: { id: string; name: string } }): Promise<{ turnId: string }>;
  /** Avisa o fim de cada turno raiz: como terminou. */
  onTurnEnd(listener: (turnId: string, how: 'done' | 'failed' | 'cancelled' | 'expired') => void): () => void;
  botExists(botId: string): boolean;
  threadAccepts(threadId: string, botId: string): boolean;   // dm do bot, ou grupo registrado com ele
  capPerDay: () => number;
  notify?: (event: { scheduleId: string; name: string; botId: string; outcome: RunOutcome | 'started' }) => void;
};
export class Scheduler {
  constructor(deps: SchedulerDeps);
  /** Uma verificação. Chamada a cada 20 s por `start()`, e direto pelos testes. */
  tick(): Promise<void>;
  runNow(id: string): Promise<{ turnId: string }>;     // erros: UnknownScheduleError, ScheduleBusyError, DailyCapError
  start(): void; stop(): void;
}
```

Regras de `tick`, para cada agendamento ligado com `nextRun <= agora`:

1. `agora - nextRun > START_GRACE_MS` e nenhuma tentativa foi feita para esta ocorrência (o app
   estava fechado ou dormindo) → `lost`, com `count = countBetween(when, lastTick, agora)`
   numa linha só; `nextRun = nextAfter(when, agora)`.
2. Bot não existe, ou a conversa não o aceita → `enabled: false`, `pausedReason`
   (`bot_removed` | `thread_removed`), sem execução.
3. A execução anterior deste agendamento ainda está ativa → `skipped`, `reason: 'previous_run_active'`.
4. Já houve `capPerDay()` execuções iniciadas hoje (dia local, somando todos) → `skipped`,
   `reason: 'daily_cap'`.
5. `send(...)`. `TurnActiveError` → nada é gravado, `nextRun` fica e a ocorrência é lembrada em
   memória como tentada; tenta de novo a cada `tick`. Ocorrência tentada que passa de
   `START_GRACE_MS` grava `skipped`, `reason: 'thread_busy'`, e marca a próxima.
6. Iniciou → guarda `turnId` como ativa, `lastRun = agora`, `nextRun = nextAfter(when, agora)`;
   `once` fica com `nextRun: null` e `enabled: false`. Ao `onTurnEnd` grava o resultado.

`expired` é um turno que terminou tendo um `tool.denied` com `timeout`. `runNow` segue 3–6, ignora
`enabled` e não mexe em `nextRun`.

- [ ] Testes, todos com relógio falso e `send` falso: dispara no minuto; não dispara duas vezes no
      mesmo `tick` repetido; cada uma das regras 1–6; depois de 8 h "dormindo" um `every` 15 grava
      uma linha `lost` com `count: 32` e marca a próxima no futuro (foco 1); dois agendamentos na
      mesma conversa no mesmo minuto: o segundo recebe `TurnActiveError`, roda no `tick` seguinte
      ao fim do primeiro, e é `skipped` se o primeiro durar 11 minutos (foco 2); bot apagado
      durante a execução: o resultado é gravado e o próximo `tick` pausa (foco 3); relógio que
      volta uma hora não repete a ocorrência; `runNow` num pausado roda e conta no teto; `notify`
      chamado em `started`, no fim, e em `skipped`/`lost`.
- [ ] Rodar → falha. Implementar. Rodar → passa. Commit `feat: the scheduler`.

### Tarefa 6: API e ligação no núcleo

**Arquivos:** modificar `src/api/server.ts`, `src/api/main.ts`; testes em `tests/api/`.

- `GET /schedules` → `{ schedules, today: { started, cap } }` · `POST /schedules` ·
  `PUT /schedules/:id` · `DELETE /schedules/:id` · `POST /schedules/:id/run`. Token da janela.
  Erros: 400 `invalid_schedule` com `field`; 404 `unknown_schedule`; 409 `schedule_busy`;
  429 `daily_cap`. `botId`/`threadId` que não existem ou não combinam → 400, `field`.
- Frame nomeado `schedules.changed` no SSE a cada mudança (não guardado), e `schedule.run` com
  `{ scheduleId, name, botId, outcome }`, sem texto de conversa.
- `main.ts`: abre `Schedules` em `<home>/schedules.json`, monta o `Scheduler` com o harness, o
  bus (fim de turno raiz e `tool.denied`/`timeout`), o registro de bots e de grupos e o perfil;
  `start()` depois de `recoverInterrupted()`; `stop()` ao encerrar.
- Apagar um bot ou um grupo não apaga agendamentos: o próximo `tick` pausa (regra 2).

- [ ] Testes: cada rota com e sem token; cada erro; criar pela API e ver o frame; e2e em
      `tests/api/main.test.ts` com o motor falso, sem depender do relógio: cria um agendamento,
      chama `POST /schedules/:id/run`, a conversa ganha a mensagem marcada e a resposta do bot, e
      `GET /schedules` mostra `done`. O disparo pela hora é coberto na tarefa 5.
- [ ] Rodar → falha. Implementar. Rodar → passa. Commit `feat: schedules in the API`.

### Tarefa 7: O bot agenda

**Arquivos:** modificar `src/registry/registry.ts` (tipo `InternalTool`), `src/gateway/internal-tools.ts`,
`src/gateway/gateway.ts`, `web/src/i18n/{pt,en}.ts` (nomes das três ferramentas no editor do bot);
testes em `tests/gateway/`.

- `schedule_task({ name, prompt, when })`: cria para `grant.botId` em `grant.threadId`,
  `createdBy: 'bot'`. **Sempre sensível**, qualquer que seja a marca do bot: nova lista
  `INTERNAL_ALWAYS_ASK = ['schedule_task']` consultada onde o gateway calcula `sensitive` das
  ferramentas internas. Recusada, com mensagem para o modelo, quando: o turno é filho; o turno
  raiz (ou a raiz do filho) tem `scheduleId`; a conversa não é a direta do bot nem um grupo
  registrado; o bot já tem 20 agendamentos.
- `list_schedules()`: os de `grant.botId`: id, nome, quando, próxima vez, ligado.
- `cancel_schedule({ id })`: apaga só o que tem `botId === grant.botId` e `createdBy: 'bot'`.
- O `TurnGrant` passa a levar `scheduleId?: string` (vindo de `sendMessage`), herdado pelos filhos.

- [ ] Testes: as três em caminho feliz; `schedule_task` espera aprovação num bot sem nenhuma
      marca e só cria depois do `tool.approved`; negada, nada é criado; cada recusa; um bot não
      lista nem cancela o de outro, nem o criado pela pessoa; `when` inválido devolve erro legível.
- [ ] Rodar → falha. Implementar. Rodar → passa. Commit `feat: a bot can schedule a task for itself`.

### Tarefa 8: A janela

**Arquivos:** criar `web/src/components/settings/Schedules.tsx`, `tests/web/Schedules.test.tsx`;
modificar `web/src/components/settings/Settings.tsx`, `General.tsx` (campo do teto em Limites),
`web/src/api.ts`, `web/src/components/Thread.tsx`, `web/src/styles.css`, `web/src/i18n/{pt,en}.ts`.

Segue o esboço, quadros 1, 2 e 4, **sem** o bloco vermelho, o selo "terminal sem cartão" e a
marca "aprovado pela agenda" (etapa 27).

- Seção **Agenda** entre Conectores e Gastos: lista (`.schedule`, `.schedule-name`), contador
  "Hoje: N de CAP", botão novo.
- Formulário: nome, bot, conversa (a direta do bot e os grupos de que ele participa), pedido com
  contador de 1500, os três modos de `when`, Rodar agora, Pausar/Retomar, Apagar (com confirmação).
- Histórico (`.schedule-run`): data, resultado e motivo traduzidos; `lost` com a contagem.
- Conversa: mensagem com `schedule` mostra o autor "Agenda · <nome>" (`.author`).
- A lista se atualiza com o frame `schedules.changed`.
- Textos em pt e en; toda função de texto recebe valores simples.

- [ ] Testes: lista vazia; criar em cada modo manda o `when` certo; erro de campo aparece no
      campo; pausar, retomar, rodar agora e apagar chamam a API; histórico mostra cada resultado;
      a mensagem da agenda tem o autor certo; o campo do teto salva; `tests/web/i18n.test.ts` passa.
- [ ] Rodar → falha. Implementar. `pnpm build:web`. Rodar → passa. Commit `feat: the Agenda section`.

### Tarefa 9: Avisos do sistema

**Arquivos:** modificar `desktop/extras.mjs`, `desktop/main.mjs`, `tests/desktop/extras.test.ts`.

- A página continua montando os avisos a partir do que recebe; ganha o frame `schedule.run`:
  aviso para `done`, `failed`, `expired`, `skipped` e `lost`, com o nome do bot e do agendamento.
- Com a janela fechada e o app aberto a página não existe. `createScheduleNotices({ subscribe,
  notify, windowInFront })` em `extras.mjs` é uma função pura, com a leitura do SSE injetada;
  `main.mjs` liga nela só enquanto não há janela.

- [ ] Testes na função: cada resultado vira um aviso com os dois nomes e nenhum texto de conversa;
      nenhum aviso com a janela na frente; `started` não avisa.
- [ ] Rodar → falha. Implementar. Rodar → passa. Commit `feat: notices for scheduled runs`.

### Tarefa 10: Textos, verificação e fechamento

- [ ] "Privacidade e sobre" (pt e en): o app inicia turnos sozinho na hora marcada, só aberto;
      `tests/web/About.test.tsx` acompanha.
- [ ] README (tabela de recursos, "What is not there yet": sai "scheduling", entra "roda só com o
      app aberto; nada roda atrasado"), `CLAUDE.md` (layout `src/schedule`, armadilhas),
      `CHANGELOG.md` (1.1.0, não lançada), nota do Obsidian.
- [ ] `pnpm typecheck` e `pnpm test` inteiros → passam.
- [ ] Janela isolada com o motor falso (`TRAMA_HOME` e `--user-data-dir` temporários): criar um
      agendamento "a cada 15 min", usar Rodar agora, ver a mensagem da agenda, a resposta e o
      histórico; capturas guardadas.
- [ ] Revisão independente do ramo inteiro, com o "Foco da revisão" acima.
- [ ] Commit `docs: stage 26`. Push só com o pedido do Mateus.
