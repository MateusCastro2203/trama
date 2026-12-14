# Trama — agendamentos · Design

**Data:** 2026-12-13 · **Status:** aguardando aprovação do Mateus · **Etapas:** 26 e 27

## 1. Intenção

Um bot do Trama hoje só age quando alguém escreve para ele. Queremos que um pedido possa ser
marcado para uma hora ou repetição ("todo dia útil às 9, resuma minhas notas de ontem") e que o
bot o execute sozinho, com o resultado esperando na conversa.

O obstáculo é a aprovação: um turno agendado que chega num comando de terminal para e espera um
clique que ninguém está lá para dar. O Mateus decidiu (2026-12-13) que a pessoa pode, **por
agendamento e desligado por padrão**, deixar aquele agendamento rodar comandos de terminal sem
cartão. É o modelo do OpenMausBot ("Full access"), mais estreito: lá é por bot e ligado por
padrão.

## 2. Objetivos, não-objetivos, anti-objetivos

**Objetivos**

- A pessoa cria, edita, pausa e apaga agendamentos na janela.
- Um bot cria um agendamento para si mesmo, com aprovação da pessoa.
- Na hora, o núcleo inicia um turno normal do bot; a conversa mostra que veio da agenda.
- Um agendamento pode receber a permissão permanente de terminal, ligada pela pessoa.
- Tudo o que rodou sem cartão fica registrado e visível como "aprovado pela agenda".

**Não-objetivos**

- Rodar com o app fechado ou o Mac dormindo. O núcleo vive dentro do app.
- Recuperar execução perdida. Ocorrência que passou com o app fechado é marcada como perdida.
- Webhooks, eventos de outros apps, sintaxe cron.
- Permissão permanente para outra ferramenta que não `shell · run_command`.
- Permissão permanente por bot ou global.

**Anti-objetivos** (falha mesmo se funcionar)

- Um bot, a página sozinha ou um arquivo importado conseguir ligar a permissão de terminal.
- Um comando rodar sem deixar no disco o que rodou e por que pôde rodar.
- A permissão de um agendamento valer para outro turno, outro bot ou um bot delegado.
- Um agendamento gastar a assinatura sem teto.

## 3. Restrições

- Regras do `CLAUDE.md` continuam: testes primeiro, nenhum teste chama o CLI real, janela escura,
  textos em português e inglês, identificadores em inglês.
- "Uma ferramenta sensível só roda depois do `tool.approved` no disco" **continua valendo**. O que
  muda é quem pode gravá-lo: além da aprovação pela janela, o gateway grava um `tool.approved`
  marcado como vindo de um agendamento que tem a permissão.
- Históricos antigos no disco precisam continuar válidos: todo campo novo de evento é opcional.
- A release pública promete, no `SECURITY.md` e em "Privacidade e sobre", que comando de terminal
  espera aprovação. Esses textos mudam no mesmo commit da etapa 27.

## 4. Abordagens consideradas

| | Abordagem | Troca |
|---|---|---|
| A | Sem permissão: turno agendado espera o cartão, com prazo | Seguro; tarefa com terminal nunca roda sozinha |
| B | Comandos exatos pré-aprovados, presos por texto e hash | Seguro e útil para script fixo; comando que varia pede clique |
| C | Terminal liberado por agendamento, desligado por padrão | Roda qualquer comando; depende de a pessoa entender o risco |
| D | Terminal liberado por bot, ligado por padrão (OpenMausBot) | Mais simples de usar; desfaz a proteção do app |

**Escolhida: C**, pelo Mateus. A recomendação do Claude era B. A etapa 26 entrega A (agenda sem
permissão), que já serve para tarefas que só leem e escrevem; a etapa 27 acrescenta C.

## 5. Como funciona

### 5.1 O agendamento

Guardado em `<home>/schedules.json` (modo 0600). Campos:

- `id`, `name`
- `botId` e `threadId`: a conversa onde o pedido é publicado. Vale a conversa direta do bot ou um
  grupo registrado de que ele participa.
- `prompt`: o texto enviado ao bot.
- `when`: um de três — uma vez (data e hora), dias da semana + hora, ou a cada N minutos
  (15 a 1440) a partir de um início.
- `enabled`
- `createdBy`: `person` ou `bot`
- `shellWithoutCard`: booleano, **falso por padrão** (etapa 27)
- `lastRun`, `nextRun`

Horários no fuso do computador.

### 5.2 O agendador (núcleo, `src/schedule/`)

