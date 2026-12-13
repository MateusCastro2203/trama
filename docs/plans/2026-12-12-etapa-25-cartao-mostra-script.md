# Etapa 25: o cartão do shell mostra o script

Desenho recebido pronto em 2026-12-12 (análise "o que falta para a V1"). Aqui ficam o que foi feito, o que mudei no desenho e o que sobra.

## O problema

Um bot com `files` escreve `x.py` na workspace sem aprovação e pede `python3 x.py`. O cartão mostrava só a linha de comando: a pessoa aprovava o que não leu.

## O que entrou

- `src/gateway/shell-scripts.ts`: antes de pedir aprovação de `shell · run_command`, lê os arquivos da workspace que o comando cita. Cada um vai para o evento `tool.approval_needed` (`scripts: [{ path, sha256, text }]`) e o cartão mostra caminho, começo do hash e o texto inteiro.
- **Conferência depois da aprovação.** O gateway lê de novo antes de rodar. Arquivo alterado, removido ou **acrescentado** → não roda, e o modelo é avisado. Nova chamada, novo cartão.
- **O que não cabe é recusado**, nunca cortado: mais de 8.000 caracteres, mais de 4 arquivos, arquivo que não é texto UTF-8.
- Uma leitura que falha conta como recusa.
- O evento sem `scripts` continua válido (históricos antigos).

## Onde saí do desenho recebido

| Desenho | Feito | Por quê |
|---|---|---|
| Arquivo fora da workspace: mostrar caminho, hash e conteúdo | Não é lido | `cat ~/.ssh/id_rsa` copiaria a chave para o arquivo da conversa e para a tela. E a brecha não existe lá: um bot não escreve fora da workspace sem um comando aprovado. |
| Todo token que é arquivo entra | O arquivo depois de `>` fica de fora | É onde o comando escreve, não o que ele roda. Sem isso, `python3 x.py > out.txt` seria recusado na segunda vez, quando `out.txt` já é grande. |
| Resolver relativo ao `cwd` | Também relativo a pastas da workspace citadas no comando | `cd sub && node x.mjs` escondia o script. |
| Conferir se o hash mudou | Conferir o conjunto inteiro (caminhos e hashes) | Um arquivo que não existia na hora do cartão e passou a existir também é "aprovei A, rodou B". |

## Verificação

- Testes escritos antes e vistos falhar (11): inspetor, gateway, evento, dobra, cartão.
- Ponta a ponta com o núcleo real e o engine de mentira: o pedido de aprovação traz o script; alterado durante a espera, o comando aprovado não roda e nada é criado; pedido de novo e sem mudança, roda.
- No app real, isolado: cartão com comando, `limpar.py`, hash e o script inteiro.
- Suíte completa e typecheck: ver o commit.

## Ressalvas

- **Não lê shell.** Só acha nomes escritos no comando. Não vê: script que importa outro, `make`/`npm run` (leem arquivo sem citá-lo), caminho montado com variável, `python3 -m pacote`, uma pasta passada como argumento.
- **Arquivo de dados grande citado no comando é recusado** (`python3 analisa.py dados.csv` com `dados.csv` de mais de 8.000 caracteres na workspace). O preço de não cortar. A mensagem diz ao modelo para tirar o dado da linha de comando ou da workspace.
- **A conferência vale para o instante em que o comando começa, não para o comando inteiro.** `sleep 60; python3 x.py` lê `x.py` um minuto depois da conferência. Para trocar o arquivo nesse intervalo é preciso um segundo escritor: outro bot em outra conversa, ou um processo deixado por um comando anterior. O `sleep` aparece no cartão. Fechar isso pede rodar uma cópia conferida dos arquivos, que não foi feito.
- **O comando começa na pasta onde os bots escrevem.** `python3 -m json.tool` ou `python3 -c 'import csv'` carregam um `json.py`/`csv.py` da workspace sem citá-lo. Mesma família do `make` e do import, mas alcança nomes da biblioteca padrão.
- Um link dentro da workspace que aponta para fora não é mostrado (conta como arquivo de fora).
- Só o `shell` embutido. Um conector de terminal adicionado pela pessoa não passa por isso.
- Teste com o `claude` real não foi refeito nesta etapa.
- Um arquivo com caractere de controle (retorno de carro sozinho, separador de linha, escape) é recusado: seria lido no cartão diferente de como roda.

## Revisão independente (mesmo dia)

Um revisor sem o contexto do autor atacou o inspetor e achou comandos comuns que rodavam o arquivo sem mostrá-lo. Corrigidos, cada um com teste visto falhar:

| Achado | Exemplo | Correção |
|---|---|---|
| `<>` tratado como saída | `sh <>x.sh` | só `>` sem `<` antes é saída |
| Barra invertida ignorada | `python3 my\ script.py`, `x\.py` | `\x` é lido como `x` |
| Corte calado de palavras | 400 palavras, palavra de 1.000 caracteres | sem corte; acima do que cabe, recusa |
| Curinga | `python3 *.py`, `x.p?` | o último trecho do nome é casado com a pasta |
| Nome colado | `awk -fx.awk`, `a.jar:.`, `curl -d @x.py` | pedaços entre `:`, `@`, `=`, `,` e depois de `-f` também são procurados |
| `~+/x.py`, `~/…` | | resolvidos |
| Segundo `cd` | `cd sub && cd .. && python3 x.py` com `cwd` fora | pastas citadas valem como ponto de partida umas das outras |
| Texto que engana | `# nota\rprint("RAN")` | recusa |
| Caixa do script com rolagem | | sem limite de altura: tudo à vista |

Continua fora: `node x` (o programa acrescenta `.js`), chaves (`x.{py,txt}`), curinga no meio do caminho (`*/x.py`), e tudo o que já estava nas ressalvas.
- A nota de aprendizado da etapa é do Mateus, com as próprias palavras.
