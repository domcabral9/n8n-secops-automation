# Arquitetura

Sem banco de dados relacional pra desenhar (diferente do [`morpheus-beta`](https://github.com/domcabral9/morpheus-beta),
que tem um diagrama de modelo de dados), o equivalente aqui é o fluxo completo do pipeline: da
submissão do formulário até o parecer técnico gerado.

## Fluxo de ponta a ponta

```mermaid
flowchart TD
    A[Google Forms<br/>SecOps - Softwares Homologados] -->|onFormSubmit| B["Apps Script<br/>(apps-script/normalizacao.gs)"]
    B -->|le respostas por ID de pergunta<br/>compara contra QUESTION_ID_MAP| C[(Aba Normalizado<br/>na mesma planilha)]

    C -->|polling rowAdded| D[Google Sheets Trigger]
    D -->|linha ja normalizada,<br/>lida direto| I["Gerador de Score<br/>(nodes/risk/risk-score-generator.js)"]
    I -->|risco por criterio,<br/>dimensao Probabilidade/Impacto| J["Decisão Técnica<br/>(nodes/decision/technical-decision.js)"]
    J -->|parecer + score + classificacao| K[Copiar Template<br/>Google Drive]
    K -->|novo Doc por submissao| L[Update a document<br/>Google Docs - replaceAll]
    L --> M[Registrar Link do Parecer<br/>Google Sheets - appendOrUpdate]
    M -->|parecer_doc_url +<br/>processing_status SUCESSO| C

    I -.->|erro| N[Registrar Erro<br/>Google Sheets - update]
    J -.->|erro| N
    K -.->|erro| N
    L -.->|erro| N
    M -.->|erro| N
    L -.->|erro| O[Remover Cópia Órfã<br/>Google Drive - lixeira]
    N -->|processing_status FALHA| C

    style C fill:#1a2942,stroke:#4a7ab8,color:#e8eef7
    style L fill:#1a2942,stroke:#4a7ab8,color:#e8eef7
```

O n8n não tem nenhum node de normalização/transformação próprio: a linha que chega da aba `Normalizado`
já vem com nomes de campo limpos e fixos (trabalho do Apps Script), então o `Gerador de Score` lê o
`$json` do trigger direto. Um branch antigo de classificação (`Condição Crítica` → `App Crítico`/`App
Padrão`) foi removido - só produzia um campo `risk_flag` que nenhum node downstream consumia.

Cada linha da aba `Normalizado` é processada separadamente (os nodes de código rodam em modo "Run
Once for Each Item"): se várias submissões chegarem na mesma consulta do trigger, todas geram parecer,
e a falha de uma não derruba as outras.

Toda submissão termina com um registro na coluna `processing_status` da própria linha, no mesmo
espírito do `mapping_status` (visível onde as pessoas já olham):

- `SUCESSO <data> | v1.1`, gravado junto com o `parecer_doc_url`;
- `FALHA <data> | v1.1 | <motivo>`, gravado pelo branch de erro (linhas tracejadas) quando qualquer
  etapa falha: cálculo do score, montagem do parecer, cópia do template, preenchimento do Doc ou
  registro do link.

Se a falha for no preenchimento do Doc, a cópia recém-criada (que ficaria com os placeholders crus) vai
pra lixeira do Drive. A execução no n8n termina como sucesso, de propósito: o histórico de sucesso e
falha fica na planilha, sem depender de quem tem acesso ao log do n8n.

## Por que a normalização vive fora do n8n

A causa raiz do problema original deste projeto (ver histórico de commits e `README.md`) era um
processo manual: alguém copiava e colava as respostas do formulário pra uma aba com nomes de coluna
padronizados toda vez que o formulário mudava. Toda edição de pergunta no Google Forms reescreve o
cabeçalho da aba original com o texto completo da pergunta, desfazendo esse paste manual sem avisar
ninguém - a automação continuava rodando, só que com valores-padrão, gerando um parecer errado
silenciosamente.

A correção não foi só automatizar esse copy-paste dentro do n8n: foi mover a normalização pra uma
camada que lê pelo **ID interno de cada pergunta** (`item.getId()` no Apps Script), que sobrevive a uma
pergunta ser reescrita e só quebra se ela for de fato apagada e recriada - e mesmo nesse caso, o próprio
Apps Script detecta o desvio (`mapping_status`) em vez de falhar silenciosamente. Ver
[`docs/DEVELOPMENT.md`](./DEVELOPMENT.md#manutenção-do-formulário-runbook) pro runbook de manutenção
quando isso acontece.

## Por que um Doc novo por submissão, não um Doc fixo atualizado

O desenho original apontava sempre pro mesmo Google Doc - cada nova homologação sobrescrevia o parecer
da anterior. O desenho atual copia o template (`Copiar Template`) antes de preencher, gerando um
arquivo novo e rastreável por submissão, com o link registrado de volta na aba `Normalizado`
(`parecer_doc_url`) - existe um índice de "qual parecer corresponde a qual submissão" sem precisar abrir
pasta por pasta no Drive.

**Isso também é o motivo de reprocessamento não poder atualizar um Doc já preenchido in-place**:
`replaceAllText` da API do Google Docs só encontra o `{{placeholder}}` literal enquanto ele existe no
documento - depois de preenchido uma vez, o texto de busca não existe mais, e uma segunda passada não
tem o que substituir (falha silenciosamente, sem erro). Testado ao vivo e confirmado: um mecanismo de
correção/reprocessamento precisa sempre gerar um Doc novo (mesmo caminho de uma submissão nova), nunca
tentar reescrever o existente.

## Motor de score: Probabilidade x Impacto

O cálculo de risco dentro de `Gerador de Score` segue o mesmo padrão do motor de risco do
[`morpheus-beta`](https://github.com/domcabral9/morpheus-beta) (`risk-engine.service.ts`): cada
critério tem peso (importância) e dimensão (`PROBABILITY` ou `IMPACT`), o motor calcula uma média
ponderada de risco por dimensão e inverte pra um score de segurança (0-5, maior = mais seguro). Ver
[`docs/nodes.md`](./nodes.md) pro detalhamento de cada critério.

## O parecer é insumo pra decisão humana, não decisão autônoma

O critério de maior peso do modelo (criticidade do negócio) é 100% autodeclarado por quem preenche o
formulário - fora do controle da automação, e sujeito a erro genuíno (subestimar ou superestimar sem
perceber). O motor nunca corrige esse valor sozinho: só sinaliza divergência forte contra outros sinais
do próprio formulário (`criticality_review_flag`, ver [`docs/nodes.md`](./nodes.md)) pra um analista
revisar. O parecer gerado carrega essa mensagem de forma explícita no próprio texto - é apoio à decisão
de homologação, com a confirmação final (incluindo eventual ajuste da criticidade) cabendo sempre a uma
pessoa antes da assinatura.
