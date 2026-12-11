# Documentação dos nodes e scripts

Uma entrada por script/node: responsabilidade, entradas, saídas, de onde é chamado. Complementa os
comentários mínimos no próprio código (só "porquê" não óbvio, conforme
[`docs/style-guide.md`](./style-guide.md)) sem duplicar o que o nome das funções já deixa claro. Cresce
junto com `nodes/`/`apps-script/` conforme forem melhorados. Ver [`docs/architecture.md`](./architecture.md)
pro fluxo completo entre essas peças.

## `apps-script/normalizacao.gs`

**O que faz**: bound ao Google Form ("SecOps - Softwares Homologados"), disparado por um trigger
instalável de `onFormSubmit`. Lê cada resposta pelo ID interno da pergunta (`item.getId()`, estável
mesmo se o texto for reescrito) via `QUESTION_ID_MAP`, e grava uma linha já normalizada na aba
`Normalizado` da mesma planilha.

**Entrada**: o evento `onFormSubmit` do Google Forms (`e.response`).

**Saída**: uma linha na aba `Normalizado`, com as colunas em `OUTPUT_COLUMNS` - timestamp, e-mail do
respondente, `mapping_status` (`OK` ou `ATENÇÃO: <detalhe>`), cada campo mapeado em `QUESTION_ID_MAP`,
`full_answers_json` (todas as respostas agrupadas por seção, usadas na seção "Respostas Completas" do
parecer) e `parecer_doc_url` (vazio até o n8n escrever de volta).

**Chamado por**: o próprio Google Forms, não pelo n8n. O n8n só lê o resultado (via `Google Sheets
Trigger`, ver abaixo).

