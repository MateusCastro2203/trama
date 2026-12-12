# Etapa 14: conectores (servidores MCP) cadastrados pela janela

> **Para quem executa:** usar superpowers:executing-plans, tarefa por tarefa.

**Objetivo:** uma tela de Configurações onde o Mateus vê os conectores, testa cada um, adiciona um
novo (nome, comando, argumentos, variáveis) e remove os que ele mesmo adicionou.

**O risco:** um servidor MCP é um comando que roda nesta máquina. Até aqui a regra era "o comando
só vem de `config/mcp-servers.json`". A regra nova, escolhida pelo Mateus (opção 1):

> **Nenhum comando entra no catálogo sem uma confirmação feita fora da página.**

**Como:** a página não consegue cadastrar sozinha. Ela pede à casca (IPC); a casca mostra uma caixa
do sistema com o comando exato; com o ok, a casca chama o núcleo com um **segredo que a página
nunca recebe** (`TRAMA_SHELL_TOKEN`, um por abertura). O token da janela, sozinho, recebe 403.

```
formulário (página) ──IPC──▶ casca: caixa nativa "Adicionar este comando?"
                                   │ ok
                                   ▼
                             POST /mcp-servers  (Bearer <segredo da casca>)
                                   ▼
                             núcleo valida, grava ~/.trama/mcp-servers.json, passa a oferecer
```

## Restrições globais

- Identificadores em inglês; texto de tela em pt e en; docs em português.
- Só conectores pessoais; nada corporativo. Login por assinatura; nunca chave de API do engine.
- O que a caixa nativa mostra é exatamente o que é gravado e executado: o núcleo não corta nem
  ajusta o comando, e caracteres invisíveis aparecem como código.
- Teste primeiro. Commit local; push só com ok.

## Decisões

1. **Dois catálogos:** o de fábrica (`config/mcp-servers.json`, no app) e o da pessoa
   (`<pasta de dados>/mcp-servers.json`, modo 0600). Nome de fábrica não pode ser reusado.
2. **Só servidor local por comando** (stdio), como hoje. Servidor remoto por URL fica fora.
3. **Sem editar:** para mudar um conector, remove e adiciona de novo (passa pela caixa de novo).
4. **Remover não pede caixa nativa:** remover não roda nada. Vale o token da janela, com confirmação
   na própria tela. Conector de fábrica não pode ser removido. Bots que usavam o conector removido
   ficam com o nome marcado como indisponível, como já acontece.
5. **Valores de variáveis nunca voltam para a página** depois de gravados: a tela mostra só os
   nomes. Podem conter segredo de um serviço pessoal.
6. **`node` como comando** continua significando "o Node do próprio app". Qualquer outro comando é
   procurado no `PATH` do núcleo; caminho de arquivo tem de ser absoluto.
7. **Limites:** 30 conectores da pessoa; até 20 argumentos e 10 variáveis; comando, argumentos e
   variáveis somam no máximo 1000 caracteres (cabem inteiros na caixa).
8. **Testar** é um botão: sobe o conector e lista as ferramentas, ou diz que não respondeu.
9. Sem a casca (página aberta fora do app) a tela lista e testa, mas não adiciona.

## Review Focus

1. O token da janela não cadastra: `POST /mcp-servers` com ele dá 403, com ou sem segredo configurado.
2. O segredo da casca não aparece na página, no log, nem em resposta da API.
3. A caixa mostra tudo: argumento com quebra de linha, caractere invisível ou de direção, variável.
4. Nome repetido (de fábrica ou da pessoa), nome inválido, comando vazio, limite: recusados antes da caixa.
5. Conector removido com processo vivo: o processo é encerrado.
6. `mcp-servers.json` da pessoa ilegível: é posto de lado (`.broken`), o app abre só com os de fábrica.
7. Conector que não sobe (comando inexistente): "Testar" diz que não respondeu; o app segue.

## Tarefas

1. **Núcleo:** `src/registry/user-mcp.ts` (`UserMcpServers`), catálogo vivo para registry, gateway
   e conectores, `Connectors.close(name)`, rotas `GET/POST/DELETE /mcp-servers` e
   `POST /mcp-servers/check`, `TRAMA_SHELL_TOKEN`. Commit: `feat: MCP servers added by the person, behind a shell-only secret`
2. **Casca:** `mcpConfirmText` em `desktop/runtime.mjs`, IPC `trama:add-mcp-server`, preload.
   Commit: `feat: the shell confirms a new MCP server in a native box`
