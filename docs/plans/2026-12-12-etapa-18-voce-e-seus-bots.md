# Etapa 18: seção "Você e seus bots"

> Quarta etapa do roteiro `2026-12-12-configuracoes-em-secoes-roteiro.md`.

## O que entrou

- **Perfil no núcleo** (`src/registry/profile.ts`): nome, "sobre mim", regras para todos os bots e dois limites,
  guardados em `<home>/settings.json` (modo 0600, escrita por arquivo temporário, ilegível vira `.broken`).
- **Instruções compostas** (`composeInstructions`): a cada turno, as instruções do bot seguidas de "sobre a pessoa"
  e das regras comuns. As instruções do próprio bot vêm primeiro e vencem.
- **Limites lidos na hora**: tempo esperando aprovação (1 a 60 min, padrão 5) e tempo de uma ferramenta de conector
  (1 a 15 min, padrão 1). `Approvals` e `Gateway` aceitam o limite como função.
- **Rotas**: `GET /profile`, `PUT /profile` (token da janela; erro `invalid_profile` com o campo).
- **Seção** (`web/src/components/settings/You.tsx`): formulário com botão Salvar, contadores de caracteres e aviso de sessão nova.

## Decisões

| Decisão | Por quê |
|---|---|
| Com o perfil vazio, as instruções do bot ficam idênticas | A sessão do engine pertence a um conjunto de instruções (hash). Quem não preencher nada não perde sessão nenhuma ao atualizar. |
| Mudar nome, "sobre mim" ou regras faz cada bot começar sessão nova no engine | Consequência da regra acima: `claude --resume` ignora instruções novas. A tela avisa antes de salvar. |
| Salvar é um botão, não a cada tecla | Cada mudança de texto custaria uma sessão nova. |
| Mudar só um limite não mexe em sessão | Limites não entram nas instruções. |
| Um turno delegado também recebe o perfil | O bot que recebe a tarefa também fala, em última análise, para a mesma pessoa. O classificador do roteador não recebe. |
| Os padrões dos limites são os valores que já estavam no código | Nada muda para quem não abrir a seção. |
| "Modelo de um bot novo", do esboço, ficou de fora | O editor de bot decide o modelo inicial depois de consultar os engines; um padrão guardado pediria validar contra essa lista. Fica anotado para depois. |
| O limite de tarefa delegada (10 min) e o de partida de conector continuam fixos | Dois limites na tela já cobrem o que a pessoa sente; os outros são internos. |

## Verificação

- `pnpm test`: 1468 passam, 22 pulados. `pnpm typecheck` limpo. `pnpm build:web` ok.
- Testes escritos antes do código e vistos falhar (perfil, composição, harness, aprovações, rotas, seção).
- No app real, isolado: preencher e salvar grava `settings.json` com os textos como digitados, modo 600.

## Ressalvas

- **Nenhuma mensagem real foi enviada com o perfil preenchido.** Que o texto chega ao engine está provado no teste do harness
  com um driver que registra a entrada; não vi um bot de verdade usar o nome ou seguir uma regra.
- O texto que envolve o perfil nas instruções está em inglês e é fixo (`## About the person you are talking to`…).
- Sem revisão por outro agente.
- Um limite mudado vale para a próxima chamada; uma aprovação que já está esperando segue com o limite antigo.
