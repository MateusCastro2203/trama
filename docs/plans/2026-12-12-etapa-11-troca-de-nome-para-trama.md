# Etapa 11: o projeto passa a se chamar Trama

> **Para quem executa:** usar superpowers:executing-plans, tarefa por tarefa. Passos com `- [ ]`.

**Objetivo:** trocar o nome Cookies-Bot por Trama em tudo que o app mostra, lê e grava, sem perder
as conversas que já existem na pasta de dados.

**Como:** um teste de guarda lista onde o nome antigo ainda aparece; ele falha primeiro e a troca
o deixa verde. A pasta de dados antiga é movida uma vez, na partida. Nada de nomes duplos: não
fica alias `COOKIES_*`.

**Stack:** a mesma (TypeScript no Node, Vitest, Electron, React).

**Spec:** `docs/specs/2026-12-10-bots-plataforma-design.md` (ganha uma nota com o novo nome).

## Tabela de nomes

| Hoje | Passa a ser |
|---|---|
| Cookies-Bot (tela, README, título da janela) | Trama |
| `cookies-bot` (`package.json`) | `trama` |
| `COOKIES_HOME`, `COOKIES_TOKEN`, `COOKIES_PORT`, `COOKIES_LIVE`, `COOKIES_LIVE_LOG`, `COOKIES_CLAUDE_BIN`, `COOKIES_FAKE_SCRIPT`, `COOKIES_DEV`, `COOKIES_ALLOWED_ORIGINS`, `COOKIES_EXIT_WITH_PARENT` | `TRAMA_*`, mesmo sufixo |
| `COOKIES_LISTENING` (linha que o núcleo imprime) | `TRAMA_LISTENING` |
| `VITE_COOKIES_API`, `VITE_COOKIES_TOKEN` | `VITE_TRAMA_API`, `VITE_TRAMA_TOKEN` |
| `~/.cookies-bot` (pasta de dados) | `~/.trama` |
| servidor MCP `cookies` (ferramentas `mcp__cookies__*`) | `trama` (`mcp__trama__*`) |
| `cookies:config` (IPC), `window.cookies` | `trama:config`, `window.trama` |
| `cookies.lang` (localStorage) | `trama.lang` |
| prefixos de pasta temporária `cookies-*` em testes e scripts | `trama-*` |
| mensagens `cookies-bot: ...` no log | `trama: ...` |

## Restrições globais

- Identificadores em inglês; texto de tela em pt e en; docs em português.
- Login por assinatura; nunca chave de API.
- Teste automático nunca chama a CLI real; teste real é opt-in (`TRAMA_LIVE=1` depois da troca).
- Commit local durante a execução; push e qualquer ação fora do repositório só com ok do Mateus.
- Não tocar no núcleo que o Mateus tem rodando (o app dele usa `~/.cookies-bot` até ser reaberto).

## Decisões deste plano

1. **Sem alias.** `COOKIES_*` deixa de existir de uma vez. O projeto é pessoal e ninguém mais
   depende dessas variáveis; dois nomes para a mesma coisa só confundiriam.
2. **A pasta de dados é movida, não copiada.** Na partida, se `TRAMA_HOME` não foi dado, `~/.trama`
   não existe e `~/.cookies-bot` existe, o núcleo renomeia a pasta e avisa no log. Se as duas
   existem, não mexe em nada e avisa. Com `TRAMA_HOME` dado, nunca migra.
3. **Planos, relatórios e commits antigos ficam como estão.** São história. Só mudam README,
   `CLAUDE.md`, a spec (título e uma nota) e os comentários do código.
4. **Os bots continuam com seus nomes** (Biscoito, Farelo, Migalha, Maestro...). O texto
   "inside the Cookies-Bot app" muda só em `config/default-bots.json`; quem já tem `bots.json`
   mantém o que tem, porque instruções são dado da pessoa (e mudá-las abriria sessão nova).
5. **A pasta local do repositório (`bots/`) não muda.**
6. **Preferências do Electron** (`~/Library/Application Support/cookies-bot`) não são migradas: só
   guardam o idioma, que volta ao do sistema.

## A medir antes de escrever código

A CLI `claude` guarda as sessões por pasta de trabalho, e a pasta de cada engine fica dentro da
pasta de dados (`<home>/engines/claude`). Mover a pasta de dados muda esse caminho.

- **Medida 1:** criar uma sessão com a CLI numa pasta, mover a pasta, tentar `--resume` da nova
  pasta. Retoma ou falha?
- **Medida 2:** retomar uma sessão cujo servidor MCP mudou de nome (`cookies` → `trama`). A etapa
  10 mediu que a lista de ferramentas pode mudar; falta medir a troca do nome do servidor.

Regra de decisão: se a medida 1 falhar, a migração grava em `<home>/migrated-from.json` a data da
mudança, e o harness ignora todo `session.ref` anterior a ela: o bot abre sessão nova e recebe o
resumo da conversa pelos eventos (`withSummary`, que já existe para a troca de engine). Se a medida
1 passar, nada disso é escrito. O resultado entra neste plano em "Medido".

