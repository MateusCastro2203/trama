# Etapa 23: seção "Privacidade e sobre"

> Última etapa do roteiro `2026-12-12-configuracoes-em-secoes-roteiro.md`.

## O que entrou

- **Versão**: o núcleo lê `version` do `package.json` ao lado dele e responde em `GET /about` (token da janela). Sem conseguir ler, responde `null`
  e a seção simplesmente não mostra a linha.
- **Texto revisto** (`web/src/i18n`): cinco blocos, agora cobrindo o que as etapas 15 a 22 acrescentaram: o perfil que entra nas instruções,
  os conectores como programas locais, onde ficam os arquivos, o login por assinatura, os avisos do sistema e o arquivo de exportação.

## Decisões

| Decisão | Por quê |
|---|---|
| A versão vem do núcleo, não da casca | `app.getVersion()` do Electron devolve a versão do próprio Electron quando o app não está empacotado; o `package.json` é o mesmo nos dois casos. |
| Cada afirmação do texto corresponde a algo que o código faz | "Não envia nada para outro lugar", "sem telemetria", "não procura atualizações": conferidos no código (nenhum endereço externo além do link de instalação do Claude Code, aberto só a pedido) e no app real (a janela só pediu arquivos locais e o núcleo em `127.0.0.1`). |
| Um teste exige que os dois idiomas falem de engine, conector, perfil, aviso, exportação e chave de API | Para o texto não ficar para trás quando uma seção mudar. É um teste de presença de assunto, não de verdade do texto. |
| Sem número de build nem commit na tela | A versão do pacote basta por enquanto; o commit instalado fica na nota do projeto. |

## Verificação

- `pnpm test`: 1595 passam, 22 pulados. `pnpm typecheck` limpo. `pnpm build:web` ok. Testes escritos antes do código e vistos falhar.
- No app real, isolado: a seção mostrou os cinco blocos e "Trama 0.1.0"; a navegação tem as nove seções do roteiro.

## Ressalvas

- A conferência de rede olhou só os pedidos **da janela**. O que o processo do `claude` e os conectores enviam não passa pelo Trama e não foi medido: o texto diz isso em palavras ("vão para o serviço de cada engine", "depende dele").
- A versão é `0.1.0` desde o início e não sobe sozinha a cada etapa.
- Não conferi a linha de versão no app **empacotado** nesta etapa (o `package.json` é incluído no pacote por `src/package/stage.ts`).
- Sem revisão por outro agente.

## Roteiro

Com esta etapa as nove seções do roteiro estão feitas: Conectores, IA, Você e seus bots, Gastos, Dados, Importar e exportar, Aparência, Geral, Privacidade e sobre.
