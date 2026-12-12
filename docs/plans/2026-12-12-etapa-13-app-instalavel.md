# Etapa 13: app instalável na própria máquina

> **Para quem executa:** usar superpowers:executing-plans, tarefa por tarefa. Passos com `- [ ]`.

**Objetivo:** um `Trama.app` com ícone que abre com duplo clique no Mac do Mateus, sem terminal,
com o núcleo embutido.

**Como:** o núcleo vira um arquivo JavaScript só (sem `node_modules` dentro do app) e roda no Node
que já vem dentro do Electron. Um script monta uma pasta só com o que o app precisa e a entrega ao
`@electron/packager`, que produz o `.app`. O que muda de verdade é o ambiente: aberto pelo Finder,
o app não tem `node` nem `claude` no `PATH` e não tem terminal para mostrar erro.

**Stack:** a mesma, mais `@electron/packager` (só desenvolvimento).

**Spec:** `docs/specs/2026-12-10-bots-plataforma-design.md`, §6, linha "App instalável" (lá é a
etapa 10; o número foi usado pelas conversas em grupo). A etapa 12 (nova cara) veio antes e já
decide o ícone: o buraco negro em prata de `web/src/components/BlackHole.tsx`.

## O que muda quando não há terminal

| Hoje (`pnpm start`) | No app aberto pelo Finder |
|---|---|
| a casca roda `node src/api/main.ts` | não há `node` no `PATH`; os fontes `.ts` não vão no app |
| `claude` é achado pelo `PATH` do terminal | `PATH` é `/usr/bin:/bin:/usr/sbin:/sbin`; o `claude` do Mateus está em `~/.local/bin` |
| `config/mcp-servers.json` manda rodar `node mcp-servers/notes.mjs` | não há `node` |
| erro do núcleo aparece no terminal | não aparece em lugar nenhum |
| `config/`, `mcp-servers/` são achados a partir de `src/api/` | o arquivo do núcleo fica em outro lugar |

## Restrições globais

- Identificadores em inglês; texto de tela em pt e en; docs em português.
- Login por assinatura; nunca chave de API. O app não guarda credencial nenhuma.
- O comando de um servidor MCP continua vindo só de `config/mcp-servers.json`.
- Teste automático nunca chama a CLI real nem empacota; o teste do pacote é opt-in (`TRAMA_PACKAGE=1`).
- Sem assinatura da Apple, notarização, atualização automática, `.dmg` ou instalador.
- Só macOS, na arquitetura desta máquina.
- Nenhum teste nem verificação abre o app com a pasta de dados real: sempre `TRAMA_HOME` e
  `--user-data-dir` temporários. O primeiro duplo clique de verdade é do Mateus.
- Commit local durante a execução; push e copiar para `/Applications` só com ok.

## Decisões deste plano

1. **Empacotador: `@electron/packager`.** Faz só o que a etapa pede: copia o Electron, troca nome,
   ícone e `Info.plist`. Alternativas: `electron-builder` (traz `.dmg`, assinatura e atualização,
   que estão fora) e montar o `.app` à mão com `plutil` e `codesign` (ensina o que é um `.app`,
   mas renomear os processos auxiliares do Electron é frágil).
2. **O núcleo vai como um arquivo só**, gerado pelo `vite build --ssr` que já existe no projeto.
   Assim o app não leva `node_modules` (o `pnpm` os guarda como links, e copiar isso é fonte de
   erro) nem depende de o Node do Electron aceitar TypeScript.
3. **O núcleo roda no binário do próprio app**, com `ELECTRON_RUN_AS_NODE=1`. Em `pnpm dev` e
   `pnpm start` nada muda: continua `node src/api/main.ts`.
4. **Mesma distância até a raiz.** O arquivo do núcleo fica em `dist/core/main.mjs`; dois níveis
   acima estão `config/` e `mcp-servers/`, como hoje a partir de `src/api/`. Sem variável nova
   para dizer onde está o catálogo MCP: uma variável dessas seria outro jeito de trocar o comando.
5. **`node` no catálogo MCP significa "o Node em que o núcleo está rodando".** O comando continua
   vindo do arquivo; só a palavra `node` é trocada por `process.execPath` (com
   `ELECTRON_RUN_AS_NODE=1` quando o núcleo roda dentro do Electron).
