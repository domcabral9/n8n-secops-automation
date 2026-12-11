# n8n-secops-automation

Automação de homologação de risco de software para um processo corporativo real: um Google Forms
que qualquer área da empresa usa pra pedir a adoção de um novo software vira, sem trabalho manual, um
parecer técnico completo, um por submissão. Construído sozinho por um analista de Segurança da
Informação e em produção no ambiente corporativo desde a versão 1.1, projeto irmão de outro projeto
pessoal do mesmo autor sobre o mesmo
problema de risco-homologação, em stack e contexto completamente diferentes: aqui é n8n Community +
Google Workspace sobre um processo corporativo já em uso, lá é uma plataforma full-stack construída do
zero como projeto educacional.

## O que o projeto faz

1. Recebe a submissão de um formulário real de homologação (27 perguntas: identificação do software,
   licenciamento, responsabilidade, infraestrutura, controle de acesso, integrações, tratamento de
   dados).
2. Normaliza cada resposta pelo **ID interno da pergunta**, não pelo texto - sobrevive a uma pergunta
   ser reescrita, e detecta sozinho quando o mapeamento fica desatualizado (`mapping_status`) em vez de
   quebrar silenciosamente.
3. Calcula um score de risco (0-5) numa matriz **Probabilidade x Impacto**, com peso e dimensão
   configurados por critério de segurança.
4. Gera um parecer técnico completo - inclusive as observações são calculadas a partir da contribuição
   real de cada critério pra aquela submissão específica, não texto fixo repetido em todo parecer - num
   Google Doc novo por submissão, copiado de um template, com o link registrado de volta na planilha.
5. Registra o resultado de cada submissão na própria planilha (`SUCESSO` ou `FALHA`, com data, versão
   e motivo), onde quem acompanha o processo já olha. Várias submissões chegando juntas são
   processadas uma a uma, e a falha de uma não interrompe as outras.

## O problema que resolve

A versão anterior deste processo dependia de alguém copiar e colar manualmente as respostas do
formulário pra uma aba com nomes de coluna padronizados, toda vez que alguém editava uma pergunta do
Forms - porque o Google Forms reescreve o cabeçalho da aba de respostas com o texto completo da
pergunta a cada edição, desfazendo esse trabalho manual sem avisar ninguém. O motor de risco continuava
rodando normalmente, só que contra dados vazios, produzindo um parecer errado de forma silenciosa.

A correção não foi só automatizar esse copy-paste: foi eliminar a dependência do texto da pergunta por
completo, lendo pelo ID interno de cada item do formulário (estável mesmo se a pergunta for reescrita),
com um mecanismo que detecta e sinaliza qualquer desvio de mapeamento na primeira submissão seguinte -
ver [`docs/architecture.md`](./docs/architecture.md) pro raciocínio completo.

## Metodologia do motor de risco

Abordagem clássica de avaliação de risco - probabilidade x impacto, alinhada com frameworks como o
NIST SP 800-30: cada critério de segurança
(MFA, SSO, exposição à internet, controle de acesso, auditoria, criticidade do negócio, dados pessoais)
contribui, com peso próprio, pra uma das duas dimensões - **Probabilidade** (o quanto ele afeta a chance
de um incidente acontecer) ou **Impacto** (o quanto ele afeta a gravidade se acontecer) - e o resultado
final é classificado contra faixas de decisão (Homologado / Homologado com Ressalvas / Não Homologado).

Isso resolve um caso de borda real encontrado na validação: sem separar as duas dimensões, um software
crítico e exposto à internet, mas com todos os controles de segurança presentes, podia sair classificado
como risco baixo sem nenhuma ressalva - a única média ponderada permitia que bons controles "compensassem"
uma criticidade/exposição alta demais. Com a separação, o mesmo perfil corretamente sai como Homologado
com Ressalvas.

**Isenção pra software standalone**: MFA, SSO, RBAC e logs de auditoria não fazem sentido pra um
software autônomo sem contas de usuário (um leitor de PDF, um utilitário local) - o modelo original
penalizava a ausência desses controles como risco máximo, mesmo quando a pergunta simplesmente não se
aplicava. A correção suspende a penalidade só quando a hospedagem é "Standalone" **e** a resposta é
"Não"/"Não sei informar" - um software autônomo que realmente tem um desses controles (um gerenciador
de senhas local com MFA próprio, por exemplo) continua recebendo o crédito normalmente.

### Matriz validada

Todas as 5832 combinações de entrada que o motor lê são avaliadas a cada PR por
[`scripts/validate-matrix.mjs`](./scripts/validate-matrix.mjs), que checa monotonia (um controle a
mais nunca piora o resultado, criticidade maior nunca melhora), a falha fechada e casos de borda
documentados. O heatmap abaixo é gerado pelo mesmo script a partir do motor real:

![Matriz Probabilidade x Impacto](./docs/img/heatmap-probabilidade-impacto.svg)

Critérios, pesos com referência NIST, faixas, perfis de exemplo e achados conhecidos em
[`docs/methodology.md`](./docs/methodology.md).

