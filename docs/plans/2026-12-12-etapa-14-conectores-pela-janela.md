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
7. **Limites:** 30 conectores da pessoa; comando, argumentos e variáveis somam no máximo 2000
   caracteres (cabem inteiros na caixa).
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

## Fora desta etapa

Servidor remoto por URL, editar conector, importar conectores de outro app, catálogo pronto de conectores.