## Medido (2026-12-12, CLI 2.1.345, `claude/haiku`)

1. **A sessão sobrevive à pasta movida.** Sessão criada com a pasta de dados em um caminho, pasta
   renomeada, núcleo aberto no caminho novo: mesmo `sessionRef`, e o bot lembrou a palavra do
   primeiro turno. Logo a migração não invalida sessões e o passo 2.2 não é escrito.
2. **A sessão sobrevive à troca do nome do servidor MCP.** Sessão criada com o gateway chamado
   `cookies`, retomada com ele chamado `trama`: mesmo `sessionRef`, a ferramenta de notas foi
   chamada e respondeu. O modelo ainda cita o nome antigo quando fala de chamadas passadas, porque
   elas estão no histórico da sessão; as novas saem pelo nome novo.

## Decisões tomadas na execução

- A troca mecânica do núcleo e a da casca e janela foram feitas de uma vez (um nome só em tudo,
  senão a casca passaria variáveis que o núcleo não lê); os commits continuam separados por pasta.
- Sem `app.setName`: o Electron tira o nome do `package.json`, que agora é `trama`.
- O teste do núcleo real da migração fica num arquivo próprio (`tests/api/migrate-home.main.test.ts`),
  para a lista permitida do teste de guarda não abrir `main.test.ts` inteiro.

## Review Focus

1. `~/.trama` e `~/.cookies-bot` existem as duas: nada é movido nem apagado; o log diz qual vale.
2. `TRAMA_HOME` dado: a pasta antiga nunca é tocada.
3. A migração é interrompida no meio (o `rename` é atômico no mesmo disco; em discos diferentes
   falha): o núcleo não parte com a pasta pela metade, e diz o erro.
4. Conversa antiga depois da migração: a primeira mensagem a um bot que já tinha sessão recebe
   resposta, com ou sem sessão retomada, e nunca um erro de "sessão não encontrada".
5. Alguém ainda exporta `COOKIES_TOKEN`: o núcleo recusa partir pedindo `TRAMA_TOKEN`, como já
   faz quando falta o token. Não parte com um token vazio.
6. O teste de guarda não pode ser enganado por maiúsculas (`Cookies`, `COOKIES`, `cookies`).
7. Aprovação de ferramenta sensível marcada por nome exposto (`notes__read_note`): o nome exposto
   não leva o nome do servidor, então nada muda. Conferir com um teste que já existe.

---

### Tarefa 1: medir, teste de guarda, troca no núcleo e nos testes

**Arquivos:** novo `tests/naming.test.ts`; `src/**`, `scripts/**`, `config/**`, `tests/**`,
`package.json`, `vite.config.ts`.

**Produz:** `dataHome()` em `src/core/store.ts` lendo `TRAMA_HOME` ou `~/.trama`;
`GATEWAY_SERVER_NAME = 'trama'`; todas as variáveis da tabela.

- [ ] **1.1 Medir** as duas medidas com a CLI real em pasta temporária (sandbox desligado) e
  anotar em "Medido".
- [ ] **1.2 Teste que falha:** `tests/naming.test.ts` roda `git ls-files`, lê cada arquivo de texto
  e falha listando `arquivo:linha` de toda ocorrência de `/cookies/i` fora da lista permitida:
  `docs/plans/2026-12-1[0-2]-etapa*` anteriores a esta, `docs/reports/`, este plano, o próprio
  teste, e os arquivos da migração (tarefa 2). Rodar: falha com dezenas de linhas.
- [ ] **1.3 Trocar** em `src`, `scripts`, `config`, `tests`, `package.json`, `vite.config.ts`,
  seguindo a tabela. O teste de `main.ts` sem token passa a esperar `TRAMA_TOKEN` na mensagem.
- [ ] **1.4** `pnpm test && pnpm typecheck`: o de guarda ainda acusa só `desktop/`, `web/` e docs.
- [ ] **1.5 Commit:** `refactor: rename the core from cookies to trama`

### Tarefa 2: mover a pasta de dados antiga

**Arquivos:** novo `src/core/migrate-home.ts`, `src/api/main.ts`; teste `tests/core/migrate-home.test.ts`.

**Produz:** `migrateLegacyHome(options: { explicit: boolean; home: string; legacy: string }): Promise<'moved' | 'none' | 'both_exist'>`.
`main.ts` chama antes de abrir qualquer arquivo.

- [ ] **2.1 Testes que falham** (pastas temporárias): só a antiga existe → movida, com `bots.json`
  e `threads/` intactos; nenhuma existe → `none`; as duas existem → `both_exist`, nada muda;
  `explicit: true` → `none` mesmo com a antiga lá; `rename` falha → rejeita e a antiga continua
  inteira. Núcleo real (`tests/api/main.test.ts`): parte com `HOME` temporário contendo
  `.cookies-bot` com uma conversa, e a conversa aparece em `GET /threads/dm-.../events`.
