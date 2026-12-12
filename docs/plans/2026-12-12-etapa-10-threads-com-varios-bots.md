# Etapa 10: threads com vários bots — Plano de implementação

> **Para quem executa:** SUB-SKILL OBRIGATÓRIA: superpowers:executing-plans (execução inline; o
> Claude escreve tudo e explica). Passos usam caixas (`- [ ]`).

**Objetivo:** uma conversa pode ter vários bots. Cada mensagem da pessoa vai para um deles: o
endereçado com `@bot` no começo do texto, ou o bot padrão da conversa. Um bot pode deixar um
recado na conversa no meio do turno (`post_to_thread`) e ler o que os outros disseram
(`read_thread`).

**Arquitetura:** hoje uma thread é implícita (`dm-<bot>`) e não tem cadastro. Entra um registro
de conversas (`threads.json`: título, membros, bot padrão), ao lado do de bots. O harness passa a
resolver o destinatário de cada mensagem; o resto do caminho do turno não muda, porque a sessão
do engine já é por `(thread, bot, engine)`. `post_to_thread` é mais uma ferramenta interna do
gateway, que grava um evento novo. A janela ganha a lista de conversas e o editor de conversa.

**Stack:** nada novo.

**Spec:** `docs/specs/2026-12-10-bots-plataforma-design.md` §5.1 "Regras de thread com vários
bots" e a lista de ferramentas internas do gateway. A spec não tem linha de etapa para isto: a
etapa 9 deixou os dois itens para "uma etapa própria".

## Restrições globais

- Identificadores e erros do núcleo em inglês; texto de tela em pt e en; docs em português.
- Só assinatura; nada de chave de API. Dados sintéticos ou pessoais.
- **Ninguém responde sem ser chamado.** Um recado de bot ou uma menção no meio do texto nunca
  inicia turno. Um bot só chama outro por `delegate`.
- Um bot enxerga só a própria conversa (a sessão dele). O que os outros disseram ele busca com
  `read_thread`.
- Um turno raiz por conversa de cada vez, como hoje (`409 turn_active`).
- As conversas `dm-<bot>` continuam como são: implícitas, sem cadastro, um bot só.
- Ferramenta sensível continua valendo: `post_to_thread` pode ser marcada como sensível no bot.
- Testes automáticos não chamam o CLI real. Commit local; push só com ok do Mateus.

## Fatos a medir na tarefa 1 (CLI `claude`, versão instalada)

1. Uma sessão retomada aceita uma lista de ferramentas diferente da do turno anterior
   (`read_thread` aparece para um bot que não a tinha)? Se não aceitar, a decisão 5 muda.
2. Com o aviso da decisão 5 no prompt, o modelo em `haiku` chama `read_thread` antes de responder?
3. O modelo chama `post_to_thread` no meio do turno e segue trabalhando, ou encerra o turno logo
   depois? Isso decide a redação da descrição da ferramenta.

**Medido em 2026-12-12 (CLI 2.1.345, `claude/haiku`):**

1. Uma sessão retomada aceitou uma ferramenta que não existia no turno anterior: o bot ganhou
   `read_thread` entre dois turnos, a sessão foi a mesma e a ferramenta foi chamada.
2. Com o aviso no prompt, o haiku chamou `read_thread` antes de responder e usou o que leu (a
   palavra dita pelo outro bot) junto com o que lembrava da própria sessão.
3. `post_to_thread` (medido na tarefa 5, `tests/gateway/group.live.test.ts`): o haiku deixou o recado,
   leu a conversa com `read_thread` e respondeu no mesmo turno. O recado não encerrou o turno.

## Decisões tomadas na execução

- `defaultBotId` de uma conversa pode ser `null`: é o estado de quando todos os membros foram apagados.
- Conversa sem membros recusa mensagem com `409 thread_has_no_bots` (o plano não dava código).
- Mensagem sem `botId` para uma conversa `dm-` continua `400 invalid_body`: só conversa de grupo
  descobre o bot pelo texto.