6. **`PATH` dos engines: lista fixa de pastas**, acrescentada ao fim do `PATH` quando o app está
   empacotado: `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin`.
   Alternativa descartada: perguntar o `PATH` ao shell de login, que roda os arquivos de
   configuração do shell a cada abertura e pode demorar ou imprimir lixo. Custo: um `claude`
   instalado em outro lugar (via `nvm`, por exemplo) aparece como "não instalado" no painel.
7. **Log em arquivo.** A casca grava o stderr do núcleo em `<userData>/logs/core.log`, cortado em
   1 MB. A caixa de erro diz o caminho. O núcleo escreve uma linha por engine ao partir
   (`engine claude: installed, logged in` ou o motivo). Fecha o menor da revisão da etapa 11
   (aviso de pasta movida invisível).
8. **Sem asar.** O núcleo sobe processos a partir de arquivos do app (`mcp-servers/notes.mjs`) e
   passa pastas a eles (`config/notes-sample`); dentro de um arquivo asar isso não é caminho real.
9. **Ícone:** o buraco negro em prata da etapa 12, num SVG próprio (`desktop/icon.svg`: fundo
   preto de cantos arredondados, o buraco negro no centro), convertido em `.icns` por um script
   com `sips` e `iconutil`, que já vêm no macOS. O `.icns` gerado é commitado; trocar o SVG e
   rodar o script muda o ícone.
10. **O app e `pnpm start` usam a mesma trava de instância única** (mesma pasta de preferências):
    com um aberto, o outro só traz a janela para a frente. Fica assim.

## A medir antes de escrever código

1. **Núcleo em arquivo único:** `vite build --ssr src/api/main.ts` gera um arquivo que parte com
   `ELECTRON_RUN_AS_NODE=1 electron dist/core/main.mjs` e responde em `/health`?
   Se não: empacotar com `esbuild` (dependência nova) ou levar `src/` e `node_modules`.
2. **Empacotador sem rede:** o `@electron/packager` usa o zip do Electron que já está no cache
   local? O `.app` resultante abre nesta máquina sem assinar à mão? Um processo filho com
   `ELECTRON_RUN_AS_NODE=1` aparece no Dock?
   Se pedir assinatura: `codesign --force --deep -s -` (assinatura local, sem conta da Apple).
3. **Ambiente de um app aberto por `open`:** qual `PATH` e `HOME` ele recebe; `open --env
   TRAMA_HOME=<pasta>` e `--args --user-data-dir=<pasta>` isolam mesmo?
   Se não isolarem: o teste do pacote chama o binário direto (`Trama.app/Contents/MacOS/Trama`).
4. **O `claude` instalado:** é binário ou script que precisa de `node`? Roda `--version` com
   `PATH=/usr/bin:/bin` mais a pasta dele?

Resultados entram neste plano em "Medido".

## Medido (2026-12-12, Electron 45.6.2, macOS arm64)

1. **Núcleo em arquivo único: funciona.** `vite build --ssr` com `ssr.noExternal: true` gera um
   `main.mjs` de 1 MB sem import de pacote. Partiu com `ELECTRON_RUN_AS_NODE=1` no binário do
   Electron (Node 24.23), de uma pasta com espaço no nome, e respondeu `/bots` e `/mcp-servers`.
2. **Empacotador: funciona sem passo extra.** `@electron/packager` 20.3.1 montou o `.app` e ele
   abriu. A assinatura que sai é a do linker (`adhoc, linker-signed`) e `codesign --verify` reclama
   dos recursos; o script de pacote refaz a assinatura local (`codesign --force --deep -s -`) para
   o `.app` ficar coerente. O filho com `ELECTRON_RUN_AS_NODE=1` não apareceu como app na lista
   do sistema.
3. **`open`:** `--env TRAMA_HOME=<pasta>` e `--args --user-data-dir=<pasta>` isolam (conferido
   pelo que o app leu). Mas `open` chamado de um terminal repassa o `PATH` do terminal: não serve
   para imitar o Finder. O teste do pacote chama o binário direto com `PATH=/usr/bin:/bin`.
