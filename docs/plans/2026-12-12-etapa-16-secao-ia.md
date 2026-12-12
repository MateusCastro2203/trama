# Etapa 16: seção IA nas Configurações

> Segunda etapa do roteiro `2026-12-12-configuracoes-em-secoes-roteiro.md`. O esboço da seção
> estava em `docs/mockups/2026-12-12-configuracoes.html`, aprovado com o resto.

## O que entrou

- **Seção IA** (`web/src/components/settings/Engines.tsx`): cada engine com estado
  (pronto, instalado sem login, não instalado), versão, quantos bots usam e o que fazer em cada caso.
- **"Verificar novamente"**: `GET /engines?fresh=1` pergunta de novo a cada engine, sem esperar os 30 s da resposta guardada.
- **Versão do engine**: `ProbeResult.version` (opcional); o driver do `claude` devolve a primeira linha de `--version`.
- **Roteador**: quantos e quais modelos há na tabela, e onde fica o arquivo (`GET /models/file`), com o aviso do `.broken`.

## Decisões

| Decisão | Por quê |
|---|---|
| Nenhum campo de chave na seção; o texto diz que o Trama nunca pede uma | Regra do projeto: só login por assinatura. |
| Instalar e logar são instruções, não botões que rodam comandos | Login é interativo, no terminal do próprio engine. A janela não inicia programas. |
| O caminho da tabela aparece como texto, sem botão "Abrir arquivo" | Abrir pelo sistema pediria um pedido novo da página à casca. Fica para quando houver mais de um motivo (etapa 19, Dados). |
| O engine `fake` não aparece | Existe para os testes. |
| Um bot no Automático conta para todo engine que ele permite; lista vazia permite todos | É a regra do roteador (`router.ts`). |
| Codex e outros engines não aparecem como "não instalado" | A seção lista os drivers que o núcleo tem. Um engine novo aparece quando ganhar driver (etapa 5, adiada). |

## Verificação

- `pnpm test`: 1397 passam, 22 pulados. `pnpm typecheck` limpo. `pnpm build:web` ok.
- Testes escritos antes do código e vistos falhar: 4 do núcleo, 9 da seção, mais o caso da lista vazia.
- No app real, isolado: "Claude Code · Pronto · instalado e logado · 1 bot usa", versão `2.1.345 (Claude Code)`,
  4 modelos na tabela, caminho do arquivo, "Verificado agora." depois do clique.

## Ressalvas

- Os estados "sem login" e "não instalado" só foram vistos nos testes, não no app real (o CLI desta máquina está logado).
- Sem revisão por outro agente.
- A instrução de login (`claude`, depois `/login`) é texto fixo: se o CLI mudar o comando, o texto fica errado.
