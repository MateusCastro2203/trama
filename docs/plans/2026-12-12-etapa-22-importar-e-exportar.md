# Etapa 22: seção "Importar e exportar"

> Oitava etapa do roteiro `2026-12-12-configuracoes-em-secoes-roteiro.md`.

## O que entrou

- **Formato e regras** (`src/team/transfer.ts`): `exportOf`, `parseTransfer` (leitura estrita), `previewTransfer`, `importBots`.
  O arquivo é `{ format: "trama-export", version: 1, exportedAt, bots, connectors }`.
- **Rotas** (token da janela): `GET /export`, `POST /import/preview` (não muda nada), `POST /import/bots` (cria bots, um pedido por vez).
  Arquivo ilegível, de outro formato ou com mais de 2 MB: `invalid_import`.
- **Seção** (`web/src/components/settings/Transfer.tsx`): Exportar; escolher arquivo; prévia com os conectores e os bots do arquivo;
  "Adicionar…" por conector; "Importar N bots"; resumo do que aconteceu.

## Decisões

| Decisão | Por quê |
|---|---|
| O arquivo não leva conversas, valores de variáveis de conector, nem o perfil | Conversa é histórico pessoal; valor de variável costuma ser segredo (a página nunca os recebe, então nem teria como exportar); o perfil é da pessoa, não dos bots. Dos conectores vão só os nomes das variáveis. |
| Importar nunca adiciona conector | Adicionar um conector torna um comando executável. Continua valendo a regra do projeto: cada um passa pela caixa nativa da casca, com o comando exato, pedido pela pessoa. A rota de importação só cria bots. |
| A pessoa digita de novo os valores das variáveis, na hora de adicionar | Não estão no arquivo. O campo é de senha e o valor aparece na caixa nativa antes de ser guardado, como em qualquer conector. |
| Bot com nome que já existe aqui fica como está | Importar não sobrescreve nada. |
| Conector ausente sai do bot (com as marcas de aprovação dele) e é avisado; modelo ausente vira Automático e é avisado | O registro recusa bot com conector ou modelo desconhecido. Melhor trazer o bot e dizer o que faltou do que recusar o arquivo inteiro. A prévia avisa antes. |
| Se um bot recebe outro id aqui, os bots que vieram com ele têm o id trocado nas instruções (entre crases) | Bots se citam pelo id para delegar; sem isso um time importado delegaria para ninguém. Bots que já existiam não são tocados. |
| Leitura estrita: campo desconhecido recusa o arquivo | Um arquivo de versão futura, ou mexido à mão, não é importado pela metade. |
| Salvar e abrir arquivo usam o que o navegador da janela já faz (download e seletor de arquivo) | Nenhum pedido novo à casca, nenhum caminho passando pela página. |

## Verificação

- `pnpm test`: 1588 passam, 22 pulados. `pnpm typecheck` limpo. `pnpm build:web` ok.
- No app real, isolado: Exportar gravou `trama-export-2026-12-12.json` com o Tars. Importar um arquivo de teste mostrou a prévia certa;
  "Adicionar…" abriu a caixa nativa (substituída no roteiro) com comando, argumentos e a variável digitada, e gravou o conector em modo 600;
  "Importar 2 bots" criou os dois, deixou o Tars como estava, tirou o conector que não existia e trocou o modelo ausente por Automático.

## Ressalvas

- **Os testes das três rotas foram escritos junto com o código**, não antes: não os vi falhar. Os demais (formato, importação, seção) foram vistos falhar.
- A caixa nativa foi respondida pelo roteiro; a caixa de "salvar como" do sistema também não apareceu (o download foi mandado para a pasta de teste).
- Grupos de conversa não são exportados.
- Um bot que cita outro pelo id fora de crases não tem o id trocado.
- Importar duas vezes o mesmo arquivo não duplica (os nomes já existem), mas também não atualiza.
- Sem revisão por outro agente.