- Um relógio injetável decide o que venceu. Testes usam relógio falso.
- Ao vencer, publica o `prompt` na conversa como mensagem de autor "agenda" e inicia o turno do
  bot pelo caminho normal do harness. O turno carrega `scheduleId`.
- Se a execução anterior do mesmo agendamento ainda está ativa (rodando ou esperando cartão), a
  ocorrência é **pulada** e registrada.
- Ao abrir o app ou acordar, ocorrências que passaram são marcadas **perdidas**; nada roda
  atrasado.
- Tetos: no máximo 48 execuções agendadas por dia no total, editável em Configurações → Limites.
  Passou do teto, pula e registra.
- Cada execução deixa uma linha de histórico: quando, resultado (concluída, esperou e expirou,
  pulada, perdida, falhou) e o turno.

### 5.3 Aprovação num turno agendado (etapa 26)

Nada muda: a chamada sensível espera o cartão. O prazo que já existe em Limites vale; expirou,
vira `tool.denied` com `timeout` e o bot segue sem a ação. O aviso do sistema que já existe
avisa que um bot espera.

### 5.4 A permissão de terminal (etapa 27)

- **Escopo fixo:** só `shell · run_command`, só em chamadas feitas pelo bot do agendamento, no
  turno raiz iniciado por aquele agendamento. Turno delegado a outro bot não herda. `fetch_page`,
  `replace_note`, `delete_note` e as demais continuam esperando cartão.
- **O que o gateway faz:** grava `tool.approval_needed` como hoje (com os scripts lidos) e, em
  seguida, `tool.approved` com `by: 'schedule'` e `scheduleId`, sem esperar. A segunda leitura dos
  scripts e as recusas de hoje (chamada que não cabe no cartão, arquivo que não pode ser mostrado
  inteiro, script com caracteres de controle — `MISLEADING` em `src/gateway/shell-scripts.ts`)
  continuam: o que não poderia ser mostrado não roda.
- **Lida a cada chamada:** a permissão é consultada em cada comando, não fixada no início do
  turno. Desligar no meio de uma execução faz o próximo comando esperar cartão.
- **Teto por execução:** no máximo 30 minutos e 50 comandos sem cartão por execução. Passou, o
  turno é cancelado e o histórico diz por quê.
- **Na conversa:** o cartão aparece já resolvido, com o comando e os scripts inteiros e a marca
  "aprovado pela agenda · <nome>".
- **Quem liga:** só a pessoa, e só por uma **caixa nativa** do sistema, igual à de adicionar
  conector. A página pede ao shell; o shell mostra o nome do agendamento, o bot, o pedido inteiro
  e o aviso; o núcleo só aceita a mudança com o segredo do shell (`TRAMA_SHELL_TOKEN`). O token da
  janela sozinho não liga.
- **O que a caixa confirma é o que vale:** o shell não confia na página; ele lê o agendamento do
  núcleo, mostra esse texto e devolve ao núcleo um hash de `prompt`, `botId` e `threadId`. O
  núcleo só liga se o agendamento ainda tiver esse hash. O `prompt` tem no máximo 1500
  caracteres, para caber na caixa e no cartão de `schedule_task`.
- **Desligar** não precisa da caixa: o token da janela desliga.
- A pessoa pode ligar a permissão num agendamento que um bot criou; a caixa mostra o pedido
  inteiro que o bot escreveu.
- **Quando desliga sozinha:** editar `prompt`, `botId` ou `threadId` do agendamento desliga a
  permissão; religar passa pela caixa de novo. Mudar as instruções do bot **não** desliga (decisão
  do Claude; ver §7).
- **Importação e exportação:** agendamentos não entram no arquivo de exportação nesta versão.

### 5.5 O bot agenda

Três ferramentas internas novas, marcadas por bot como as outras:

- `schedule_task(name, prompt, when)`: cria um agendamento para o próprio bot, na conversa atual.
  **Sempre espera aprovação**, qualquer que seja a marca do bot. Nasce sem a permissão de
  terminal e não há argumento para pedi-la.
- `list_schedules()`: os do próprio bot.
- `cancel_schedule(id)`: só um do próprio bot.

Um turno agendado não pode chamar `schedule_task` (um agendamento não cria outro).

### 5.6 A janela

- Um lugar novo, **Agenda**: a lista com próximo horário e estado, o formulário, o histórico de
  cada agendamento e o interruptor da permissão com o aviso.
