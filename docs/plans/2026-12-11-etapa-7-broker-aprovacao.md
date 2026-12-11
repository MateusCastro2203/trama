# Etapa 7: broker de aprovação — Plano de implementação

> **Para quem executa:** SUB-SKILL OBRIGATÓRIA: superpowers:executing-plans (execução inline; o
> Claude escreve tudo e explica). Passos usam caixas (`- [ ]`).

**Objetivo:** uma ferramenta marcada como sensível para um bot não roda sozinha. O gateway segura
a chamada, a conversa mostra um cartão com o que o bot quer fazer, e só a decisão de uma pessoa
na janela (aprovar ou negar) solta a chamada.

**Arquitetura:** o broker vive dentro do `callTool` do gateway, entre `tool.requested` e a
execução. Para uma ferramenta sensível ele emite `tool.approval_needed` e espera uma promessa
guardada em memória (`Approvals`). A API da janela ganha uma rota que resolve essa promessa. A
decisão vira evento (`tool.approved` ou `tool.denied`) antes de qualquer efeito. Negada, vencida
ou cancelada, a chamada **não** chega ao conector: o modelo recebe um erro em texto e segue o
turno. Como a espera fica no gateway, vale igual para qualquer engine e para turnos filhos.

**Stack:** nada novo.

**Spec:** `docs/specs/2026-12-10-bots-plataforma-design.md` (G7, §5.1 Broker, §6 etapa 7).

## Restrições globais

- Identificadores e erros do núcleo em inglês; texto de tela em pt e en; docs em português.
- **Quem aprova é sempre uma pessoa na janela.** A rota de decisão exige o token da janela. O
  token de turno não abre a API, então um engine nunca aprova a própria chamada.
- **Na dúvida, não roda.** Sem decisão registrada em disco, a ferramenta não executa: falha ao
  gravar `tool.approved`, tempo esgotado, turno cancelado e núcleo reiniciado contam como negado.
- A pessoa aprova o que vê. Se a entrada foi cortada para caber no evento, o cartão diz isso.
- Sensível é por bot: a mesma ferramenta pode ser livre em um bot e pedir aprovação em outro.
- Sem dados reais ou corporativos. Só assinatura; nada de chave de API.
- Testes automáticos não chamam o CLI real (teste real é opt-in, `COOKIES_LIVE=1`).
- Commit local durante a execução; push só com ok do Mateus.

## Fatos medidos e o que falta medir

- Medido na etapa 6: `tools/call` respondida em stream com keep-alive a cada 15 s chega inteira
  depois de 150 s. O CLI corta a resposta JSON simples aos 60 s; o stream, não.
- Medido: matar o CLI fecha o socket em cerca de 3 s e o gateway aborta a chamada.
- **A medir na tarefa 6:** uma chamada segurada por 6 min ainda é entregue. O prazo de aprovação
  (5 min) depende disso. Se o CLI cortar antes, o prazo desce para o maior valor que passar e a
  mudança entra como decisão registrada.

## Decisões deste plano (minhas; corrija se quiser outra coisa)

1. **Granularidade:** `sensitiveTools` do bot aceita três formas: `notes` (o conector inteiro),
   `notes__read_note` (uma ferramenta) e `delegate` (ferramenta interna). O conector inteiro
   existe porque um servidor pode ganhar ferramenta nova sem o bot ser editado.
2. **Prazo:** 5 min sem resposta = negado por tempo. Um turno não fica preso para sempre.
3. **Sem "aprovar sempre":** cada chamada sensível pede de novo. Lembrar decisão fica fora.
4. **Padrões não mudam:** nenhum bot padrão nasce com ferramenta sensível; marca-se no editor.
5. **Turno filho:** a ferramenta sensível de um filho pede aprovação do mesmo jeito; o cartão
   aparece na mensagem do filho. A espera conta no limite de 10 min do filho.
6. **O editor lista as ferramentas de cada conector** (rota nova que sobe o conector). Só nomes
   e descrições saem do núcleo; comando e caminho continuam fora.

## Review Focus

1. Duas decisões para a mesma chamada (duplo clique, duas janelas) → só a primeira vale; a
   segunda recebe 409 e não gera evento.
2. Decisão para chamada de outra thread, já encerrada ou inventada → 404, nada muda.
3. Cancelar o turno com cartão aberto → a espera termina na hora, a ferramenta não roda, o
   cartão fecha. Vale também para o cancelamento em cascata de um filho.