4. **`claude`:** binário Mach-O arm64 em `~/.local/bin` (link para `~/.local/share/claude/versions/`).
   Roda `--version` com `PATH=/usr/bin:/bin` mais a pasta dele: não precisa de `node`.
5. **`mcp-servers/notes.mjs`** só importa módulos do próprio Node: vai no app como está.

## Review Focus

1. `claude` fora da lista de pastas: o painel de engines diz "não instalado" com o motivo, o app
   abre e os bots de mentira funcionam. Nunca uma janela em branco.
2. O núcleo morre ou não parte: a caixa de erro aparece, diz onde está o log, e não sobra processo.
3. `ELECTRON_RUN_AS_NODE` não vaza para o `claude` nem para um servidor MCP cujo comando não é
   `node`: um filho que fosse ele mesmo um app Electron abriria como Node.
4. O log não cresce sem limite e nunca contém o token da janela nem um token de turno.
5. A pasta montada para o pacote não leva `tests/`, `docs/`, `src/`, `node_modules/`, `.git` nem
   arquivo de dados; o teste lista exatamente o que entra.
6. Abrir o app duas vezes: a segunda só traz a janela; não há dois núcleos na mesma pasta de dados.
7. Caminho do app com espaço (`~/Applications/Meus Apps/Trama.app`): núcleo e servidor de notas
   partem.

---

### Tarefa 1: medir e gerar o núcleo em arquivo único

**Arquivos:** `vite.core.config.ts` (novo), `package.json` (script `build:core`),
`tests/api/core-bundle.test.ts` (novo).

**Produz:** `pnpm build:core` → `dist/core/main.mjs`.

- [ ] **1.1 Medir** os quatro itens (sandbox desligado) e anotar em "Medido".
- [ ] **1.2 Teste que falha:** gera o arquivo em pasta temporária com a disposição do app
  (`<tmp>/dist/core/main.mjs`, `<tmp>/config`, `<tmp>/mcp-servers`), parte com `node` e
  `TRAMA_HOME` temporário, e espera: linha `TRAMA_LISTENING`; `GET /bots` devolve só o Tars (o
  `config/default-bots.json` da pasta montada); `GET /mcp-servers` devolve `notes`; com
  `TRAMA_DEFAULT_BOTS` no arquivo de bots de teste, uma mensagem ao Farelo (engine de mentira)
  termina em `turn.completed`. Segundo caso: a mesma pasta dentro de um caminho com espaço.
- [ ] **1.3 Implementar** a configuração e o script → verde. `pnpm test && pnpm typecheck`.
- [ ] **1.4 Commit:** `build: bundle the core into one file`

### Tarefa 2: rodar sem terminal

**Arquivos:** `desktop/runtime.mjs` (novo), `desktop/main.mjs`, `src/registry/mcp-catalog.ts`,
`src/gateway/connectors.ts`, `src/api/main.ts`; testes `tests/desktop/runtime.test.ts` (novo),
`tests/registry/mcp-catalog.test.ts`, `tests/gateway/connectors.test.ts`, `tests/api/main.test.ts`.

**Produz:**
- `coreCommand(options: { packaged: boolean; execPath: string; root: string }): { command: string; args: string[]; env: Record<string, string> }`
- `enginePath(path: string | undefined, home: string): string`
- `appendLog(file: string, chunk: string, maxBytes?: number): void` (padrão 1 MB; ao passar, guarda a metade final)
- em `mcp-catalog.ts`: `resolveRuntime(command: string, runtime: { execPath: string; electron: boolean }): { command: string; env: Record<string, string> }`

- [ ] **2.1 Testes que falham:**
  - `coreCommand`: empacotado → o `execPath`, `[<root>/dist/core/main.mjs]`, `ELECTRON_RUN_AS_NODE=1`; não empacotado → `node`, `[<root>/src/api/main.ts]`, sem variável.
  - `enginePath`: acrescenta as quatro pastas ao fim, sem repetir as que já estão; `PATH` vazio ou ausente vira só as quatro.
  - `appendLog`: cria a pasta; passado o limite o arquivo fica menor que o limite e termina com o trecho novo.
  - `resolveRuntime`: `node` vira o `execPath` (com `ELECTRON_RUN_AS_NODE=1` só quando `electron`); qualquer outro comando volta igual e sem variável.
  - conectores: o servidor de notas sobe com o `execPath` do teste no lugar de `node`.
  - núcleo real: partindo com `ELECTRON_RUN_AS_NODE=1` no ambiente, o processo do engine (CLI de mentira que imprime o próprio ambiente) não recebe essa variável; o stderr tem uma linha `engine claude:` e nenhuma ocorrência do token.