- Na conversa, a mensagem da agenda tem autor próprio e o cartão resolvido tem a marca.
- Aviso do sistema ao terminar, ao esperar e ao pular, com o nome do bot e do agendamento, nunca
  o texto da conversa.
- O desenho vai primeiro para `docs/mockups/` e é aprovado antes do código.

### 5.7 API

- `GET/POST /schedules`, `PUT/DELETE /schedules/:id`, `POST /schedules/:id/run` (rodar agora),
  `GET /schedules/:id/runs`: token da janela. `PUT` ignora `shellWithoutCard`.
- `PUT /schedules/:id/shell`: segredo do shell.
- Um frame nomeado `schedules.changed` no SSE, não guardado.

### 5.8 Casos de borda

- **Conversa ocupada na hora** (a pessoa falando com o bot, ou outro agendamento): o agendador
  tenta de novo por até 10 minutos; depois disso a ocorrência é pulada com o motivo "conversa
  ocupada". Dez minutos é também o atraso máximo de qualquer início.
- **Rodar agora:** conta como execução do agendamento (inclusive a permissão de terminal, que a
  pessoa já confirmou para aquele pedido), entra no teto do dia, funciona com o agendamento
  pausado, respeita "execução anterior ativa" e não mexe no `nextRun`.
- **Teto do dia:** dia do calendário local; contam só execuções iniciadas; a pessoa escolhe de 1
  a 200. O campo novo em `settings.json` tem valor padrão, para arquivos antigos continuarem
  válidos.
- **A mensagem da agenda:** `user.message` ganha campos opcionais (`from: 'schedule'`,
  `scheduleId`). O bot recebe o pedido com uma linha dizendo que veio da agenda e qual;
  `read_thread` mostra "Agenda:" no lugar de "User:".
- **Bot ou grupo apagado, bot fora do grupo:** o agendamento é pausado com o motivo e a permissão
  de terminal é desligada. Bot sem o conector `shell`: a execução segue e a chamada falha como
  hoje.
- **Ferramentas do bot:** `schedule_task` só num turno raiz, na conversa direta do bot ou num
  grupo registrado; num turno delegado ou num turno (ou filho de turno) iniciado pela agenda é
  recusada. `cancel_schedule` apaga só agendamento que o próprio bot criou, sem cartão.
- **Depois de dormir:** uma linha de histórico por intervalo perdido, com a contagem, não uma
  por ocorrência. O núcleo percebe sozinho comparando o relógio a cada verificação.
- **Agendamento de uma vez só:** depois de rodar ou de ser perdido, fica desligado, não some.
- **Avisos com a janela fechada:** não existe esse caso. Fechar a janela encerra o app
  (`window-all-closed`), então nenhum agendamento roda sem a página. Os avisos da agenda saem da
  página, a partir do frame `schedule.run`; com a janela na frente, nenhum aviso, como hoje.
  (Revisto na execução da etapa 26: a primeira versão desta spec mandava o shell avisar.)

## 6. Textos que mudam junto (etapa 27)

`SECURITY.md`, a seção "Privacidade e sobre" (pt e en), README ("What is not there yet" e a lista
de limites), `CLAUDE.md` (regra da aprovação e armadilhas), `CHANGELOG.md`.

## 7. Decisões do Claude, para o Mateus conferir

1. A permissão cobre só `shell · run_command`; página da web e apagar nota continuam com cartão.
2. Ligar a permissão exige a caixa nativa, não um interruptor só na página.
3. Editar o pedido, o bot ou a conversa desliga a permissão; mudar as instruções do bot não.
4. Turno delegado não herda a permissão.
5. Ocorrência perdida nunca roda atrasada.
6. Intervalo mínimo de 15 minutos; teto de 48 execuções por dia, editável.
7. Bot cria agendamento só para si, sempre com cartão, nunca com a permissão.
8. Duas etapas: 26 (agenda) e 27 (permissão), cada uma com plano, testes e commit próprios.
9. Agendamentos ficam fora do arquivo de exportação.
10. Uma execução com a permissão para em 30 minutos ou 50 comandos.
11. Conversa ocupada: espera até 10 minutos, depois pula.
12. "Rodar agora" usa a permissão de terminal do agendamento.
13. A pessoa pode ligar a permissão num agendamento escrito por um bot.
14. A permissão é lida a cada comando; desligar vale na hora.

## 8. Fica para quem constrói

Nomes de arquivos e funções, o formato exato de `when`, onde o harness recebe `scheduleId`, como
o histórico é guardado (no próprio arquivo ou ao lado) e o desenho fino da tela, dentro do mockup
aprovado.
