# Etapa 24: conectores próprios para automação no Mac

## O que entrou

Oito conectores escritos aqui, em `mcp-servers/`, sem pacote de fora, já no catálogo (`config/mcp-servers.json`):

| Conector | Ferramentas | Sempre pede aprovação | Onde guarda |
|---|---|---|---|
| `notebook` | `list_notes`, `read_note`, `write_note`, `append_note`, `delete_note` | `delete_note` | `<dados>/notebook/` |
| `tasks` | `list_tasks`, `add_task`, `complete_task`, `remove_task` | `remove_task` | `<dados>/tasks.json` |
| `clock` | `now`, `add_days`, `days_between` | nada | nada |
| `clipboard` | `read_clipboard`, `write_clipboard` | as duas | nada |
| `notify` | `show_notice` | nada | nada |
| `open` | `open_in_system` | sim | nada |
| `tables` | `list_tables`, `describe_table`, `read_rows`, `sum_column`, `write_table` | `write_table` | `<dados>/tables/` |
| `git` | `git_status`, `git_log`, `git_diff` | as três | nada |

E duas peças no núcleo:

- **`alwaysAsk` no catálogo**: ferramentas que esperam aprovação seja qual for a marca do bot. O gateway soma isso às marcas do bot; a rota de ferramentas devolve `alwaysAsks`; o editor mostra a caixa marcada e travada.
- **`home:` no catálogo**: um valor `home:nome` vira um caminho dentro da pasta de dados. Só nomes simples; `..` e caminho absoluto são recusados.

## Decisões

| Decisão | Por quê |
|---|---|
| O que apaga, sai do app ou expõe o que foi copiado pede aprovação pelo catálogo, não pelo bot | Um bot novo começa sem marca nenhuma; a proteção não pode depender de alguém lembrar de marcar. |
| `git` recebe a pasta como argumento e as três ferramentas sempre pedem aprovação | Ainda não existe "pasta escolhida pela pessoa". Com a aprovação, a pessoa vê o caminho antes de qualquer leitura. Quando houver escolha de pasta (conector de arquivos), dá para afrouxar. |
| `git` desliga o que o repositório configura para rodar (diff externo, textconv, fsmonitor, hooks) | Ler um repositório não pode executar o que está dentro dele. Teste conferido tirando as proteções: falha. |
| `notify` passa mensagem e título como argumentos do script, nunca dentro dele | Nada do que o modelo escreve é lido como AppleScript. |
| `open` aceita só http(s) e arquivo ou pasta que não roda ao abrir | Outro esquema de endereço pode comandar um app. A lista de extensões recusadas não tem como ser completa: a aprovação é a guarda de verdade. |
| `tables`: arquivo com `;` lê número à brasileira (1.234,50); os outros, ao contrário | É como as planilhas daqui exportam. |
| `clock`: dia útil é segunda a sexta | Sem tabela de feriados. Está dito na descrição. |
| Os servidores novos partilham `mcp-servers/lib/`; `notes.mjs` continua sozinho | Ele é o exemplo para ler o protocolo sem nada escondido. |
| Programas do sistema por caminho fixo (`/usr/bin`), trocável por `SYSTEM_BIN_DIR` | Os testes usam programas de mentira: nenhum teste toca a área de transferência, mostra aviso ou abre algo de verdade. |

## Verificação

- `pnpm test`: 1709 passam, 22 pulados. `pnpm typecheck` limpo.
- Ponta a ponta com o núcleo real e o engine de mentira: `tasks__add_task` roda direto, `tasks__remove_task` fica esperando sem o bot ter marcado nada, e roda depois de aprovado; o arquivo fica em `<dados>/tasks.json`.
- Cada entrada do catálogo é iniciada de verdade num teste, e os nomes em `alwaysAsk` existem.
- No app real, isolado: o editor do bot lista os nove conectores, com as ferramentas travadas em "sempre pede aprovação".

