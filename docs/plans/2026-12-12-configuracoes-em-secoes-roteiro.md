# Configurações em seções: roteiro das etapas 15 a 23

> Roteiro, não plano de execução. Cada etapa ganha o próprio plano (`docs/plans`) quando começar,
> com esboço aprovado antes do código. Esboço de todas as seções:
> `docs/mockups/2026-12-12-configuracoes.html`.

**Pedido do Mateus (2026-12-12):** a tela de conectores não ficou intuitiva; e as Configurações
devem ter várias seções, com uma lista lateral, no formato de um app de referência que ele mostrou.

**O que se aproveita da referência:** a estrutura. Lista lateral em dois grupos ("Este computador"
e "Este app"), cada seção com título, subtítulo, blocos com linhas de "nome + explicação + controle".
O desenho, os ícones e os textos são do Trama.

## O que fica de fora, e por quê

| Seção da referência | Motivo |
|---|---|
| Chave de API em "IA" | Regra do projeto: só login por assinatura, nunca chave de API do engine. |
| Tema claro, temas próprios | Regra do projeto: a janela é só escura, em preto, cinza e prata. |
| Dispositivos, Desktops e navegador, Cofre | O Trama roda num computador só e não controla tela nem guarda segredos além das variáveis de um conector. |
| Sua conta, Plano e cobrança | Não há conta nem servidor do Trama. |
| Recursos em teste, Modo avançado, busca nas configurações | Sem uso enquanto as seções são poucas. Voltam se fizerem falta. |

Qualquer uma pode entrar depois; as duas primeiras pedem mudar uma regra do `CLAUDE.md`, e isso é decisão do Mateus.

## Etapas

Cada linha é uma tarefa. A ordem é a sugerida: primeiro o que o Mateus pediu, depois o que já tem dado pronto no núcleo.

| Etapa | Seção | O que entrega | Já existe no núcleo | Novo no núcleo |
|---|---|---|---|---|
| **15** | Moldura + **Conectores** | Configurações com lista lateral e seções; conectores refeitos (ver abaixo) | catálogo, testar, adicionar, remover | ligar um conector em vários bots de uma vez; estado de cada conector ao abrir |
| **16** | **IA** | Engines com estado (instalado, logado), "Verificar novamente", como instalar/logar, onde fica a tabela de modelos | `GET /engines`, tabela de modelos | forçar nova checagem; abrir o arquivo da tabela pela casca |
| **17** | **Geral** | Idioma (sai do rodapé), enviar com Enter ou ⌘+Enter, avisos quando um bot termina ou pede aprovação, abrir ao iniciar sessão | idioma na janela | preferências guardadas; notificações e início automático pela casca |
| **18** | **Você e seus bots** | Seu nome, "sobre mim" e "regras para todos os bots" (entram nas instruções de cada bot), modelo de um bot novo, limites (tempo de ferramenta, tempo de aprovação) | limites fixos no código | preferências no núcleo; instruções compostas; limites configuráveis |
| **19** | **Dados** | Tamanho e lugar das conversas, abrir a pasta, apagar conversas de bots apagados, mostrar o registro do núcleo | arquivos em `~/.trama`, `core.log` | medir, listar órfãs, apagar com confirmação |
| **20** | **Aparência** | Mostrar ou esconder chamadas de ferramenta, tamanho do texto, largura do chat | janela escura | preferências só da janela |
| **21** | **Gastos** | Consumo por bot e por período, pelos pesos de custo da tabela | custo por pedido (etapa 9) | somar por bot e período |
| **22** | **Importar e exportar** | Exportar e importar bots (sem conversas); conectores sem os valores das variáveis | `bots.json`, catálogo | formato de arquivo, importação que passa pela caixa da casca para cada conector |
| **23** | **Privacidade e sobre** | O que sai e o que fica no computador, versão | — | texto e versão |

### Etapa 15 em detalhe: por que a tela atual não é intuitiva e o que muda

Problemas da tela de hoje (hipóteses minhas; o Mateus confirma no esboço):
1. **Lista e formulário na mesma página**, sem ordem clara do que fazer primeiro.
2. **"Comando" separado de "Argumentos, um por linha"** obriga a pessoa a desmontar à mão a linha que copiou da página do conector.
3. **Variáveis num campo de texto** `NOME=valor`.
4. **Não dá para saber se um conector funciona** sem clicar em "Testar" um por um.
5. **Depois de adicionar, nada acontece nos bots:** é preciso abrir cada bot e ligar o conector.
6. **A caixa do sistema aparece sem aviso** de que é um passo esperado.

O que muda:
- Lista de conectores sozinha na seção, cada um com o estado já checado e quantos bots usam.
- "Adicionar conector" abre uma tela própria em três passos visíveis: informar, confirmar na caixa do sistema, escolher os bots.
- Três jeitos de informar: **colar a linha de comando**, **colar o JSON `mcpServers`**, ou campo a campo. O Trama separa programa, argumentos e variáveis e mostra como entendeu, antes da caixa.
- Variáveis em linhas com nome e valor separados.
- "Bots…" em cada conector liga ou desliga em vários bots de uma vez.

O que **não** muda: a garantia da etapa 14. A página só pede; a casca mostra o comando exato na caixa do sistema e só ela cadastra. Separar uma linha colada acontece na página, antes da caixa: o que a caixa mostra continua sendo exatamente o que roda. Os limites continuam (20 argumentos, 10 variáveis, 1000 caracteres).

Ponto de atenção para o plano da etapa 15: separar uma linha de comando (aspas, barras invertidas) é o lugar onde "o que a pessoa colou" e "o que roda" podem divergir. O teste tem de cobrir aspas simples e duplas, espaço em caminho, `VAR=valor` no começo da linha, e recusar o que um shell interpretaria (`|`, `;`, `$(...)`, `~`, `>`), em vez de tentar imitar o shell.

## Preferências: uma decisão que várias etapas compartilham

As etapas 17, 18 e 20 guardam preferências. Proposta: um arquivo `~/.trama/settings.json`, lido e gravado pelo núcleo (`GET/PUT /settings`), com esquema fechado. O que é só da janela (tamanho do texto) pode ficar no mesmo arquivo para não haver dois lugares. Decide-se no plano da etapa 17, a primeira que precisa.
