# Etapa 21: seção "Gastos"

> Sétima etapa do roteiro `2026-12-12-configuracoes-em-secoes-roteiro.md`.

## O que entrou

- **Soma** (`src/team/spending.ts`, `spendingOf`): função pura que lê os eventos e devolve, por bot, por modelo e no total,
  turnos, tokens de entrada e saída, custo ponderado e quantos turnos ficaram sem medida.
- **Rota** `GET /spending` (token da janela): sem parâmetro soma tudo; `days=1`, `7` ou `30` soma os turnos que começaram no período.
  Outro valor é recusado (`invalid_period`).
- **Seção** (`web/src/components/settings/Spending.tsx`): seletor de período, tabela por bot com total, tabela por modelo.

## Decisões

| Decisão | Por quê |
|---|---|
| A unidade é token e "custo ponderado", nunca dinheiro | A assinatura não cobra por token. O custo ponderado é o peso de custo do modelo na tabela vezes milhares de tokens (a mesma conta do custo por pedido da etapa 9) e serve para comparar. A seção diz isso. |
| Um turno conta para o bot que fez o trabalho, mesmo quando foi delegado | É o que responde "qual bot gasta mais". O custo de um pedido inteiro continua na conversa. |
| A classificação feita por modelo entra nos tokens do bot e na linha do modelo que classificou | É gasto real do roteador a serviço daquele bot. |
| Turno sem tokens informados, ou em modelo fora da tabela, conta como turno e é avisado como "sem medida" | Somar zero em silêncio faria o bot parecer barato. Quando nenhum turno da linha tem medida, o custo aparece como traço. |
| Um turno entra no período pela hora em que começou, inteiro | Evita turno partido entre dois períodos. |
| A soma é feita a cada pedido, lendo as conversas do disco | Não há um segundo arquivo para ficar fora de sincronia. Com muito histórico pode ficar lento; aí se guarda um resumo. |
| Bot apagado aparece pelo id, com "(apagado)" | O histórico dele ainda está no disco até ser apagado na seção Dados. |

## Verificação

- `pnpm test`: 1546 passam, 22 pulados. `pnpm typecheck` limpo. `pnpm build:web` ok. Testes escritos antes do código e vistos falhar.
- No app real, isolado, com turnos inventados gravados no disco: as tabelas somaram certo em "30 dias" e "Tudo"
  (ex.: opus 126.400 tokens × peso 40 ÷ 1000 = 5.056,0), o turno sem tokens foi avisado e o bot sem cadastro saiu como "(apagado)".

## Ressalvas

- **Os números do teste são inventados.** Não conferi a seção com turnos reais do `claude`; os tokens vêm do que o CLI informa.
- Os pesos de custo de `models.yaml` são, na maioria, estimativas: o custo ponderado herda essa imprecisão.
- Conversas apagadas somem da soma: o total não é um histórico permanente.
- O período é "últimas N×24 horas", não dia de calendário.
- Sem revisão por outro agente.