- Texto só com espaços continua `invalid_body` (regra antiga da rota); `empty_message` é a menção
  sem texto depois.
- O aviso `threads.changed` é um quadro SSE com nome (`event:`), fora da fila de eventos gravados.
- A janela reaproveita `resolveAddressee` do núcleo no botão de menção: o que o botão troca é o
  que o núcleo leria como menção.
- `read_thread` em grupo mostra para quem foi cada mensagem (`User (to Nome)`) e os recados
  (`Nome (note)`); em conversa de um bot a saída não mudou.
- O bot padrão na tela é o primeiro membro na ordem da lista de bots, até a pessoa escolher outro.
- O cadastro de conversas guarda ids aposentados, como o de bots: uma conversa nova não reabre os
  eventos de uma apagada com o mesmo título.

## Decisões deste plano (minhas; corrija se quiser outra coisa)

1. **Conversa em grupo tem cadastro; DM não.** `threads.json` guarda `{ id, title, botIds,
   defaultBotId }`. O id nasce do título (`g-<slug>`). No máximo 50 conversas e 10 bots por conversa.
2. **Endereçar é pelo começo do texto.** `@` seguido do id ou do nome de um membro, sem diferenciar
   maiúsculas e acentos; vale o nome mais longo que casar. Menção no meio do texto não faz nada.
   Uma mensagem tem um destinatário só. `@` de quem não é membro é erro (`unknown_addressee`), não
   cai no bot padrão: mandar para o bot errado em silêncio é pior que recusar.
3. **O núcleo resolve o destinatário,** não a janela: qualquer cliente da API se comporta igual.
   O texto gravado é o que a pessoa digitou; o bot recebe o texto sem a menção.
4. **`user.message` ganha `to`** (o bot que recebeu). A conversa mostra "→ Redator" na mensagem, e
   o resumo de troca de engine passa a contar só as mensagens daquele bot (fecha um menor da
   revisão da etapa 8).
5. **Numa conversa em grupo todo membro tem `read_thread`,** mesmo sem a caixa marcada, e o prompt
   ganha uma linha quando há mensagens que ele não viu: `Others spoke in this conversation since
   your last turn. Call read_thread to read them.` Sem isso o bot responderia às cegas.
   O conteúdo não é colado no prompt: fica a regra da spec de que cada um busca o que quer ler.
6. **`post_to_thread(text)`** grava o evento `bot.posted` e aparece na conversa como mensagem
   curta do bot, dentro do turno. Até 10 recados por turno, 4000 caracteres cada. Não acorda ninguém.
7. **`delegate` numa conversa em grupo só alcança membros dela.** Em DM fica como hoje.
8. **Apagar um bot** tira-o das conversas. Se era o padrão, o primeiro membro restante assume.
   Conversa sem membros continua visível, só para leitura.
9. **Apagar uma conversa** tira-a da lista; os eventos ficam no disco, como já é com bots.
10. **Na janela:** seção "Conversas" na barra lateral com "Nova conversa"; editor com título,
    membros e bot padrão; cabeçalho com os membros; acima da caixa de texto, um botão por membro
    que insere `@nome ` (sem menu de autocompletar).

## Review Focus

1. Nome de um bot é prefixo do de outro ("Coletor" e "Coletor de notas") → vale o mais longo;
   `@coletores` não casa com "Coletor".
2. `@` sozinho, `@` de bot fora da conversa, de bot apagado, ou texto que vira vazio sem a
   menção → erro claro, nenhum evento gravado, nenhum turno.
3. Bot apagado ou tirado da conversa no meio de um turno dele → o turno termina; a mensagem
   seguinte já não o alcança.
4. Conversa antiga (`user.message` sem `to`) → dobra e resumo seguem funcionando; em DM o
   destinatário é o bot da thread.
5. Recado depois do fim do turno, de turno cancelado, ou acima do limite → recusado como erro de
   ferramenta; nada aparece na conversa.