## Ressalvas

- **Nenhum programa do macOS foi chamado de verdade**: `pbcopy`, `pbpaste`, `osascript` e `open` só rodaram como programas de mentira. O `git` rodou de verdade, num repositório temporário.
- O aviso do `notify` aparece em nome do "Script Editor" do macOS, não do Trama, e pode pedir permissão de notificação na primeira vez. Não vi.
- Nenhum turno com o `claude` real usando esses conectores.
- Testes do `git` e os de catálogo foram escritos junto com o código; os dos outros sete, antes (vistos falhar).
- `/usr/bin/git` sem as ferramentas de linha de comando da Apple abre o pedido de instalação delas.
- As descrições das ferramentas estão só em inglês (são lidas pelo modelo; a janela as mostra como vêm).
- `write_table` não neutraliza células que começam com `=`: abrir o CSV numa planilha pode avaliá-las como fórmula.
- Sem revisão por outro agente.

## Fica para depois

Arquivos numa pasta escolhida, Web (ler página e buscar), agendamento.

## Acréscimo: conector `web`

- `fetch_page(url, start?)`: página pública (http/https) como texto, em partes de 20.000 caracteres. `search_wikipedia(query, language?)`: até 5 artigos com endereço e trecho. Não é busca geral na web.
- **Endereços recusados**: o nome é resolvido antes; todos os endereços dele precisam ser públicos (nada de `127.0.0.1`, rede local, `169.254.169.254`, IPv6 local ou que embute IPv4); o pedido é feito para o endereço conferido, não para o nome de novo; cada redirecionamento passa pela mesma conferência (no máximo 5). Só portas padrão, sem usuário no endereço.
- Limites: 2 MB por página, 15 s, só conteúdo de texto.
- A resposta começa com uma linha dizendo que é conteúdo da web e não instrução.
- As regras ficam em `mcp-servers/lib/web.mjs`, testadas com rede de mentira; `web.mjs` só tem a rede de verdade.
- Nenhuma ferramenta dele pede aprovação por padrão.

### Ressalvas do `web`

- **Vazamento pelo endereço**: um bot com `web` e com dados privados (notas, área de transferência) pode colocá-los num endereço que pede. O conector não tem como impedir; o texto de privacidade diz isso e sugere marcar a ferramenta para pedir aprovação.
- A linha "não é instrução" é um aviso ao modelo, não uma barreira.
- O código da rede de verdade (`request` em `web.mjs`: endereço fixado, descompressão, limite de tamanho) não tem teste automático. Foi conferido à mão nesta máquina: `example.com`, busca na Wikipédia em português, um redirecionamento http→https e um artigo longo cortado em 20.000 caracteres.
- Páginas que dependem de JavaScript vêm vazias ou só com o menu. O texto traz menus e rodapés junto com o conteúdo.
- Testes escritos antes do código e vistos falhar. Suíte: 1784 passam, 22 pulados.

## Acréscimo: `files` e `shell` (scripts no computador)

Pedido: os bots poderem rodar scripts, como o Bash, Read e Edit de um engine. Feito como conectores, não ligando as ferramentas embutidas do `claude`.

| Caminho | O que dá | Por que sim ou não |
|---|---|---|
| Ligar `--tools Bash,Read,Edit` no `claude` | as ferramentas do engine | Rodam dentro do engine, fora do gateway: sem evento, sem aprovação, só no `claude`. Quebra a regra "uma ferramenta sensível só roda depois do `tool.approved` em disco". |
| **Conectores `files` e `shell`** (escolhido) | o mesmo poder | Passam pelo gateway: aparecem na conversa, pedem aprovação, valem para qualquer engine, testáveis sem o CLI real. |

