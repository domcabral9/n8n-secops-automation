# Metodologia do motor de risco

Este documento explica como o node "Gerador de Score" ([`nodes/risk/risk-score-generator.js`](../nodes/risk/risk-score-generator.js))
transforma as respostas do formulário de homologação num score de 0 a 5 e numa classificação final.
Todos os números abaixo saem do motor real: o script [`scripts/validate-matrix.mjs`](../scripts/validate-matrix.mjs)
carrega o mesmo arquivo que roda no n8n, avalia todas as combinações de entrada possíveis e checa as
propriedades descritas na seção [Validação automática](#validação-automática). Se o motor mudar, o
script (e o CI) acusa qualquer divergência com o que está escrito aqui.

## Ideia geral

A abordagem é a clássica de avaliação de risco (probabilidade x impacto, na linha do NIST SP 800-30):

- cada critério recebe um **risco** de 0 (seguro) a 5 (risco máximo) a partir da resposta do formulário;
- cada critério tem um **peso** (importância relativa) e uma **dimensão**: Probabilidade (afeta a chance
  de um incidente acontecer) ou Impacto (afeta a gravidade se ele acontecer);
- o motor calcula a média ponderada do risco e inverte (`5 - risco`) para chegar num score de
  segurança, em que **maior é mais seguro**.

## Critérios

| Critério | Campo do formulário | Dimensão | Peso | Risco | Referência NIST |
|---|---|---|---|---|---|
| Criticidade para a operação | `app_criticality` | Impacto | 3.0 | Crítica 5, Alta 4, Média 2, Baixa 0 | FIPS 199 / SP 800-53 Rev 5: a categorização do sistema define toda a linha de base de controles |
| Dados pessoais | `data_personal_data` | Impacto | 2.0 | Sim 5, Não 0 | SP 800-122: confidencialidade de PII como categoria de dano própria |
| MFA | `sec_mfa` | Probabilidade | 2.0 | Sim 0, Não 5 | SP 800-53 IA-2(1)/(2), exigido a partir da linha de base Moderada |
| Exposição à internet | `infra_internet_exposed` | Probabilidade | 1.5 | Sim 5, Não 0 | Interpretação do projeto (superfície de ataque); o controle mais próximo é SC-7 |
| RBAC | `sec_role_based_access` | Impacto | 1.5 | Sim 0, Não 5 | SP 800-53 AC-6 (privilégio mínimo), mesma linha de base do MFA |
| SSO | `sec_sso` | Probabilidade | 1.0 | Sim 0, Não 5 | Interpretação do projeto (identidade centralizada); relacionado a IA-2 e AC-2 |
| Auditoria (logs) | `sec_audit_logging` | Impacto | 1.0 | Sim 0, Não 5 | SP 800-53 AU-2, exigido já na linha de base Baixa |

Nenhuma norma NIST atribui peso numérico a controles. Os pesos são a interpretação do projeto sobre o
grau de exigência de cada controle nas linhas de base do NIST, e o raciocínio de cada um está
comentado no próprio motor.

RBAC e auditoria entram em Impacto de propósito: eles não mudam a chance de um comprometimento, mas
limitam o tamanho do estrago e aceleram a detecção e a resposta depois dele.

As perguntas booleanas são um radio fechado `Sim / Não / Não sei informar`. Só `Sim` conta como
verdadeiro; `Não sei informar` segue exatamente o caminho de `Não` (propriedade checada pelo script).

## Como o score é calculado

```
risco_total     = soma(risco_i x peso_i) / soma(peso_i)      (só critérios aplicáveis)
score           = 5 - risco_total                            (arredondado a 2 casas)
probabilidade   = 5 - média ponderada só dos critérios de Probabilidade
impacto         = 5 - média ponderada só dos critérios de Impacto
```

Com todos os critérios aplicáveis, a soma dos pesos é 12 (Probabilidade 4.5, Impacto 7.5).

### Isenção de software standalone

Quando a hospedagem é `Standalone (instalação local, sem login)`, MFA, SSO, RBAC e auditoria com
resposta `Não`/`Não sei informar` deixam de entrar no cálculo: a pergunta não se aplica a um
utilitário sem contas de usuário. Um `Sim` real continua contando como crédito (um gerenciador de
senhas local com MFA próprio, por exemplo). Exposição, dados pessoais e criticidade sempre entram.

## Faixas de classificação

A classificação final vem de uma faixa única sobre o score total:

| Score | Classificação | Nível de risco |
|---|---|---|
| 3.50 a 5.00 | Homologado | Baixo |
| 3.00 a 3.49 | Homologado com Ressalvas | Médio |
| 0.00 a 2.99 | Não Homologado | Alto |

O corte de Homologado em 3.5 é uma decisão de apetite de risco, ajustada depois de validar perfis
reais (o valor inicial, 4.0, reprovava demais na prática). Probabilidade e Impacto têm faixas próprias
(Alta/Média/Baixa e Alto/Médio/Baixo, cortes em 1.67 e 3.34) e aparecem no parecer como diagnóstico:
eles explicam o resultado, mas a decisão sai do score total.

## Matriz Probabilidade x Impacto

O heatmap abaixo distribui os 512 perfis distintos possíveis (4 criticidades x 2 hospedagens x 2^6
respostas booleanas) pelas células da matriz. Cada célula mostra quantos perfis caem nela, o score
médio e quantos saem em cada classificação; a cor indica a fração de Não Homologados.

![Matriz Probabilidade x Impacto](./img/heatmap-probabilidade-impacto.svg)

Leitura rápida: tudo que cai em Impacto Alto sai Não Homologado (com uma única exceção com
ressalvas), e a célula Probabilidade Baixa x Impacto Baixo é 100% Homologado. As células do meio
misturam as três classificações, o que é esperado: a grade é diagnóstica, e dois perfis na mesma
célula podem ficar em lados diferentes do corte de 3.5.

Para regenerar o SVG depois de mudar o motor:

```bash
node scripts/validate-matrix.mjs --svg docs/img/heatmap-probabilidade-impacto.svg
```

### Perfis de exemplo

Posição de alguns perfis reais do conjunto de casos de borda. O eixo é o **risco** de cada dimensão
(`(5 - score) / 5`), então canto superior direito é o pior lugar. Pontos com risco 0 numa dimensão
foram afastados um pouco do eixo (0.02 a 0.06) para ficarem visíveis e sem sobreposição.

```mermaid
quadrantChart
    title Perfis de exemplo na matriz de risco
    x-axis Probabilidade baixa --> Probabilidade alta
    y-axis Impacto baixo --> Impacto alto
    quadrant-1 Risco alto nas duas dimensões
    quadrant-2 Impacto alto
    quadrant-3 Risco baixo
    quadrant-4 Probabilidade alta
    Melhor caso Baixa com controles: [0.02, 0.02]
    Utilitário standalone Média com MFA: [0.02, 0.24]
    SaaS Média exposto sem SSO: [0.56, 0.16]
    SaaS Crítica com controles: [0.04, 0.40]
    Crítica exposta com controles: [0.33, 0.40]
    Crítica exposta com PII e controles: [0.33, 0.67]
    Standalone Crítica sem PII: [0.06, 0.60]
    Pior caso: [0.98, 0.98]
```

| Perfil | Score | Classificação |
|---|---|---|
| Baixa, todos os controles, sem exposição nem dados pessoais | 5.00 | Homologado |
| Standalone, Média, MFA próprio | 4.29 | Homologado |
| SaaS, Média, exposto, sem SSO | 3.46 | Homologado com Ressalvas |
| SaaS, Crítica, todos os controles, sem exposição | 3.75 | Homologado |
| Crítica, exposta, todos os controles | 3.13 | Homologado com Ressalvas |
| Crítica, exposta, dados pessoais, todos os controles | 2.29 | Não Homologado |
| Standalone, Crítica, sem exposição nem dados pessoais | 2.69 | Não Homologado (criticidade sinalizada para revisão) |
| Crítica, exposta, dados pessoais, nenhum controle | 0.00 | Não Homologado |

O caso "Crítica, exposta, todos os controles" é o que motivou a separação em duas dimensões: sem ela,
bons controles compensavam uma criticidade e uma exposição altas e o perfil saía aprovado sem
ressalva.

## Falha fechada (fail-closed)

Se o score calculado não for um número finito (um campo quebrado que vire `NaN`, por exemplo), o motor
não escolhe uma faixa por padrão. A classificação vira **Revisão Manual Necessária**, o nível de risco
e os níveis de Probabilidade/Impacto viram **Indeterminado**, e o parecer carrega uma mensagem de erro
explícita pedindo revisão do cálculo antes de qualquer decisão. Antes dessa mudança, o fallback era a
última faixa da lista (a mais favorável): um erro silencioso no cálculo virava aprovação.

O script de validação força esse caminho injetando `NaN` no cálculo e confere que os 512 perfis caem
em Revisão Manual Necessária.

## Validação automática

`node scripts/validate-matrix.mjs` roda no CI em todo PR (`.github/workflows/style-check.yml`) e sai
com erro se alguma propriedade bloqueante quebrar:

| Propriedade | Situação no motor atual |
|---|---|
| Todo perfil completo (5832, incluindo `Não sei informar`) cai numa faixa válida, sem fail-closed | OK |
| Adicionar um controle nunca piora score, probabilidade, impacto nem classificação | OK |
| Remover exposição ou dados pessoais nunca piora o resultado | OK |
| Subir a criticidade nunca melhora o resultado | OK |
| `Não sei informar` dá o mesmo resultado que `Não` | OK |
| Score não finito sempre cai em Revisão Manual Necessária | OK |
| Casos de borda da tabela acima dão o resultado documentado | OK |
| Campo obrigatório ausente cai em fail-closed | Violada (achado conhecido) |
| Campo obrigatório ausente nunca sai Homologado | Violada (achado conhecido) |

Distribuição atual sobre os 512 perfis distintos: 131 Homologado (25.6%), 85 Homologado com
Ressalvas (16.6%), 296 Não Homologado (57.8%).

### Achados conhecidos

**Campo ausente é classificado normalmente.** O fail-closed do motor cobre só score não finito. Um
campo obrigatório vazio ou ausente é convertido num valor padrão e o perfil segue para uma faixa
comum, inclusive Homologado:

| Campo ausente | Tratado como |
|---|---|
| Criticidade | risco 3 fixo (entre Média e Alta) |
| Hospedagem | hospedagem não standalone |
| Exposição à internet | `Não` (sem exposição) |
| Dados pessoais | `Não` (sem dados pessoais) |
| MFA, SSO, RBAC, auditoria | `Não` (controle ausente) |

Para os controles e para a hospedagem o padrão é conservador. Para exposição e dados pessoais ele é
o mais favorável possível: um formulário que perdeu essas respostas é tratado como um software
interno sem dado pessoal. Na prática, o `mapping_status` do Apps Script já sinaliza quando o
mapeamento de perguntas do formulário sai do lugar, então o caminho mais provável até aqui é coberto
fora do motor. Ainda assim, a correção no próprio motor (tratar campo obrigatório
ausente como fail-closed) é uma decisão em aberto e fica fora do escopo deste documento. Até lá, as duas propriedades
estão listadas em `KNOWN_ISSUES` no script: aparecem como violadas na saída sem derrubar o CI, e
`--strict` as transforma em falha. Quando o motor for corrigido, o script avisa para retirar as
entradas da lista.

**Standalone concentra o peso na criticidade.** Ao excluir MFA, SSO, RBAC e auditoria, o peso relativo
da criticidade sobe. Um software standalone Crítico sem exposição e sem dados pessoais sai Não
Homologado (2.69), enquanto um SaaS Crítico com todos os controles e sem exposição sai Homologado
(3.75). As propriedades de monotonia continuam valendo (nenhuma resposta melhor piora o resultado);
o efeito vem de comparar perfis com conjuntos de critérios diferentes. Esse perfil específico também
dispara o aviso de criticidade incoerente (`criticality_review_flag`), que pede revisão humana da
criticidade declarada.
