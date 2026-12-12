# Etapa 12: a nova cara do Trama

> **Para quem executa:** usar superpowers:executing-plans, tarefa por tarefa. Passos com `- [ ]`.

**Objetivo:** a janela ganha identidade própria: escura, em preto, cinza e prata, com um buraco
negro como marca, avatares de corpos celestes e uma lista lateral que mostra a última frase e a
hora de cada conversa. De fábrica vem um bot só, o Tars.

**Referência visual aprovada:** `docs/mockups/2026-12-12-interface-trama.html` (cinco telas). O
esboço manda na aparência; este plano diz o que muda no código.

**Como:** quase tudo é CSS e marcação nova nos componentes que já existem, mantendo as classes e
os papéis de acessibilidade que os testes usam. O núcleo muda em três pontos pequenos: o bot ganha
um campo `avatar`, o estado dobrado da conversa ganha a hora do último evento, e a lista de bots de
fábrica passa a ter só o Tars.

**Spec:** `docs/specs/2026-12-10-bots-plataforma-design.md` (ganha uma nota).

## Restrições globais

- Identificadores em inglês; texto de tela em pt e en; docs em português.
- A janela continua sem lógica de agente: mostra o que os eventos contam.
- Nenhuma imagem de terceiros: buraco negro e avatares são SVG desenhados aqui. Nada do filme.
- Sem fonte baixada da rede: o app roda offline; fica a fonte do sistema.
- Teste primeiro. Commit local; push só com ok.

## Decisões

1. **Só tema escuro.** O tema claro sai. As referências são todas escuras.
2. **Prata em tudo:** buraco negro, Tars e a cor de destaque. Cor só nos avatares dos outros bots
   e nos estados (verde de concluído, vermelho de erro).
3. **`avatar` é opcional no bot.** Oito valores: `ringed`, `moon`, `ocean`, `sun`, `ice`, `rust`,
   `comet`, `pulsar`. Bot sem o campo (todo `bots.json` que já existe) recebe um pelo id, sempre o
   mesmo. O editor deixa trocar.
4. **Só o Tars de fábrica** (`claude`, modelo automático, avatar `ringed`), com instruções
   próprias: nada do personagem do filme além do nome. Quem já tem `bots.json` mantém os seus bots;
   para ter o Tars, renomeia um no editor.
5. **Os bots de mentira saem da lista de fábrica** e ficam só nos testes: `TRAMA_DEFAULT_BOTS`
   aponta para um arquivo de bots iniciais (os testes usam `tests/fixtures/default-bots.json`, com
   os cinco de antes). O engine `fake` continua na lista de engines do editor.
6. **Sem busca e sem "não lida".** O esboço desenhou as duas; nenhuma existe no app e as duas são
   função nova (a "não lida" pede guardar o que já foi visto). Ficam fora.
7. **A hora vem do último evento da conversa** (`ThreadState.lastAt`), não de um relógio da janela.
8. **O editor continua no lugar da conversa**, agora em cartões. Janela sobreposta fica para depois.

## Review Focus

1. `bots.json` antigo, sem `avatar`: abre, e cada bot tem sempre o mesmo avatar entre aberturas.
2. `avatar` desconhecido no corpo da API: recusado com `invalid_bot` e o campo; nunca gravado.
3. Conversa sem mensagem: a lista não mostra hora nem frase vazia; conversa só com turno em
   andamento e sem texto mostra "Respondendo".
4. Frase longa, com quebras de linha ou só espaços: uma linha, cortada com reticências.
5. Contraste: texto secundário sobre as superfícies escuras continua legível; estado nunca é dito
   só por cor (as palavras de `tool-status` continuam).
6. `prefers-reduced-motion`: o anel de "respondendo" não gira.
7. Janela estreita (520 px, o mínimo da casca): nada some nem se sobrepõe.
8. Cartão de aprovação: os dois botões continuam sem foco inicial e travados nos primeiros 600 ms.

---

### Tarefa 1: núcleo (avatar, hora, Tars)

**Arquivos:** `src/registry/avatars.ts` (novo), `src/registry/registry.ts`, `src/api/server.ts`,
`src/api/main.ts`, `src/core/fold.ts`, `config/default-bots.json`, `tests/fixtures/default-bots.json` (novo).

**Produz:** `AVATARS`, `type Avatar`, `avatarOf(bot: { id: string; avatar?: Avatar }): Avatar`;
`BotConfig.avatar?: Avatar`; `ThreadState.lastAt: string | null`.

- [ ] **1.1 Testes que falham:** `avatarOf` (o campo vence; sem campo, o mesmo id dá sempre o mesmo
  e ids diferentes cobrem os oito); registry (cria e edita com avatar, recusa valor desconhecido
  com campo `avatar`, lê arquivo sem o campo, editar sem mandar o campo o apaga); API (`POST /bots`
  com `avatar`; valor errado → 400 `invalid_bot`, `field: avatar`); fold (`lastAt` é a hora do
  último evento aplicado; evento ignorado não muda); núcleo real sem `TRAMA_DEFAULT_BOTS` nasce só
  com o Tars; com a variável, com os bots do arquivo.