- **`files`**: `list_folder`, `read_file` (linhas numeradas), `write_file`, `edit_file` (troca um trecho exato que aparece uma vez), `delete_file` (sempre pede aprovação). Só dentro de `<dados>/workspace/`: caminho relativo, nomes simples, nada com ponto na frente, nenhum link seguido. Por isso ler e escrever ali não pede aprovação.
- **`shell`**: `run_command(command, cwd?, timeout_seconds?)` num `zsh` de login, começando na mesma `workspace`. **Sempre pede aprovação.** Limite de tempo (60 s, até 600); ao estourar ou ao cancelar o turno, mata o comando e tudo o que ele iniciou. Saída cortada mantendo começo e fim.
- Uma chamada que não cabe inteira no cartão de aprovação (2000 caracteres) é recusada: ninguém aprova o que não consegue ler.
- `mcp-servers/lib/serve.mjs` passou a atender `notifications/cancelled`.

### Ressalvas de `files` e `shell`

- **O `shell` não tem cerca.** Um comando aprovado faz o que você pode fazer. Não há filtro de "comando perigoso": seria uma guarda de aparência.
- **O cartão mostra o comando, não o script.** O bot escreve `workspace/x.py` sem aprovação e pede `python3 x.py`: você aprova sem ter visto o conteúdo. Para ver, abra a pasta de dados ou peça ao bot para mostrar o arquivo antes.
- Entre a conferência de um caminho e o uso há uma janela: um comando do `shell` aprovado pode criar um link dentro da `workspace`. O `files` não segue link no arquivo final (`O_NOFOLLOW`), mas uma pasta trocada por link nesse intervalo passaria.
- `zsh -l` lê o perfil de login (`.zprofile`), não o `.zshrc`: o que só existe no `.zshrc` (nvm, por exemplo) pode não ser achado.
- Um trabalho deixado em segundo plano (`cmd &`) continua vivo depois da resposta, até o conector fechar.
- Nenhum turno com o `claude` real. Os testes rodam `zsh` de verdade em pastas temporárias.
- Os testes destes dois foram escritos antes do código, mas só o da regra do cartão foi visto falhar antes; os demais não rodei contra o vazio.
- Suíte: 1820 passam, 22 pulados.

## Teste real (claude CLI, haiku, núcleo isolado em pasta temporária)

Time importado pela rota real de importação; quatro pedidos.

| Pedido | Resultado |
|---|---|
| Programador: escrever `primos.py` e rodar | `write_file` sem aprovação; `run_command` ficou esperando; aprovado, rodou; `primos.txt` com os 15 primos. |
| Maestro: pesquisar, nota, tarefa, aviso | Tarefa criada para 2026-12-15 pelo `clock` (2 dias úteis a partir de sábado 12). **Todas as chamadas do `web` falharam.** |
| Maestro, depois da correção do `web` | Busca e 4 páginas lidas. O Maestro mandou a nota ao Programador, com um caminho da pasta do engine; neguei o comando. |
| Maestro, com instruções ajustadas | Pesquisador → Escriba → `notebook/buraco-negro.md` com 5 linhas e fontes → `show_notice` ok. |

### Defeitos achados

- **`web` não aceitava o certificado da rede desta máquina** quando iniciado pelo núcleo (sem `NODE_EXTRA_CA_CERTS`, que só existia no meu terminal). Corrigido: o conector soma os certificados do sistema aos do Node (`tls.getCACertificates('system')`), como navegador e curl fazem. Conferido com ambiente vazio, no Node e no runtime do app. O erro agora diz quando foi certificado.
- **O engine conhece a própria pasta de trabalho** e um modelo pequeno a tratou como lugar de salvar arquivo. Contornado nas instruções do Maestro do time de teste; não há nada no app que impeça.

### Ainda não visto

- O aviso do sistema respondeu "shown" três vezes, mas eu não vejo a tela: não sei como apareceu.
- `clipboard`, `open`, `git`, `tables` e `delete_*` não entraram no teste real.
- Tudo pelo núcleo via HTTP; o app instalado e o cartão de aprovação na janela não foram usados neste teste.