4. Reiniciar o núcleo com cartão aberto → ao reabrir, o turno está encerrado e o cartão não
   oferece botões.
5. Várias chamadas sensíveis em paralelo no mesmo turno → um cartão por chamada, decisões
   independentes.
6. Bot editado enquanto a chamada espera (ferramenta deixa de ser sensível) → a chamada que já
   pediu aprovação continua esperando; a regra nova vale da próxima.
7. Entrada com 2 000 caracteres ou mais → o cartão avisa que não mostra tudo.
8. `sensitiveTools` citando conector ou ferramenta interna que o bot não tem → recusado ao
   salvar. Bot em `bots.json` com entrada órfã (conector removido depois) abre normalmente.
9. Janela fechada durante a espera → ao reabrir, o cartão está lá e decide.

## Mapa de arquivos

| Arquivo | Papel |
|---|---|
| `src/core/events.ts`, `src/core/fold.ts` (mudam) | três eventos novos; estado `waiting` e `denied` na chamada; `input` guardado na dobra |
| `src/registry/registry.ts` (muda) | `sensitiveTools` por bot, com validação |
| `src/gateway/approvals.ts` (novo) | promessas pendentes: esperar, decidir, expirar |
| `src/gateway/gateway.ts` (muda) | passo de aprovação no `callTool`; passa a ouvir `grant.signal` |
| `src/api/server.ts`, `src/api/main.ts` (mudam) | rota de decisão; rota de ferramentas de um conector |
| `src/drivers/fake.ts` (sem mudança de código) | já chama pelo gateway; só roteiro novo em `config/fake-script.json` |
| `web/src/components/{Thread,BotEditor}.tsx`, `web/src/api.ts`, `web/src/i18n/*`, `web/src/styles.css` (mudam) | cartão de aprovação; caixas "pede aprovação" no editor |

---

### Tarefa 1: contrato — eventos de aprovação, dobra, `sensitiveTools`

**Arquivos:** `src/core/events.ts`, `src/core/fold.ts`, `src/registry/registry.ts`; testes
`tests/core/approval-events.test.ts`, `tests/registry/registry.test.ts`.

**Interfaces — produz:**

```ts
// events.ts
'tool.approval_needed': { toolId: string }
'tool.approved':        { toolId: string }
'tool.denied':          { toolId: string; reason: 'user' | 'timeout' | 'cancelled' }

// fold.ts
type ToolCall = {
  id: string; name: string;
  status: 'running' | 'waiting' | 'ok' | 'error' | 'denied';
  input: string;             // o texto de tool.requested
  inputTruncated: boolean;   // input.length >= TOOL_INPUT_MAX_CHARS
};

// registry.ts
type BotConfig = { /* como hoje */ sensitiveTools: string[] };   // ausente no arquivo → []
type BotInput  = { /* como hoje */ sensitiveTools?: string[] };
export function isSensitive(bot: BotConfig, exposedName: string): boolean;
```

**Regras da dobra:** `tool.approval_needed` leva a chamada de `running` a `waiting`.
`tool.approved` volta a `running`. `tool.denied` leva a `denied`; o `tool.result` que vem depois
não muda um `denied`. Turno que termina fecha `waiting` como `denied` (junto do `running` →
`error` que já existe). Os três eventos só valem para chamada conhecida de turno em `streaming`.

**Regras de `sensitiveTools`:** até 50 entradas, sem repetição, cada uma `<server>`,
`<server>__<tool>` (tool `[A-Za-z0-9_-]{1,64}`) ou nome de ferramenta interna. Ao **salvar**, o
conector citado tem de estar em `mcpServers` e a interna em `internalTools`; senão
`invalid_bot` com `field: 'sensitiveTools'`. Ao **ler** o arquivo, entrada órfã é aceita.
`isSensitive(bot, 'notes__read_note')` é verdadeiro com `notes` ou `notes__read_note` na lista.

- [ ] **1.1 Testes que falham:** ida e volta dos três eventos; `reason` desconhecida recusada; as regras da dobra acima, uma por teste; pureza; `inputTruncated` em 1 999 e 2 000 chars; `bots.json` sem o campo abre com `[]`; as regras de validação; `isSensitive` nas três formas e para nome que só começa igual (`notes2__x` com `notes` na lista → falso).
- [ ] **1.2** Rodar → falha. **1.3 Implementar**, ajustando objetos exatos nos testes existentes. **1.4** `pnpm test && pnpm typecheck` → verde.
- [ ] **1.5 Commit:** `feat: contract for tool approval`