3. **Janela:** `Settings.tsx`, botão na lista lateral, textos. Commit: `feat: settings screen for connectors`
4. **App real, docs (`CLAUDE.md`: regra nova), revisão independente.**

## Decisões tomadas na execução

- **O segredo da casca vai num cabeçalho próprio** (`X-Trama-Shell`), junto com o token da janela. O CORS não libera esse cabeçalho: uma página não consegue nem enviá-lo de outra origem.
- **O núcleo lê `TRAMA_SHELL_TOKEN` uma vez e apaga do próprio ambiente**; igual ao token da janela, o núcleo recusa subir.
- **Catálogo vivo:** um objeto só, alterado no lugar. Registry e gateway passaram a aceitar uma função/consulta em vez de uma lista fixa.
- **A casca reconstrói o que a página mandou** em valores simples (`normalizeMcpInput`) antes de mostrar: o texto mostrado e o enviado saem da mesma cópia.
- **Uma caixa por vez**; pedido com outra aberta responde `busy`. Só o quadro principal da página do app pode pedir.
- **Limite baixou de 4000 para 2000 e, na revisão, para 1000 caracteres** (comando + argumentos + variáveis): a caixa do sistema não rola.
- **Sem esboço em `docs/mockups`:** a tela reusa o formulário dos editores, sem visual novo. Se o Mateus quiser outro desenho, o esboço vem antes.
- **A caixa mostra o valor das variáveis** (a pessoa acabou de digitar e precisa conferir o que roda); depois de salvo a tela mostra só os nomes.

## Conferido no app real (pasta isolada)

Roteiro com `dialog.showMessageBox` trocado por uma resposta programada (a caixa nativa não dá para clicar de um teste): com "Cancelar", nada é adicionado; com "Adicionar", `minhas-notas` (`node` + `mcp-servers/notes.mjs`) aparece na lista, "Testar" lista `list_notes, read_note`, o editor de bot já oferece o conector, e "Remover" o tira. A página sozinha, com o token da janela (e também mandando o token no cabeçalho da casca), recebe 403. `window.trama` tem só `apiBase`, `token` e `addMcpServer`. Arquivo `mcp-servers.json` em modo 0600. **Não conferido por mim:** a caixa nativa de verdade na tela (texto conferido, aparência não).

## Revisão independente

Não achou caminho para quem só tem o token da janela cadastrar um comando ou trocar o que um nome roda. Três importantes, corrigidos com teste antes:
- **A caixa podia ficar mais alta que a tela** (50 argumentos + 50 variáveis = 108 linhas), escondendo um argumento. Limites agora: 20 argumentos, 10 variáveis, 1000 caracteres.
- **O caminho da casca não tinha teste automático.** Virou `createMcpAdder`, função pura: "não" não envia nada, recusa do núcleo não abre caixa, uma caixa por vez, o texto mostrado é o enviado, só o último pedido leva o segredo.
- **Dois testes não falhavam pelo que diziam.** O do limite usa agora o próprio limite (um a menos passa, um a mais não). O do segredo no ambiente do engine continua verdadeiro pelo comportamento, mas quem o garante é o filtro `TRAMA_` do driver; o `delete` no núcleo é uma segunda camada sem teste próprio.

Menores corrigidos junto: caminho relativo como comando é recusado (decisão 6 não era cumprida); `ELECTRON_RUN_AS_NODE` como variável é recusado (a caixa mostraria um valor que não roda); a caixa escreve como código muito mais caracteres invisíveis (formato, marcas combinantes, seletores de variação, tags, espaços que não são o comum); a descrição aparece na caixa e tem de ser uma linha; pausa de 2 s depois de um "não", para a página não reabrir a caixa em laço.

Menores que ficaram:
- `mcp-servers.json` sem permissão de leitura derruba o núcleo (deveria abrir só com os de fábrica); um segundo `.broken` sobrescreve o primeiro;
- o segredo da casca continua visível no ambiente inicial do processo do núcleo para outro processo do mesmo usuário (passar por stdin fecharia);
- resultado de "Testar" fica na tela se o conector for removido e outro de mesmo nome adicionado;
- o formulário não permite argumento vazio;
- bot que ainda cita um nome removido ganha as ferramentas de um conector novo com o mesmo nome, sem aviso na caixa;
- letras parecidas de outros alfabetos (homóglifos) não são marcadas na caixa;
- a recusa `forbidden` (quadro que não é o principal, URL que não é do app) fica em `main.mjs`, sem teste automático;
- a altura real da caixa nativa com o conteúdo máximo não foi medida na tela.

## Fora desta etapa

Servidor remoto por URL, editar conector, importar conectores de outro app, catálogo pronto de conectores.