**Mecanismo de detecção de desvio** (`checkMappingDrift_`): compara os IDs em `QUESTION_ID_MAP` contra
os IDs reais das perguntas do formulário nesse exato momento. Uma pergunta mapeada que sumiu, ou uma
pergunta nova sem mapeamento, vira `ATENÇÃO: ...` na própria linha - visível na primeira submissão
depois da mudança, em vez de silencioso. Ver [`docs/DEVELOPMENT.md`](./DEVELOPMENT.md#manutenção-do-formulário-runbook)
pro runbook de manutenção.

## `nodes/risk/risk-score-generator.js` (Code node "Gerador de Score")

**O que faz**: calcula Probabilidade, Impacto e o score final (0-5, maior = mais seguro) a partir dos
campos normalizados. Cada critério (`RISK_CRITERIA`) tem peso e dimensão (`PROBABILITY` ou `IMPACT`):

| Critério | Peso | Dimensão |
|---|---|---|
| Criticidade do software | 2.0 | IMPACT |
| MFA ausente | 2.0 | PROBABILITY |
| Exposição à internet | 1.5 | PROBABILITY |
| Dados pessoais | 1.5 | IMPACT |
| SSO ausente | 1.0 | PROBABILITY |
| RBAC ausente | 1.0 | IMPACT |
| Auditoria ausente | 1.0 | IMPACT |

Risco por critério numa escala uniforme 0 (seguro) a 5 (risco máximo). Média ponderada calculada por
dimensão e no total, depois invertida (`5 - risco`) pra um score de segurança. Faixas de classificação
reaproveitadas do `risk-engine.service.ts` do [`morpheus-beta`](https://github.com/domcabral9/morpheus-beta)
(mesma escala 0-5): `probability_level`/`impact_level` em 1.66/3.33, `recommendation` em 3.0/4.0.

**Isenção pra software standalone**: quando `infra_hosting` é `"Standalone (instalação local, sem
login)"`, os critérios MFA/SSO/RBAC/Auditoria ficam `applicable: false` (excluídos do cálculo, nem
somam como risco nem como seguro) **se e somente se** a resposta não for "Sim" - um software autônomo
que genuinamente tem um desses controles (ex.: um gerenciador de senhas local com MFA próprio) continua
recebendo o crédito normalmente. `weightedAverageRisk` filtra por `applicable !== false` antes de somar
peso/risco, tanto por dimensão quanto no total.

**Entrada**: o item vindo de "Normalização" (via "Condição Crítica" → "App Crítico"/"App Padrão") - os
campos limpos já gravados pelo Apps Script.

**Saída**: o item original, mais `normalized` (booleanos/strings interpretados), `analysis`
(`risk_score`, `risk_level`, `recommendation`, `probability_score`, `probability_level`, `impact_score`,
`impact_level`) e `debug_score` (`criteria` com peso/dimensão/risco de cada um, usado por "Decisão
Técnica" pra ranquear os fatores que mais pesaram).

**Chamado por**: o node "App Crítico"/"App Padrão" no workflow (`Software Risk Assessment`).

## `nodes/decision/technical-decision.js` (Code node "Decisão Técnica")

**O que faz**: monta o texto do parecer técnico a partir do que "Gerador de Score" já calculou. Não
recalcula score nem normaliza nada - qualquer critério novo entra no Gerador de Score primeiro. Ranqueia
os critérios por contribuição real pro score (peso × risco, de `debug_score.criteria`) pra gerar
observações data-driven por submissão, em vez de texto fixo repetido em todo parecer - mesmo princípio
do `computeTopRiskFactors` do [`morpheus-beta`](https://github.com/domcabral9/morpheus-beta)
(`opinion-methodology.util.ts`). Monta também a seção "Respostas Completas" a partir de
`full_answers_json` (gerado pelo Apps Script), garantindo que nenhuma resposta coletada fica de fora do
parecer. A criticidade entra no ranking como qualquer outro critério: sendo o de maior peso, é ela que
costuma aparecer primeiro em "Principais fatores" quando o software é Alto/Crítico. Quando aparece ali, o
texto explica por que pesa (maior peso do modelo, 3,0, dimensão Impacto) e quanto do risco calculado ela
representa naquela submissão.

Todo texto que chega ao Doc segue o registro de documento técnico formal: frases completas, sem quebra
de linha solta no início ou no fim do campo, e a mesma terminologia da seção "Metodologia de Avaliação
Técnica" do template (ex.: "controle de acesso por papéis (RBAC)", "trilhas de auditoria (logs)").

**Entrada**: a saída de "Gerador de Score".

**Saída**: o item original, mais os campos que preenchem o parecer formal no Google Docs, seção a
seção: `risk_score`, `risk_level`, `recommendation`, `probability_score`/`probability_level`,
`impact_score`/`impact_level`, `principais_fatores` (lista com os até 2 fatores de maior contribuição),
listas prontas `pontos_positivos_texto`, `pontos_atencao_texto`, `riscos_criticos_texto`,
`nao_aplicaveis_texto` e `avisos_texto` (cada uma com uma frase própria quando vazia, ex.: "Nenhum
risco crítico foi identificado."), `recomendacao_texto` (uma frase por classificação, sempre
apresentada como classificação sugerida e com a decisão atribuída ao analista; `Revisão Manual
Necessária` ou qualquer valor desconhecido gera texto sem classificação sugerida), `aviso_insumo`, e
respostas do formulário já formatadas (`integracoes_texto` no formato "Sim, via API. Sistemas
integrados: ...", `dados_protegidos_texto`, `hospedagem_texto`, `controle_perfis_texto`, "Não
informado" quando vazias). `avisos_texto` reúne erro de cálculo, sinal de revisão de criticidade
declarada e criticidade não informada. `analysis_status` sai sempre como "Aguardando revisão do analista": o
parecer é insumo, a decisão é humana. `calculation_error` fica vazio quando o cálculo está ok.
`technical_opinion` continua sendo gerado como saída interna do motor (é o texto dos exemplos do
README), mas não vai mais pro Doc.

**Chamado por**: o node "Gerador de Score" no workflow.

## Nodes nativos do n8n (sem código próprio no repo)

Parâmetros de cada um vivem só em `workflows/software-risk-assessment.json` (exportado da instância) -
não há arquivo fonte separado, então a documentação aqui é a fonte de verdade sobre o que cada um faz.

O workflow tem 8 nodes: uma cadeia principal de 6 (`Trigger → Gerador de Score → Decisão Técnica →
Copiar Template → Update a document → Registrar Link do Parecer`) e um branch de erro de 2
(`Registrar Erro` e `Remover Cópia Órfã`). O `Registrar Erro` recebe a saída de erro dos outros 5
nodes da cadeia (os 2 de código e os 3 que chamam APIs do Google). Desde a versão 1.1 cada linha é
processada separadamente: os nodes de código rodam em modo "Run Once for Each Item" e retornam um
objeto, não uma lista. No modo "Run Once for All Items", `$json` é sempre o primeiro item, então
várias linhas na mesma consulta do trigger geravam parecer só pra primeira. Não há node de normalização/
transformação no n8n - a linha lida da aba `Normalizado` já vem limpa do Apps Script, o `Gerador de
Score` lê o `$json` do trigger direto. Um branch antigo de classificação (`Condição Crítica` → `App
Crítico`/`App Padrão`) foi removido na auditoria de 2026-09-10: só setava um campo `risk_flag` que
nenhum node consumia.

| Node | Tipo | O que faz |
|---|---|---|
| Google Sheets Trigger | `googleSheetsTrigger` | Consulta a aba `Normalizado` a cada 5 minutos e dispara em `rowAdded`. Uma consulta pode trazer várias linhas de uma vez. |
| Copiar Template | Google Drive (`copy`) | Copia o Doc-template pra um arquivo novo por submissão, nome dinâmico (`Parecer Técnico - {{app_name}} - {{form_timestamp}}`). |
| Update a document | Google Docs (`update`) | Find-and-replace de cada `{{campo}}` no Doc recém-copiado, usando `$('Decisão Técnica').item.json.<campo>` explícito (nunca `$json` bare - ver `docs/DEVELOPMENT.md` pro porquê). |
| Registrar Link do Parecer | Google Sheets (`appendOrUpdate`) | Escreve `parecer_doc_url` e `processing_status = "SUCESSO <data> \| v1.1"` de volta na linha correspondente da aba `Normalizado`, casando por `form_timestamp`. |
| Registrar Erro | Google Sheets (`update`) | Recebe a saída de erro (`onError: continueErrorOutput`) de Gerador de Score, Decisão Técnica, Copiar Template, Update a document e Registrar Link do Parecer. Grava `processing_status = "FALHA <data> \| v1.1 \| <mensagem>"` na linha da submissão, casando `form_timestamp` via `$('Google Sheets Trigger').item` (o item da própria linha que falhou, não o primeiro da execução). Usa `update`, não `appendOrUpdate`: sem linha correspondente ele não faz nada, então nunca cria linha nova (o que redispararia o trigger em loop). |
| Remover Cópia Órfã | Google Drive (`deleteFile`, `deletePermanently: false`) | Recebe a saída de erro do Update a document e manda pra lixeira do Drive a cópia recém-criada, que ficaria com os placeholders crus. `onError: continueRegularOutput`: se a remoção falhar, o erro original continua registrado pelo Registrar Erro. |

A execução no n8n termina como sucesso mesmo quando uma linha falha, de propósito: o histórico de
sucesso e falha de cada submissão fica na coluna `processing_status` da planilha. A versão do workflow
(`1.1`) está carimbada no cabeçalho dos dois arquivos em `nodes/`, na constante `WORKFLOW_VERSION` (que
sai no campo `workflow_version` de cada item) e no texto do `processing_status`.

**Falha fechada no cálculo**: se o Gerador de Score não conseguir encaixar o score final em nenhuma
faixa (por exemplo, `NaN` vindo de um dado quebrado), a classificação vira `Revisão Manual Necessária`
e o parecer avisa explicitamente, em vez de cair na faixa mais favorável. O mesmo acontece quando um
campo obrigatório do motor chega vazio (ou a criticidade vem fora das 4 opções): o Gerador de Score
devolve `missing_fields` e `missing_fields_warning`, e a Decisão Técnica coloca o aviso na seção
"Avisos" do parecer. A Decisão Técnica trata cada
classificação com um caso explícito: uma classificação desconhecida gera texto pedindo revisão manual,
nunca texto de aprovação.
