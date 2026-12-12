# Time de exemplo: `auto` contra fixo em `claude/fable`

Rodado em 2026-12-12, com o CLI `claude` 2.1.345. Pedido enviado ao coordenador das duas variantes:

> Monte o diário da semana a partir das notas.

## Resultado

| | Time em `auto` | Time fixo em `claude/fable` |
|---|---|---|
| Turnos | 7 | 7 |
| Modelos | claude/haiku ×5, claude/sonnet ×2 | claude/fable ×7 |
| Custo: soma dos pesos por turno | 45 | 560 |
| Custo: peso × mil tokens | 408,7 | 3542,0 |
| Turnos sem uso registrado | 0 | 0 |
| Tempo | 33,2 s | 38,2 s |
| Fatos cobertos | 10 de 10 | 10 de 10 |
| Dias citados | 5 | 5 |
| Nomes a conferir | 0 | 0 |
| Nota da rubrica | 100 | 100 |
| Terminou | sim | sim |

## Como ler

- **É uma amostra:** uma rodada por variante. Outra rodada pode dar outro número; nada aqui é estatística.
- **A rubrica mede cobertura:** um fato conta quando as palavras dele aparecem em qualquer lugar do texto. Ela não confere quem fez o quê, não vê número ou evento inventado e não mede se o texto é bom. A nota é só a parte dos fatos cobertos.
- **Notas iguais não querem dizer textos iguais:** quando as duas variantes cobrem todos os fatos, a rubrica não separa mais nada. A diferença, se houver, está nos textos abaixo.
- **Nomes a conferir** é uma lista para uma pessoa olhar, não uma prova de invenção: pega só palavra com maiúscula no meio da frase.
- **O custo é relativo:** o peso de cada modelo vem da tabela `models.yaml`, que usa a razão entre preços de lista tirados de páginas de terceiros. Ele não é o que a assinatura cobra.
- **Peso × mil tokens** soma entrada e saída com o mesmo peso e inclui as chamadas de classificação do roteador; a soma dos pesos por turno não inclui.
- **O tempo** inclui criar os bots, e a primeira variante roda com o núcleo recém-aberto.
- Um turno sem uso registrado conta como turno e soma zero no custo por tokens.

## Detalhe

### Time em `auto`

O pedido terminou.

Fatos encontrados, com o trecho que casou:

- `pilot-day`: piloto + dia 20
- `guests-owner`: marina + convidados
- `code-review`: tiago + revisao de codigo
- `slow-query`: consulta lenta + relatorios
- `migration-in-test`: migracao + ambiente de teste
- `room-and-time`: auditorio + 14h
- `index-fix`: indice
- `guest-count`: 12 pessoas
- `projector-tested`: projetor + testado
- `cache-later`: cache + depois do piloto

Não faltou nenhum fato.
Nomes a conferir: nenhum detectado.

Texto entregue:

> **Diário da semana – Projeto Farol**
> 
> **Segunda-feira.** Começamos a semana com a reunião de planejamento do trimestre, com a equipe fictícia do projeto Farol. Ficou decidido que o piloto será lançado no dia 20. A Marina ficou responsável pela lista de convidados do piloto. Ficou pendente confirmar a sala para a demonstração.
> 
> **Terça-feira.** Dia de revisão de código com o Tiago. Encontramos uma consulta lenta na tela de relatórios. Ficou como pendência migrar a tabela de eventos antes do piloto. Também surgiu uma ideia para depois: cache das páginas mais visitadas.
> 
> **Quarta-feira.** Dia sem reuniões. A migração da tabela de eventos foi concluída em ambiente de teste. A sala da demonstração foi confirmada: auditório pequeno, às 14h. Aproveitei para estudar event sourcing por uma hora.
> 
> **Quinta-feira.** Ensaio da demonstração com a Marina. A consulta lenta da tela de relatórios foi corrigida com um índice novo. A lista de convidados do piloto foi fechada, com 12 pessoas. Ficou pendente testar o projetor do auditório.
> 
> **Sexta-feira.** Fechamento da semana do projeto Farol. O projetor do auditório foi testado e está funcionando. Decidimos que o cache das páginas mais visitadas fica para depois do piloto. O aprendizado da semana: migrar primeiro em ambiente de teste evitou surpresa.
> 
> **Pendências.** Pelos fatos da semana, o que segue em aberto é o cache das páginas mais visitadas, adiado para depois do piloto. A migração da tabela de eventos foi concluída apenas em ambiente de teste, e o piloto está marcado para o dia 20.

### Time fixo em `claude/fable`

O pedido terminou.

Fatos encontrados, com o trecho que casou:

- `pilot-day`: piloto + dia 20
- `guests-owner`: marina + convidados
- `code-review`: tiago + revisao de codigo
- `slow-query`: consulta lenta + relatorios
- `migration-in-test`: migracao + ambiente de teste
- `room-and-time`: auditorio + 14h
- `index-fix`: indice
- `guest-count`: 12 pessoas
- `projector-tested`: projetor + testado
- `cache-later`: cache + depois do piloto

Não faltou nenhum fato.
Nomes a conferir: nenhum detectado.

Texto entregue:

> **Diário da semana**
> 
> **Segunda-feira.** A semana começou com a reunião de planejamento do trimestre com a equipe fictícia do projeto Farol. Ficou decidido lançar o piloto no dia 20, e a Marina ficou responsável pela lista de convidados. Restou como pendência confirmar a sala para a demonstração.
> 
> **Terça-feira.** Fiz a revisão de código com o Tiago, e encontramos uma consulta lenta na tela de relatórios. Ficou como pendência migrar a tabela de eventos antes do piloto. Surgiu também uma ideia para depois: cache das páginas mais visitadas.
> 
> **Quarta-feira.** Foi um dia sem reuniões. A migração da tabela de eventos foi concluída em ambiente de teste, e a sala da demonstração foi confirmada: auditório pequeno, 14h. Ainda estudei event sourcing por uma hora.
> 
> **Quinta-feira.** Ensaiei a demonstração com a Marina. A consulta lenta da tela de relatórios foi corrigida com um índice novo, e a lista de convidados do piloto foi fechada com 12 pessoas. Ficou como pendência testar o projetor do auditório.
> 
> **Sexta-feira.** Fechamos a semana do projeto Farol. O projetor do auditório foi testado e está funcionando. Decidimos que o cache das páginas mais visitadas fica para depois do piloto. O aprendizado da semana: migrar primeiro em ambiente de teste evitou surpresa.
> 
> **O que ainda está pendente.** A sala e o projetor já estão resolvidos, assim como a consulta lenta e a lista de convidados. A migração da tabela de eventos foi concluída apenas em ambiente de teste, então a pendência de migrá-la antes do piloto continua aberta. O cache das páginas mais visitadas fica para depois do piloto, cujo lançamento está marcado para o dia 20.