- [ ] **2.2** Se a medida 1 falhou: teste de que um `session.ref` anterior à migração não é
  retomado e o prompt leva o resumo. Se passou: pular, e anotar.
- [ ] **2.3 Implementar** → verde.
- [ ] **2.4 Commit:** `feat: move the old data folder to ~/.trama on first start`

### Tarefa 3: casca Electron e janela

**Arquivos:** `desktop/main.mjs`, `desktop/preload.cjs`, `web/src/config.ts`, `web/src/i18n/{pt,en,index}.ts`,
`web/index.html`, `web/src/vite-env.d.ts`; testes em `tests/web/` e os da casca que existirem.

- [ ] **3.1** O teste de guarda já falha nesses arquivos. Acrescentar: `appName` é `Trama` nos dois
  idiomas; `readConfig` lê `window.trama`; o idioma é gravado em `trama.lang`.
- [ ] **3.2 Trocar**: IPC `trama:config`, `window.trama`, título da janela, nome do app no Electron
  (`app.setName('Trama')` antes de `ready`), variáveis `TRAMA_*` que a casca passa ao núcleo.
- [ ] **3.3** `pnpm test && pnpm typecheck && pnpm build:web` verde.
- [ ] **3.4 Commit:** `refactor: rename the shell and the window to Trama`

### Tarefa 4: docs, rodada real, revisão

- [ ] **4.1 Docs:** README (título, comandos, pasta de dados, nota "antes se chamava Cookies-Bot"),
  `CLAUDE.md`, título e nota na spec, comentário de `config/models.yaml`. O teste de guarda fica verde.
- [ ] **4.2 CLI real:** `TRAMA_LIVE=1 pnpm test tests/gateway/group.live.test.ts` (dois turnos no
  haiku): as ferramentas chegam como `mcp__trama__*` e o bot as usa.
- [ ] **4.3 App real** em pasta isolada: `HOME` temporário com uma `.cookies-bot` copiada de um
  exemplo, abrir o app, conferir título "Trama", a conversa antiga na tela, uma mensagem nova
  respondida, pasta antiga ausente e `~/.trama` presente, nenhum processo sobrando.
- [ ] **4.4 Revisão independente** com o Review Focus; críticos e importantes corrigidos com teste
  que falha antes; menores listados.
- [ ] **4.5 Commit:** `docs: the project is now called Trama`

### Tarefa 5: fora do repositório (cada item só com ok do Mateus)

- [ ] **5.1** Renomear o repositório no GitHub (`cookies-bot` → `trama`) e apontar o `origin` para
  o novo endereço. O GitHub redireciona o endereço antigo.
- [ ] **5.2** Obsidian: `Projetos/Cookies-Bot/` → `Projetos/Trama/`, a linha em `CONTEXT.md` e a
  referência em `CLAUDE.md`.
- [ ] **5.3** Quadro: título "Trama board" e os cartões desta etapa.
- [ ] **5.4** Explicar ao Mateus como reabrir o app dele: fechar o que está rodando, abrir o novo;
  a pasta é movida sozinha na primeira partida.

## Revisão independente (2026-12-12)

Sem críticos. A troca mecânica saiu limpa (todo par que escreve e lê um nome bate). Dois importantes:

1. **Qualquer `COOKIES_*` além do token era ignorada em silêncio.** A receita antiga de rodar o app
   isolado (`COOKIES_HOME=<pasta>`) passaria a rodar em cima da pasta real e a migraria. Corrigido
   com teste que falhou antes: o núcleo recusa partir e diz o nome novo de cada variável.
2. **O app antigo aberto enquanto o novo parte.** A trava de instância única fica na pasta de
   preferências do Electron, que mudou com o nome; o app novo não é barrado e move a pasta debaixo
   do núcleo antigo. Decisão: não escrevi detecção de processo para uma mudança que acontece uma
   vez. Ficou como aviso no README e passo obrigatório (5.4): fechar o app antigo antes. Se der
   errado, nada se perde: as duas pastas ficam no disco e a mensagem perdida fica na antiga.

Também entrou: a mensagem de falha da migração diz a saída (mover à mão ou usar `TRAMA_HOME`).

Menores, deixados para depois:

- As linhas "movida" e "as duas existem" só saem no stderr do núcleo; a casca não mostra.
- O teste de guarda pode ser enganado: uma linha com a nota permitida libera o resto da linha;
  `antes` casa dentro de palavra; todo `docs/plans/` é permitido, inclusive planos futuros; não
  pega o singular "Cookie-Bot".
- Falta teste do núcleo real quando o `rename` falha (só há o de unidade).
- `~/.trama` como link simbólico quebrado faria o núcleo recusar partir (não confirmado).

## Fora desta etapa

- Renomear os bots ou o tema de padaria.
- Ícone e identidade visual.
- Empacotar o app (instalador, assinatura).
- Os menores pendentes das revisões das etapas 6 a 10; etapa 5 (segundo engine).