- [ ] **2.2 Implementar.** A casca usa `coreCommand(app.isPackaged)`, passa `PATH: enginePath(...)`
  quando empacotada, grava o stderr com `appendLog` e põe o caminho do log nas duas caixas de erro.
  O núcleo apaga `ELECTRON_RUN_AS_NODE` do próprio ambiente depois de ler e escreve a linha de
  cada engine sem atrasar o `TRAMA_LISTENING`.
- [ ] **2.3** `pnpm test && pnpm typecheck && pnpm build:web` verde; `pnpm start` ainda abre (app real em pasta isolada).
- [ ] **2.4 Commit:** `feat: run without a terminal: own runtime, engine path, log file`

### Tarefa 3: ícone e pacote

**Arquivos:** `desktop/icon.svg`, `desktop/icon.icns`, `scripts/make-icon.ts`,
`scripts/package-app.ts`, `src/package/stage.ts` (novo), `package.json` (scripts `icon`,
`package`; `productName: "Trama"`); testes `tests/package/stage.test.ts`,
`tests/package/app.package.test.ts` (opt-in).

**Produz:** `stageFiles(root: string): Promise<string[]>` (caminhos relativos do que entra no app)
e `pnpm package` → `out/Trama-darwin-<arch>/Trama.app`.

- [ ] **3.1 Teste que falha (`stage`)**: a lista é exatamente `package.json` (reduzido a `name`,
  `productName`, `version`, `type`, `main`), `desktop/main.mjs`, `desktop/preload.cjs`,
  `desktop/runtime.mjs`, `dist/web/**`, `dist/core/main.mjs`, `config/**`, `mcp-servers/**`.
  Nada que comece por `src/`, `tests/`, `docs/`, `node_modules/`, `scripts/` ou `.`.
- [ ] **3.2 Ícone:** escrever o SVG; `pnpm icon` o desenha em 1024 px numa janela invisível do
  Electron e gera o `.icns` com `sips` e `iconutil`.
- [ ] **3.3 `scripts/package-app.ts`:** `build:web`, `build:core`, copia `stageFiles` para
  `out/stage`, chama o empacotador (`asar: false`, `appBundleId: dev.trama.app`, ícone, sem
  assinatura da Apple) e imprime o caminho do `.app`.
- [ ] **3.4 Teste opt-in (`TRAMA_PACKAGE=1`)**: empacota; abre o binário do app com ambiente
  mínimo (`PATH=/usr/bin:/bin`, `HOME` real, `TRAMA_HOME` e `--user-data-dir` temporários);
  espera `bots.json` na pasta temporária e, em `logs/core.log`, a linha de escuta e
  `engine claude: installed`; encerra com SIGTERM e confere que não sobrou processo do app.
  Segundo caso: o `.app` copiado para uma pasta com espaço no nome.
- [ ] **3.5** `pnpm test && pnpm typecheck`; `TRAMA_PACKAGE=1 pnpm test tests/package/app.package.test.ts`.
- [ ] **3.6 Commit:** `feat: package the app as Trama.app`

### Tarefa 4: docs, verificação e revisão

- [ ] **4.1 Docs:** README (seção "Instalar no Mac": `pnpm package`, onde o `.app` sai, onde fica
  o log, o que fazer se o `claude` aparecer como não instalado), `CLAUDE.md` (comandos e
  armadilhas medidas), nota na spec.
- [ ] **4.2 Verificação com `open`**, como o Finder faz, em pasta isolada: o app abre, o ícone
  aparece no Dock, fechar a janela encerra tudo, abrir duas vezes não cria dois núcleos.
- [ ] **4.3 Revisão independente** com o Review Focus; críticos e importantes corrigidos com
  teste que falha antes; menores listados.