## Evidência real

| Canvas da versão 1.1 em produção: duas submissões na mesma consulta, as duas com parecer gerado |
| --- |
| ![Canvas do n8n, versão 1.1](./docs/images/n8n-canvas-v1.1.jpg) |

O caminho principal vai do trigger ao registro do link na planilha. As saídas de erro de todos os
nodes da cadeia levam ao `Registrar Erro`, que grava a falha na linha da submissão; se a falha for no
preenchimento do Doc, o `Remover Cópia Órfã` manda a cópia incompleta pra lixeira do Drive.

Saída interna do motor de risco (texto montado pelo node Decisão Técnica, versão de 2026-09) para uma
submissão de teste real, com nome fictício e dado de contato genérico de propósito (ver
[`docs/demo-data-checklist.md`](./docs/demo-data-checklist.md)). O documento que o solicitante recebe é
o parecer formal no Google Docs, onde essas mesmas informações aparecem distribuídas nas seções do
documento:

```
PARECER TÉCNICO DE AVALIAÇÃO DE SOFTWARE

Aplicação: Higgsfield AI
Criticidade: Média
Modelo de hospedagem: SaaS

Score final (0-5, maior = mais seguro): 3.35
Classificação: Homologado com Ressalvas

Probabilidade de ocorrência: Média (2.22)
Impacto potencial: Baixo (4.27)

Principais fatores desta avaliação:
Aplicação exposta à internet, aumentando a superfície de ataque. Ausência de autenticação
centralizada (SSO).

Pontos positivos:
- Aplicação utiliza autenticação multifator (MFA).
- Aplicação possui controle de acesso baseado em papéis (RBAC).
- Aplicação mantém trilhas de auditoria (logging).
- Não há indicação de tratamento de dados pessoais.

Pontos de atenção:
- Aplicação exposta à internet, aumentando a superfície de ataque.
- Ausência de autenticação centralizada (SSO).

Recomendação:
A aplicação pode ser homologada mediante avaliação complementar e aceite dos riscos identificados.
```

O parecer formal também traz, como anexo, todas as 27 respostas do formulário agrupadas por categoria,
inclusive as que não entram no cálculo de risco.

Segundo exemplo de saída interna do motor, mostrando a isenção de software standalone em ação
(submissão real, disparada automaticamente pelo formulário, sem nenhum clique manual):

```
PARECER TÉCNICO DE AVALIAÇÃO DE SOFTWARE

Aplicação: 7-Zip
Criticidade: Baixa
Modelo de hospedagem: Standalone (instalação local, sem login)

Score final (0-5, maior = mais seguro): 5
Classificação: Homologado

Probabilidade de ocorrência: Baixa (5)
Impacto potencial: Baixo (5)

Principais fatores desta avaliação:
Nenhum fator de risco relevante identificado nos critérios avaliados.

Pontos positivos:
- Aplicação sem exposição direta à internet.
- Não há indicação de tratamento de dados pessoais.

Critérios não aplicáveis a este software:
- Autenticação multifator (MFA) não avaliada - software standalone sem superfície de autenticação.
- Autenticação centralizada (SSO) não avaliada - software standalone sem superfície de autenticação.
- Controle de acesso baseado em papéis (RBAC) não avaliado - software standalone sem contas de usuário.
- Trilhas de auditoria (logging) não avaliadas - software standalone sem contas de usuário.

Recomendação:
A aplicação atende aos critérios mínimos de segurança e pode ser homologada para uso.
```

## Arquitetura

Diagrama completo do pipeline (formulário → normalização → score → parecer) em
[`docs/architecture.md`](./docs/architecture.md). Documentação de cada script/node em
[`docs/nodes.md`](./docs/nodes.md).

## Stack

n8n (self-hosted, Docker), Google Forms/Sheets/Docs/Drive, Google Apps Script. Em produção, a
autenticação no Google é feita por Service Account, sem depender da sessão de uma pessoa.
Detalhes completos, estrutura do repositório e como acessar o ambiente em
[`docs/DEVELOPMENT.md`](./docs/DEVELOPMENT.md).

## Estrutura do repositório

```
n8n-secops-automation/
├── apps-script/     # normalização por ID de pergunta, bound ao Form
├── nodes/           # Code nodes do n8n (motor de score, geração de parecer)
├── workflows/       # workflow completo, exportado da instância real
└── docs/
```

## Status

**Versão 1.1, em produção** ([PR #14](https://github.com/domcabral9/n8n-secops-automation/pull/14)).
A versão fica carimbada no código dos nodes e em cada registro de resultado na planilha.

Dois ambientes:

- **STG**: VM local com formulário, planilha e template próprios, onde toda mudança é validada
  primeiro, inclusive com falhas forçadas de propósito.
- **PRD**: ambiente corporativo. O workflow de PRD é gerado a partir do que passou no STG, trocando
  só IDs e credencial; os IDs corporativos ficam fora deste repositório.

Pendente: validação do projeto pelo comitê interno que avalia soluções com IA.

## Contato

[domcabral@proton.me](mailto:domcabral@proton.me)