6. Recado com texto que parece menção (`@redator faça X`) → é só texto.
7. `read_thread` num grupo → devolve mensagens e recados de todos, assinados, sem os turnos em
   andamento; turno filho lê a mesma thread.
8. Duas mensagens ao mesmo tempo para bots diferentes da mesma conversa → a segunda recebe
   `turn_active`; nada fica pela metade.
9. Id de conversa que colide com `dm-…` ou com conversa existente; título só com símbolos.
10. Janela aberta enquanto outra cria ou apaga conversa → a lista se acerta sem recarregar.

## Mapa de arquivos

| Arquivo | Papel |
|---|---|
| `src/core/events.ts`, `src/core/fold.ts` (mudam) | `user.message.to`, evento `bot.posted`, `Message.to`, `Message.posts` |
| `src/registry/threads.ts` (novo) | cadastro de conversas em grupo, validação, limpeza quando um bot some |
| `src/harness/address.ts` (novo) | puro: texto + membros → destinatário e texto sem a menção |
| `src/harness/harness.ts` (muda) | resolve destinatário, aviso de mensagens não vistas, resumo por destinatário |
| `src/gateway/internal-tools.ts`, `src/gateway/gateway.ts` (mudam) | `post_to_thread`; `read_thread` para membros; `delegate` só a membros |
| `src/api/server.ts`, `src/api/main.ts` (mudam) | `GET/POST /threads`, `PUT/DELETE /threads/:id`; `botId` opcional ao enviar |
| `web/src/components/{Sidebar,ThreadEditor,Composer,Thread}.tsx`, `web/src/{App,useThreads,api}.ts`, `web/src/i18n/*` | lista e editor de conversas, botões de menção, recados, "→ bot" |

---

### Tarefa 1: medir, contrato e cadastro

**Arquivos:** `src/core/events.ts`, `src/core/fold.ts`, `src/registry/threads.ts`,
`src/harness/address.ts`; testes `tests/core/group-thread.test.ts`, `tests/registry/threads.test.ts`,
`tests/harness/address.test.ts`.

**Interfaces — produz:**

```ts
// events.ts
'user.message': { text: string; to?: string };
'bot.posted': { text: string };                     // turnId e botId no envelope; até POST_MAX_CHARS = 4000
// fold.ts
type Message = { /* como hoje */ to: string | null; posts: { id: string; text: string }[] };
// threads.ts
type ThreadConfig = { id: string; title: string; botIds: string[]; defaultBotId: string };
type ThreadInput = Omit<ThreadConfig, 'id'>;
class ThreadRegistry {
  static open(opts: { file: string; botIds: () => string[] }): Promise<ThreadRegistry>;
  list(): ThreadConfig[]; get(id: string): ThreadConfig | undefined;
  create(input: ThreadInput): Promise<ThreadConfig>; update(id: string, input: ThreadInput): Promise<ThreadConfig>;
  remove(id: string): Promise<void>;
  /** Tira o bot de todas as conversas; devolve as que mudaram. */
  forgetBot(botId: string): Promise<ThreadConfig[]>;
}
class InvalidThreadError extends Error { field: 'title' | 'botIds' | 'defaultBotId' }
class ThreadLimitError extends Error {}  class UnknownThreadError extends Error {}
// address.ts
type Addressed = { botId: string; text: string } | { error: 'unknown_addressee' | 'empty_message' };
function resolveAddressee(text: string, members: { id: string; name: string }[], defaultBotId: string): Addressed;
```

- [ ] **1.0 Medir** os três fatos com o CLI real e anotar aqui.
- [ ] **1.1 Testes que falham:** eventos novos aceitos e recusados (texto longo, campo a mais); dobra com `to`, com recados em ordem, com evento antigo; cadastro (criar, editar, apagar, limites, id do título, título repetido, bot inexistente, padrão fora dos membros, arquivo quebrado, `forgetBot`); endereçamento (Review Focus 1, 2 e 6, por id e por nome, acentos, pontuação depois do nome).
- [ ] **1.2** Falha → **1.3 Implementar** → **1.4** `pnpm test && pnpm typecheck` verde.
- [ ] **1.5 Commit:** `feat: group threads, addressing and the posted event`

