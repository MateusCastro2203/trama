# Etapa 19: seção "Dados"

> Quinta etapa do roteiro `2026-12-12-configuracoes-em-secoes-roteiro.md`.

## O que entrou

- **O que há no disco** (`src/core/data.ts`): `summarizeData` conta as conversas e seus bytes e separa as que não têm mais dono
  (nem `dm-<bot>` de um bot que existe, nem grupo registrado). `removeOrphans` apaga só essas.
- **Store** (`src/core/store.ts`): `sizes()` e `remove(id)`. O apagar entra na mesma fila das escritas da conversa e só aceita id válido.
- **Rotas**: `GET /data` (pasta, tabela de modelos, contagens) e `DELETE /data/orphans`, ambas com o token da janela.
- **Casca** (`createRevealer` em `desktop/extras.mjs`, IPC `trama:reveal`): abre a pasta de dados ou mostra no Finder a tabela de modelos
  e o registro do núcleo.
- **Seção** (`web/src/components/settings/Data.tsx`): onde fica, quanto ocupa, conversas sem bot com "Apagar…" e confirmação.

## Decisões

| Decisão | Por quê |
|---|---|
| A página pede "abrir" por um de três nomes (`home`, `models`, `log`), nunca por caminho | Uma página com defeito não consegue mandar o sistema abrir outro lugar. A casca pergunta o caminho ao núcleo, ou usa o seu (registro). |
| Só se apaga conversa sem dono; não há "apagar tudo" nem apagar a conversa de um bot vivo | É o único apagar que não tira nada da tela. Apagar histórico de bot existente pede outra conversa (sessão do engine, janela aberta). |
| A posse é conferida de novo logo antes de cada arquivo sair | Um bot criado entre a listagem e o apagar fica com a sua conversa. |
| Apagar pede confirmação na página, não em caixa nativa | O risco é perder histórico próprio, não rodar um comando; o padrão é o mesmo de apagar um bot. |
| Tamanhos em unidades decimais (KB, MB) | É como o Finder mostra. |
| Arquivos na pasta `threads/` que não são conversa não são contados nem apagados | O apagar só alcança `<id>.ndjson` com id válido. |

## Verificação

- `pnpm test`: 1508 passam, 22 pulados. `pnpm typecheck` limpo. `pnpm build:web` ok. Testes escritos antes do código e vistos falhar.
- No app real, isolado, com duas conversas órfãs plantadas e um `notes.txt`: a seção mostrou "2 conversas"; os três botões pediram
  à casca a pasta, `models.yaml` e `logs/core.log` certos; `window.trama.reveal('/etc')` foi recusado; apagar removeu as duas e deixou `notes.txt`.

## Ressalvas

- **Nenhuma janela do Finder foi aberta de verdade**: no roteiro, `shell.openPath` e `shell.showItemInFolder` foram trocados por
  registradores. Que o Finder abre no app instalado fica para conferir à mão.
- A sessão do engine de um bot apagado continua guardada pelo CLI (`~/.claude`): o Trama não a apaga.
- Se o registro do núcleo ainda não existe, "Mostrar arquivo" não tem o que selecionar.
- Um bot novo com o mesmo nome de um apagado recebe o mesmo id e, se a conversa antiga não foi apagada, ela volta a ser dele. Já era assim.
- Sem revisão por outro agente.