- [ ] **4.4 Commit:** `docs: how to build and install the app`

### Tarefa 5: instalar de verdade (só com ok do Mateus)

- [ ] **5.1** Copiar `Trama.app` para `/Applications` (ou `~/Applications`).
- [ ] **5.2** O Mateus fecha o app antigo, abre o Trama com duplo clique e manda uma mensagem a
  um bot no `claude` real. É aqui que a pasta `~/.cookies-bot` é movida, se ainda não foi.
- [ ] **5.3** Obsidian e quadro: registrar a etapa.

## Decisões tomadas na execução

- **`resolveRuntime` ficou dentro de `loadMcpCatalog`**, que ganhou um terceiro parâmetro (`runtime`). O pool de conectores não mudou: ele já roda o que o catálogo entrega.
- **O sinal de "estou dentro do Electron" é a própria variável** `ELECTRON_RUN_AS_NODE=1` no ambiente do núcleo, lida uma vez e apagada. Não uso `process.versions.electron`: assim o teste com o núcleo real roda em `node` comum.
- **O log é gravado também fora do pacote** (`pnpm start`), na pasta de preferências daquela execução. Um caminho só para os dois modos.
- **`desktop/icon.icns` entra no app** (lista fechada) e **`desktop/runtime.d.mts`** dá os tipos de `runtime.mjs` aos testes; o `.mjs` continua JavaScript puro porque o Electron o carrega como está.
- **Assinatura local depois de empacotar** (`codesign --force --deep -s -`): sem ela `codesign --verify` reclama dos arquivos acrescentados.
- **`pnpm icon` é um script do Electron** (`scripts/make-icon.mjs`), não `.ts`: quem desenha o SVG é uma janela invisível.

## Conferido no app real (pasta isolada)

`pnpm package` → `out/Trama-darwin-arm64/Trama.app`, 21 arquivos montados. Aberto com `open` e `PATH=/usr/bin:/bin`: um só app "Trama" na lista do sistema (o núcleo não aparece como app), log com `engine claude: installed, logged in`, `bots.json` só com o Tars. Segunda abertura no mesmo perfil sai sozinha; continua um núcleo só. SIGTERM encerra tudo: nenhum processo sobrando. Teste opt-in: 4 de 4, incluindo o app copiado para pasta com espaço no nome. Não conferido por mim: fechar a janela com o mouse (o comportamento é o mesmo `window-all-closed` de antes) e o duplo clique no Finder, que é do Mateus.

## Fora desta etapa

- Assinatura, notarização, `.dmg`, atualização automática, outras plataformas.
- Tela para escolher onde está o `claude`.
- Segundo engine (etapa 5) e os menores das revisões anteriores, salvo o do aviso invisível.

## Revisão independente

Sem críticos nem importantes. Quatro menores corrigidos mesmo assim, por serem baratos e visíveis:
- núcleo que morria antes de escutar abria duas caixas de erro, a primeira com a mensagem errada ("o Trama parou"); agora só a de "não conseguiu iniciar";
- letra acentuada partida entre duas leituras do stderr saía quebrada no log e na caixa de erro;
- link simbólico dentro de uma pasta do app era deixado de fora em silêncio; agora `stageFiles` recusa e diz qual (teste antes);
- build que falhava deixava o `.app` da vez anterior com cara de atual; o script apaga o antigo antes de começar.

Menores que ficaram:
- o log, depois de cortado, pode começar no meio de uma linha;
- `reportEngines` consulta os engines fora do cache: `claude --version` e `auth status` rodam duas vezes na partida, e sair durante a consulta pode deixar o processo vivo até o prazo dele (5 s);
- apagar `ELECTRON_RUN_AS_NODE` só é seguro pela ordem: um módulo que copiasse o ambiente ao ser importado vazaria a variável;
- sem teste automático para: segunda abertura do app, caixa de erro quando o núcleo morre, token de turno no log, servidor MCP que não é `node` de ponta a ponta;
- o teste do pacote não sobe o servidor de notas, então o processo neto não entra na conferência de "nada sobrou";
- `desktop/icon.icns` e `config/example-team-rubric.json` vão no app sem uso em tempo de execução.
