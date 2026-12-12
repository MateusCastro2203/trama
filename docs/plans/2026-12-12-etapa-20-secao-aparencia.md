# Etapa 20: seção "Aparência"

> Sexta etapa do roteiro `2026-12-12-configuracoes-em-secoes-roteiro.md`.

## O que entrou

- **Três escolhas novas nas preferências da janela** (`web/src/prefs.ts`): `showTools` (padrão ligado), `textSize`
  (`small`, `normal`, `large`) e `chatWidth` (`narrow`, `normal`, `wide`). Cada campo é lido sozinho: o que estava salvo antes continua valendo.
- **Seção** (`web/src/components/settings/Appearance.tsx`): um interruptor e dois seletores. Vale na hora, sem botão Salvar.
- **Conversa** (`Thread.tsx`, prop `showTools`): desligado, as chamadas terminadas e em andamento não são desenhadas.
- **Estilos**: o elemento `.app` leva `data-text-size` e `data-chat-width` (`lookOf`); a folha de estilo troca três variáveis
  (`--chat-text`, `--chat-width`, `--bubble-width`).

## Decisões

| Decisão | Por quê |
|---|---|
| Um pedido de aprovação aparece sempre, com as chamadas escondidas ou não | Esconder a chamada não pode esconder a pergunta que só a pessoa responde; senão a ferramenta ficaria esperando até o limite e seria negada. |
| Três tamanhos e três larguras com nome, não um número livre | Os valores foram conferidos com a janela; um número livre permitiria um chat ilegível. |
| O tamanho muda o texto das mensagens e da caixa de escrever, não o resto da janela | É o que se lê por mais tempo. A barra lateral e as configurações ficam como estão. |
| A conversa, a caixa de escrever e os avisos usam a mesma variável de largura | Antes eram quatro `760px` soltos; agora não desalinham. |
| O visual padrão não põe atributo nenhum na janela | Quem não abrir a seção tem exatamente a janela de antes. |
| Sem tema claro nem cor | Regra do projeto: a janela é só escura. A seção diz isso. |

## Verificação

- `pnpm test`: 1519 passam, 22 pulados. `pnpm typecheck` limpo. `pnpm build:web` ok. Testes escritos antes do código e vistos falhar.
- No app real, isolado: a caixa de escrever foi de 760 px e 16,5 px para 1000 px e 18,5 px ao escolher "Larga" e "Grande",
  e continuou assim depois de recarregar a janela.

## Ressalvas

- **Esconder chamadas de ferramenta não foi visto no app real**, só nos testes do componente: a pasta de teste não tinha
  conversa com ferramenta, e não mandei mensagem real.
- O total de custo e a linha do modelo escolhido continuam aparecendo com as chamadas escondidas.
- Sem revisão por outro agente.