### Tarefa 2: harness e gateway

**Arquivos:** `src/harness/harness.ts`, `src/gateway/internal-tools.ts`, `src/gateway/gateway.ts`,
`src/registry/registry.ts` (`INTERNAL_TOOLS` ganha `post_to_thread`); testes
`tests/harness/group-threads.test.ts`, `tests/gateway/post-to-thread.test.ts`.

**Interfaces:**

```ts
// harness
sendMessage(input: { threadId: string; botId?: string; text: string }): Promise<{ turnId: string; botId: string }>;
// HarnessDeps ganha: threads?: Pick<ThreadRegistry, 'get'>
class UnknownAddresseeError extends Error {}  class BotNotInThreadError extends Error {}
// internal tool
post_to_thread({ text: string }) → 'posted' | erro de ferramenta ('too many posts in this turn', 'the turn has ended')
```

Regras: thread cadastrada → destinatário por `resolveAddressee`; `botId` no corpo, se vier, tem de
ser membro e dispensa a menção. Thread não cadastrada → como hoje (`botId` obrigatório). O aviso
da decisão 5 entra quando existe mensagem terminada de outro autor depois do último turno
terminado daquele bot na thread.

- [ ] **2.1 Testes que falham:** mensagem com e sem menção vai ao bot certo e grava `to`; sessões separadas por bot na mesma thread; aviso presente e ausente; resumo de troca de engine só com as mensagens do bot; `read_thread` disponível a membro sem a caixa; `delegate` a não membro recusado sem turno filho; recados (gravados, limite, turno encerrado, sensível espera aprovação); Review Focus 3, 5, 7 e 8.
- [ ] **2.2** Falha → **2.3 Implementar** → **2.4** verde.
- [ ] **2.5 Commit:** `feat: the harness addresses one bot per message and bots can post to the thread`

### Tarefa 3: API

**Arquivos:** `src/api/server.ts`, `src/api/main.ts`; testes `tests/api/server.test.ts`, `tests/api/main.test.ts`.

| Rota | Resposta |
|---|---|
| `GET /threads` | `{ threads: ThreadConfig[] }` |
| `POST /threads` | `201 { thread }` · `400 invalid_thread` + `field` · `409 thread_limit` |
| `PUT /threads/:id` | `{ thread }` · `404 unknown_thread` · `409 turn_active` se há turno rodando nela |
| `DELETE /threads/:id` | `{ deleted: true }` · `409 turn_active` |
| `POST /threads/:id/messages` | `202 { turnId, botId }` · `400 unknown_addressee` · `400 bot_not_in_thread` · `400 empty_message` |

`DELETE /bots/:id` passa a chamar `forgetBot`. Mudanças de conversa saem no SSE como um aviso
`threads.changed` fora do log de eventos, para a janela recarregar a lista.

- [ ] **3.1 Testes que falham:** cada rota e cada erro; token; apagar bot limpa conversas; aviso no SSE; núcleo real com o fake: conversa com dois bots, duas mensagens endereçadas, um recado, `read_thread` vendo tudo.
- [ ] **3.2** Falha → **3.3 Implementar** → **3.4** verde.
- [ ] **3.5 Commit:** `feat: API for group threads`

### Tarefa 4: janela

**Arquivos:** `web/src/components/ThreadEditor.tsx` (novo), `Sidebar.tsx`, `Composer.tsx`,
`Thread.tsx`, `App.tsx`, `useThreads.ts`, `api.ts`, `i18n/{pt,en}.ts`, `styles.css`; testes em `tests/web/`.