### Tarefa 2: `Approvals` — a espera em memória

**Arquivos:** `src/gateway/approvals.ts`; teste `tests/gateway/approvals.test.ts`.

**Interfaces — produz:**

```ts
type ApprovalVerdict = 'approved' | 'denied' | 'timeout' | 'cancelled';
type DecideResult = 'ok' | 'unknown';   // unknown: não existe, é de outra thread ou já foi decidida
class Approvals {
  constructor(options?: { timeoutMs?: number });           // padrão 300 000
  /** Resolve uma única vez. `signal` abortado → 'cancelled'. */
  wait(key: { threadId: string; toolId: string }, signal: AbortSignal): Promise<ApprovalVerdict>;
  decide(threadId: string, toolId: string, decision: 'approve' | 'deny'): DecideResult;
  pending(threadId: string): string[];
}
```

- [ ] **2.1 Testes que falham:** aprovar e negar resolvem a espera; segunda decisão → `unknown`; thread errada → `unknown` e a espera continua; prazo → `timeout`; sinal abortado antes e durante → `cancelled`; depois de resolver, `pending` não lista mais e o timer foi limpo (processo de teste não fica preso); duas esperas na mesma thread são independentes; mesma chave duas vezes → a segunda rejeita.
- [ ] **2.2** Falha → **2.3 Implementar** → **2.4** verde.
- [ ] **2.5 Commit:** `feat: pending approvals`

### Tarefa 3: gateway segura a chamada sensível

**Arquivos:** `src/gateway/gateway.ts`; teste `tests/gateway/gateway.test.ts`.

**Interfaces:** consome `Approvals`, `isSensitive`. `GatewayDeps` ganha `approvals: Approvals`.

**Ordem dentro de `callTool` para ferramenta sensível:**

1. `tool.requested` (como hoje).
2. `tool.approval_needed`. Se não gravar → erro para o modelo, nada roda.
3. `approvals.wait(...)` com um sinal que junta o do cliente HTTP e `grant.signal`.
4. `approved` → grava `tool.approved`; **só depois de gravar** executa. Se não gravar → não executa.
5. Outro veredito → grava `tool.denied` com a razão; não executa.
6. `tool.result` sempre fecha a chamada (`ok: false` quando negada).

Textos devolvidos ao modelo: `the user denied this call`, `no one answered the approval request in
time`, `the call was cancelled`.

Entra aqui o menor M1 da revisão da etapa 6: toda chamada (sensível ou não) passa a ser abortada
também por `grant.signal`, e uma chamada que chega com o turno já cancelado não executa.

- [ ] **3.1 Testes que falham:** sensível aprovada → ordem exata dos quatro eventos e o conector é chamado uma vez; negada → conector nunca chamado, texto e eventos certos; prazo; turno cancelado durante a espera; `tool.approved` que falha ao gravar → conector não chamado; não sensível → nenhum evento de aprovação; conector inteiro marcado; `delegate` sensível não cria turno filho antes da aprovação; bot editado durante a espera (Review Focus 6); duas sensíveis em paralelo; `grant.signal` abortado no meio de uma chamada comum aborta o conector.
- [ ] **3.2** Falha → **3.3 Implementar** → **3.4** `pnpm test tests/gateway` verde.
- [ ] **3.5 Commit:** `feat: the gateway holds a sensitive call until someone decides`

### Tarefa 4: API — decidir, e listar as ferramentas de um conector

**Arquivos:** `src/api/server.ts`, `src/api/main.ts`; testes `tests/api/server.test.ts`, `tests/api/main.test.ts`.

**Interfaces — produz:**

```
POST /threads/:threadId/approvals/:toolId   corpo estrito { "decision": "approve" | "deny" }
  204 decidido · 400 corpo inválido · 404 { error: 'approval_not_found' }
GET  /mcp-servers/:name/tools
  200 { tools: [{ name, description }] } · 404 servidor fora do catálogo
  502 { error: 'connector_unavailable' }   (sem o texto cru do erro)
```

As duas ficam atrás do token da janela, como o resto da API. `AppDeps` ganha `approvals` e
`listConnectorTools(name)`. O corpo de `POST/PUT /bots` aceita `sensitiveTools`.