- [ ] **1.2 Implementar** e apontar os testes do núcleo real para o arquivo de bots de teste.
- [ ] **1.3** `pnpm test && pnpm typecheck`. **Commit:** `feat: bot avatar, last activity of a thread, Tars as the only default bot`

### Tarefa 2: a janela

**Arquivos:** `web/src/styles.css`, `web/src/components/{Avatar,BlackHole}.tsx` (novos),
`Sidebar.tsx`, `Thread.tsx`, `Composer.tsx`, `BotEditor.tsx`, `ThreadEditor.tsx`, `App.tsx`,
`web/src/preview.ts` (novo), `web/src/i18n/{pt,en}.ts`; testes em `tests/web/`.

**Produz:** `<Avatar kind size? />`, `<BlackHole />`, `<Mark />`,
`previewOf(thread: ThreadState, nameOf: (botId: string | null) => string, t): { text: string; at: string | null } | null`,
`shortTime(iso: string, now: Date, lang): string` (hoje → `09:15`; ontem → "ontem"; até 6 dias →
dia da semana; antes → `12/12`).

- [ ] **2.1 Testes que falham:** `previewOf` e `shortTime` (casos do Review Focus 3 e 4);
  Sidebar mostra avatar, frase e hora, e o buraco negro no topo; Thread assina com avatar em
  conversa de grupo e mostra o anel no lugar do cursor; tela sem conversa escolhida mostra o
  buraco negro; BotEditor tem o grupo "Avatar" com oito opções e manda a escolhida.
- [ ] **2.2 Implementar** seguindo o esboço. Classes e papéis existentes ficam.
- [ ] **2.3** `pnpm test && pnpm typecheck && pnpm build:web`. **Commit:** `feat: the new look of the window`

### Tarefa 3: app real, docs e revisão

- [ ] **3.1 App real** em pasta isolada: imagens das telas conferidas contra o esboço, em 1100 px
  e em 520 px; um turno no engine de mentira; sem processo sobrando.
- [ ] **3.2 Docs:** README, `CLAUDE.md`, nota na spec.
- [ ] **3.3 Revisão independente** com o Review Focus; correções com teste antes.
- [ ] **3.4 Commit:** `docs: the new look and the single default bot`

## Fora desta etapa

- Busca, "não lida", editor em janela sobreposta, tema claro.
- Ícone do app e pacote (etapa 13).

## Decisões tomadas na execução

- **O gigante com anéis nunca é sorteado.** No app real, um bot sem avatar caiu no mesmo desenho do Tars. O sorteio pelo id usa só os outros sete; o gigante só aparece quando é escolhido.
- **O esboço mostrava os botões "+" ao lado dos títulos da lista.** Ficaram os botões de texto que já existiam ("+ Novo bot"), com estilo novo: mesmos nomes acessíveis, nenhum teste muda.
- **Editor em cartões só por CSS.** Os grupos (`fieldset`) viraram cartões e as caixas de marcar viraram chaves, sem mudar a marcação: continuam caixas de marcar para teclado e leitor de tela.
- **Ordem dos botões de aprovação:** Negar, Aprovar, à direita, como antes. O esboço punha Aprovar primeiro; isso deixaria a ordem na tela diferente da ordem do teclado.
- **Arquivo de bots iniciais é conferido pelo mesmo formato do `bots.json`** antes de qualquer gravação (achado da revisão).

## Conferido no app real

Pasta isolada, engine de mentira. Telas em 1100 px e 520 px: conversa, conversa vazia, editor de bot (topo e fim), editor de conversa. Dois turnos enviados; a lista mostrou a última frase e a hora. Com 10 bots e janela de 560 px de altura, a seção "Conversas" continua visível (88 px) e o rodapé dentro da janela. Sem processo sobrando.

## Revisão independente

Sem críticos. Dois importantes, corrigidos com teste antes ou conferidos no app:
- a seção "Conversas" podia ficar com altura zero quando a lista de bots enchia a coluna (CSS; conferido no app real);
- a frase da lista mostrava o turno de um bot ajudante em vez da resposta do bot chamado (`previewOf` agora pula turnos filhos).

Menores que ficaram para depois:
- a hora na lista não muda sozinha à meia-noite (só no próximo evento);
- contraste de `--faint` em texto de 12,5 px sobre o item selecionado (~3,8:1) e do texto de exemplo do campo de mensagem (~4,2:1); anel de foco do campo de mensagem é fraco;
- "Você" some também para leitor de tela nas mensagens da pessoa;
- seletor de avatar sem setas do teclado (oito paradas de Tab) e sem como voltar a "nenhum";
- sem teste para `PUT` com avatar desconhecido; um teste de hora usa o relógio real e pode falhar à meia-noite;
- `lastAt` é a hora do último evento aplicado, não a maior: histórico aplicado depois de um evento novo o faz voltar.