- [ ] **4.1 Testes que falham:** lista de conversas e seleção; editor (criar, editar, apagar com confirmação, erro no campo, padrão limitado aos membros); botões de menção inserem `@nome ` no começo e trocam uma menção que já esteja lá; "→ bot" na mensagem da pessoa em grupo e ausente em DM; recados dentro da mensagem do turno; erro `unknown_addressee` traduzido sem perder o texto digitado; conversa sem membros fica só para leitura; lista se acerta com `threads.changed`.
- [ ] **4.2** Falha → **4.3 Implementar** → **4.4** `pnpm test && pnpm typecheck && pnpm build:web` verde.
- [ ] **4.5 Commit:** `feat: conversations with several bots in the window`

### Tarefa 5: rodada real, docs, revisão

- [ ] **5.1 CLI real** (teste opt-in novo): conversa com Coletor e Redator; `@coletor` lê uma nota; `@redator` escreve a partir do que o Coletor achou, usando `read_thread`; um bot com `post_to_thread` deixa um recado.
- [ ] **5.2 App real** em pasta isolada: criar a conversa pela tela, as duas mensagens, o recado, apagar um membro, conferir que não sobram processos.
- [ ] **5.3 Docs:** seção "Group threads" no `README.md`; nota na spec; `CLAUDE.md`; Obsidian; quadro.
- [ ] **5.4** Revisão independente; críticos e importantes corrigidos com teste que falha antes; menores listados.
- [ ] **5.5 Commit:** `docs: group threads`. **5.6 Explicar:** por que um destinatário por mensagem, por que o bot não recebe a conversa inteira no prompt, a diferença entre recado, resposta e delegação, e o que um "todos respondem" custaria.

## Revisão independente (2026-12-12)

Sem críticos. Três corrigidos com teste que falhou antes:

1. **Menção ambígua ia para o bot errado em silêncio.** Um bot renomeado guarda o id antigo; outro
   bot podia ganhar esse nome, e `@Nome` casava com o id do primeiro. Agora nome vence id, grafia
   exata vence a sem acento, e empate entre dois bots é recusado (`unknown_addressee`).
2. **O aviso de mensagens não vistas entrava no texto que o roteador classifica.** Um "oi" deixava
   de ser reconhecido pelas regras e custava uma chamada de classificação. O aviso agora vai num
   campo separado e só é colado no prompt que o engine recebe.
3. **Um bot podia forjar uma linha "User: ..." na saída de `read_thread`** (o revisor deu menor;
   subi para importante por ser caminho de injeção entre bots). As linhas de continuação de cada
   mensagem saem recuadas, e a descrição da ferramenta diz que o que os outros escreveram é dado.

Menores, deixados para depois:

- Mensagem aceita na janela de milissegundos em que uma edição de conversa está sendo gravada.
- `threads.json` com id de bot morto não é consertado ao abrir (queda entre apagar o bot e `forgetBot`, ou edição à mão).
- O aviso se perde se o turno avisado falha ou é cancelado antes de ler.
- `othersSpoke` relê e dobra o arquivo inteiro da conversa a cada mensagem de grupo.
- Recados de turno falhado ou cancelado aparecem na tela mas não em `read_thread`.
- O limite de 10 recados é por turno, não por pedido (cada turno filho tem o seu).
- Recargas sobrepostas na janela podem mostrar uma lista antiga até a próxima recarga.
- Editor de uma conversa apagada em outra janela vira "Nova conversa" com o formulário antigo.
- Endereçamento: emoji no nome é cortado ao comparar; `@a. texto` deixa o ponto; texto colado que começa com `@` é recusado e a janela não oferece saída.
- Testes: "bot tirado da conversa termina o turno" cancela o turno em vez de deixá-lo terminar; falta teste de turno filho lendo a conversa de grupo.

## Fora desta etapa

- Vários destinatários numa mensagem; bot que responde sem ser chamado; rodízio entre bots.
- Menu de autocompletar para `@`.
- Mover ou copiar mensagens entre conversas; renomear o id de uma conversa.
- Limpar do disco os eventos de conversa apagada.
- Os menores pendentes das revisões das etapas 6 a 9; etapa 5 (segundo engine).
