# Etapa 17: seção Geral nas Configurações

> Terceira etapa do roteiro `2026-12-12-configuracoes-em-secoes-roteiro.md`.

## O que entrou

- **Seção Geral** (`web/src/components/settings/General.tsx`): idioma, tecla de envio, avisos, abrir ao iniciar sessão.
- **Tecla de envio** (`web/src/prefs.ts`, `sendsOn`): Enter (padrão) ou ⌘/Ctrl+Enter. A dica embaixo do campo de mensagem acompanha.
- **Avisos**: quando a resposta que a pessoa pediu termina ou falha, ou uma ferramenta espera aprovação, e a janela não está na frente.
  A regra do que merece aviso é `noticeFor` (`web/src/notices.ts`); quem mostra é a casca.
- **Abrir ao iniciar sessão**: só no app instalado, no Mac.
- **Casca** (`desktop/extras.mjs`): `createNotifier` e `createLoginItem`, funções simples com o Electron injetado.
  Três pedidos novos da página: `trama:notify`, `trama:get-open-at-login`, `trama:set-open-at-login`.

## Decisões

| Decisão | Por quê |
|---|---|
| Tecla de envio e avisos ficam no armazenamento da janela (`localStorage`), como o idioma já ficava | Nada disso muda o que o núcleo faz. O `settings.json` no núcleo, proposto no roteiro, fica para a etapa 18, que tem preferências que o núcleo usa. |
| O aviso diz o bot e o que houve, nunca o texto da conversa | Um aviso do sistema aparece na tela bloqueada e em compartilhamento de tela. |
| A casca recusa aviso com a janela na frente, texto que não seja duas linhas curtas, e mais de um por segundo | A página pede, a casca decide: uma página com defeito não enche a tela. |
| Um turno delegado de um bot a outro termina sem aviso | Só conta a resposta que a pessoa pediu (o turno ativo da conversa). |
| Abrir ao iniciar sessão não é oferecido fora do app instalado | Rodando do repositório, o "app" é o binário do Electron: registrá-lo abriria um Electron vazio a cada login. |
| O seletor PT/EN do rodapé continua | O roteiro dizia que o idioma "sai do rodapé"; mantive os dois para não mexer no que já funciona. Tirar é uma linha, se o Mateus quiser. |
| Idioma sem opção "seguir o sistema" | Sem nada salvo, o idioma já segue o sistema; a opção pediria um terceiro estado guardado. |

## Verificação

- `pnpm test`: 1434 passam, 22 pulados. `pnpm typecheck` limpo. `pnpm build:web` ok.
- Testes escritos antes do código e vistos falhar.
- No app real, isolado: a seção abre; trocar a tecla muda a dica do campo para "⌘+Enter envia · Enter quebra linha";
  abrir ao iniciar sessão aparece desligado e travado com "Só no Trama instalado em Aplicativos";
  com a janela na frente, `notify` devolve `false`.

## Ressalvas

- **Nenhum aviso de verdade foi mostrado.** A regra e a casca estão testadas com substitutos; o aviso do macOS em si, o clique nele
  e a permissão que o sistema pode pedir na primeira vez não foram vistos. O app tem assinatura ad-hoc: o macOS pode não mostrar avisos dele.
- **Abrir ao iniciar sessão não foi ligado de verdade** em nenhuma máquina: não mexi nos itens de login do Mateus.
- Sem revisão por outro agente.
- As preferências da janela ficam em `~/Library/Application Support/Trama`, não em `~/.trama`.
