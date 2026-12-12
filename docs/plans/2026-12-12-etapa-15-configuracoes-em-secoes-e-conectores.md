# Etapa 15: Configurações em seções e conectores refeitos

> Primeira etapa do roteiro `2026-12-12-configuracoes-em-secoes-roteiro.md`.
> Esboço aprovado pelo Mateus em 2026-12-12: `docs/mockups/2026-12-12-configuracoes.html`,
> com o pedido de não ficar muito parecido com o app de referência.

## O que entrou

- **Moldura** (`web/src/components/settings/Settings.tsx`): lista de seções à esquerda, seção ao lado.
  Uma seção nova é um nome em `SECTIONS` e um ramo. Hoje: **Conectores** e **Privacidade e sobre** (só texto).
- **Lista de conectores** (`Connectors.tsx`): cada conector é checado sozinho ao abrir a seção
  (funcionando, quantas ferramentas, quais bots usam). "Bots…" liga e desliga o conector em vários bots de uma vez.
- **Adicionar em três passos** (`ConnectorAdd.tsx`): informar, confirmar na caixa do sistema, escolher os bots.
  Três jeitos de informar: colar a linha de comando, colar o JSON `mcpServers`, ou campo a campo.
  Variáveis em linhas de nome e valor. O nome é sugerido a partir do comando.
- **Leitura do que foi colado** (`web/src/connector-input.ts`): `parseCommandLine`, `parseMcpJson`, `suggestName`.

## Decisões

| Decisão | Por quê |
|---|---|
| A linha colada não imita um shell: `\|`, `;`, `&`, `>`, `$VAR`, `~`, `*` são recusados com explicação | O núcleo roda o programa direto, sem shell. Aceitar e ignorar faria rodar algo diferente do que a pessoa leu. |
| A separação acontece na página, antes da caixa | A garantia da etapa 14 não muda: a caixa mostra o resultado e o resultado é o que roda. |
| Servidor remoto (por URL) no JSON é recusado com o motivo | O Trama só cadastra conectores por comando. |
| Ligar um conector num bot usa `PUT /bots/:id` com o bot inteiro (`bots.ts`) | Nenhuma rota nova no núcleo. Desligar tira também as marcas "pedir antes" das ferramentas do conector. |
| Sem grupos, sem busca, sem ícones na lista de seções | Pedido do Mateus: não ficar parecido com a referência. Com duas seções, sobraria enfeite. |
| "Privacidade e sobre" já entra, sem versão | Dá à moldura uma segunda seção real. A versão do app fica para a etapa 23. |

## Verificação

- `pnpm test`: 1385 passam, 22 pulados. `pnpm typecheck` limpo. `pnpm build:web` ok.
- No app real, isolado (`TRAMA_HOME` e `--user-data-dir` temporários, caixa trocada por resposta do roteiro):
  colar linha com variável → nome sugerido `notes-2` → "não" na caixa diz "Você cancelou" → "sim" →
  "adicionado e funcionando · 2 ferramentas" → Tars escolhido → lista mostra "usado por Tars" e o bot ficou com `notes-2`.

## Ressalvas

- Os testes da tela (`tests/web/Settings.test.tsx`) foram escritos depois dos componentes, não antes.
  Os de `connector-input` foram escritos junto com o código. Nenhum dos dois foi visto falhar primeiro.
- Sem revisão por outro agente nesta etapa.
- Trocar de bots com um deles respondendo: o bot é nomeado na mensagem, mas o caso real não foi exercitado.
- Em modo linha ou JSON, colar de novo substitui as variáveis já digitadas.
- A caixa nativa de verdade continua sem ter sido vista por mim.