- [ ] **4.1 Testes que falham:** os códigos acima; sem token → 401; com token de turno → 401; decidir duas vezes → 204 e depois 404; fluxo inteiro com o driver `fake` (mensagem → `tool.approval_needed` no SSE → `POST` aprova → `tool.result ok`) e o mesmo negando; 502 não vaza caminho; criar bot com `sensitiveTools` inválido → 400 com `field`.
- [ ] **4.2** Falha → **4.3 Implementar** (roteiro novo em `config/fake-script.json` se preciso) → **4.4** `pnpm test && pnpm typecheck` verde.
- [ ] **4.5 Commit:** `feat: approval and connector tools in the API`

### Tarefa 5: janela — cartão de aprovação e editor

**Arquivos:** `web/src/api.ts`, `web/src/components/Thread.tsx`, `web/src/components/BotEditor.tsx`,
`web/src/i18n/{pt,en}.ts`, `web/src/styles.css`; testes `tests/web/{Thread,BotEditor}.test.tsx`.

**Cartão (chamada em `waiting`):**

```
┌ Arquivista quer usar  notes · read_note ───────────────┐
│ {"name":"reuniao-2026-12.md"}                           │
│ (entrada cortada: o que aparece não é tudo)   ← só se inputTruncated
│                                  [ Negar ]  [ Aprovar ] │
└─────────────────────────────────────────────────────────┘
```

Entrada em `<pre>`, como texto. Botões desabilitados enquanto o pedido está em voo; erro 404
("já decidido") some com o próximo evento; outro erro aparece no cartão e reabilita os botões.
Sem foco automático em "Aprovar". Chamada `denied` vira o chip `negada`. Cartão de turno
encerrado não tem botões.

**Editor:** sob cada conector marcado, a lista das ferramentas dele com a caixa "pede aprovação",
mais "todas deste conector". Sob cada ferramenta interna marcada, a mesma caixa. Conector que não
lista mostra o aviso e ainda permite "todas deste conector". Desmarcar o conector limpa as
entradas dele.

- [ ] **5.1 Testes que falham:** cartão aparece só em `waiting` de turno ativo; cliques chamam a API com a decisão certa; botões desabilitam e reabilitam em erro; aviso de corte; chip `negada`; cartão dentro de mensagem de turno filho; editor carrega ferramentas, marca, salva `sensitiveTools`, limpa ao desmarcar o conector, mostra erro de campo; textos nas duas línguas.
- [ ] **5.2** Falha → **5.3 Implementar** → **5.4** `pnpm test && pnpm typecheck && pnpm build:web` verde.
- [ ] **5.5 Commit:** `feat: approval card and sensitive tools in the window`

### Tarefa 6: verificação real, docs, revisão

- [ ] **6.1 Teste real (opt-in)** em `tests/gateway/gateway.live.test.ts`: `claude` real com `notes__read_note` sensível — aprovada (resposta usa a nota), negada (o bot diz que não pôde ler e o turno completa), cancelada com cartão aberto (não sobra CLI), e **espera de 6 min** antes de aprovar (o fato a medir). Rodar com `COOKIES_LIVE=1`.
- [ ] **6.2 App real** em pasta isolada: marcar a ferramenta no editor, pedir, ver o cartão, aprovar; pedir de novo, negar; fechar e reabrir a janela com cartão aberto; conferir que não sobram processos.
- [ ] **6.3 Docs:** seção "Aprovação" no `README.md`; nota no spec se o prazo mudar; `CLAUDE.md` se surgir armadilha nova; nota do projeto no Obsidian; quadro kanban.
- [ ] **6.4** Revisão independente do branch; críticos e importantes corrigidos com teste que falha antes; menores listados.
- [ ] **6.5 Commit:** `docs: tool approval`. **6.6 Explicar:** o que é human-in-the-loop, por que o broker mora no gateway e não no driver, por que a decisão é gravada antes do efeito, e o que "na dúvida, não roda" custa.

## Fora desta etapa

- Lembrar decisão ("aprovar sempre nesta conversa", lista de permissões por argumento).
- Aviso do sistema operacional quando um cartão abre com a janela em segundo plano.
- Editar os argumentos antes de aprovar.
- Os outros menores da revisão da etapa 6 (erro cru do conector na tela, limite de 5 s ao fechar, `mcp-*.json` órfãos, `read_thread` em turno filho).
