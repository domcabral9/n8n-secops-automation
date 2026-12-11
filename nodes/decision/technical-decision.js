/**
 * Node: Decisão Técnica
 * Workflow: Software Risk Assessment
 *
 * Consome os dados já normalizados e pontuados pelo "Gerador de Score" e
 * monta o parecer técnico. Não recalcula score nem realiza normalização
 * adicional - qualquer critério novo entra no "Gerador de Score" primeiro.
 *
 * Todo texto gerado aqui vai para um documento técnico formal (Google Doc
 * preenchido campo a campo): registro formal, frases completas, sem quebras
 * de linha soltas no início ou no fim de cada campo, e a mesma terminologia
 * da seção "Metodologia de Avaliação Técnica" do template.
 *
 * Versão 1.1 (PR #14: https://github.com/domcabral9/n8n-secops-automation/pull/14).
 * Modo do node no n8n: "Run Once for Each Item". Cada linha da aba Normalizado
 * é processada separadamente e o node retorna um objeto (não uma lista).
 */

// Versão do workflow, gravada em cada saída (campo workflow_version).
const WORKFLOW_VERSION = '1.1';

const data = $json;

const normalized = data.normalized || {};
const analysis = data.analysis || {};
const debug = data.debug_score || {};

const criteriaByKey = {};
(debug.criteria || []).forEach((c) => {
  criteriaByKey[c.key] = c;
});

// Sem o dado de criticidade, assume risco maximo (falha fechada), igual ao
// fallback do proprio Gerador de Score pra dado ausente.
const criticalityRisk = criteriaByKey.criticality ? criteriaByKey.criticality.risk : 5;
const criticalityWeight = criteriaByKey.criticality ? criteriaByKey.criticality.weight : 3;
const criticalityKnown = ['baixa', 'média', 'alta', 'crítica'].includes((normalized.criticality || '').toLowerCase());

function formatDecimal(value, digits) {
  return Number(value).toFixed(digits).replace('.', ',');
}

// Parcela do risco calculado que vem de cada criterio (peso x risco sobre a
// soma de todos os criterios aplicaveis) - usada so no texto, pra explicar
// por que a criticidade pesa tanto quando ela e um dos fatores principais.
const totalContribution = (debug.criteria || [])
  .filter((c) => c.applicable !== false)
  .reduce((sum, c) => sum + c.weight * c.risk, 0);

function shareOfRisk(contribution) {
  if (!Number.isFinite(contribution) || !Number.isFinite(totalContribution) || totalContribution <= 0) return null;
  return Math.round((contribution / totalContribution) * 100);
}

const criticalityDeclared = criticalityKnown
  ? `Criticidade do software para a operação declarada como ${normalized.criticality}`
  : 'Criticidade do software para a operação não informada no formulário';

const criticalityPositiveText = `${criticalityDeclared}, o que limita o impacto de um eventual incidente sobre a operação.`;
const criticalityNegativeText = criticalityKnown
  ? `${criticalityDeclared} (critério de maior peso do modelo, ${formatDecimal(criticalityWeight, 1)}).`
  : `${criticalityDeclared}. Na ausência do dado, o modelo atribui risco moderado-alto ao critério de maior peso (${formatDecimal(criticalityWeight, 1)}).`;

/**
 * Versao estendida do texto de criticidade, usada só em "Principais fatores":
 * quando a criticidade está entre os fatores que mais pesaram, o parecer
 * precisa dizer explicitamente por que ela pesa (maior peso do modelo,
 * dimensão de Impacto) e quanto do risco calculado ela representa.
 */
function criticalityFactorText() {
  const share = shareOfRisk(criticalityWeight * criticalityRisk);
  const shareText = share === null ? '' : ` Nesta avaliação, a criticidade responde por ${share}% do risco calculado.`;
  const why = `A criticidade é o critério de maior peso do modelo (${formatDecimal(criticalityWeight, 1)}, dimensão Impacto), porque determina a extensão do dano à operação caso o software seja comprometido ou fique indisponível.`;

  if (!criticalityKnown) {
    return `${criticalityDeclared}. ${why} Na ausência do dado, o modelo atribui risco moderado-alto a esse critério, o que reduz o score final até que a criticidade seja confirmada pelo analista.${shareText}`;
  }
  return `${criticalityDeclared}. ${why}${shareText}`;
}

/**
 * Cada critério com sua contribuição real pro score final (peso × risco
 * individual, já calculados pelo Gerador de Score) - usado pra ranquear os
 * fatores que mais pesaram nesta submissão específica, em vez de textos
 * fixos repetidos em todo parecer. `positive` é o sentido em que o critério
 * reduz risco (ex.: MFA presente, exposição ausente).
 */
const STANDALONE_NOTE = 'software standalone (instalação local, sem login)';

const CRITERIA = [
  {
    // Criterio de maior peso do modelo - precisa entrar no ranking, senao um
    // software Critico nunca teria a criticidade citada entre os fatores
    // principais, mesmo sendo o que mais pesou no score.
    key: 'criticality',
    positive: criticalityRisk === 0,
    positiveText: criticalityPositiveText,
    negativeText: criticalityNegativeText,
    factorText: criticalityFactorText(),
    critical: criticalityRisk >= 4
  },
  {
    key: 'mfa',
    positive: normalized.mfa,
    positiveText: 'A aplicação utiliza autenticação multifator (MFA).',
    negativeText: 'Ausência de autenticação multifator (MFA), o que aumenta a probabilidade de acesso indevido a partir de credenciais comprometidas.',
    naoAplicavelText: `Autenticação multifator (MFA): não avaliada, por se tratar de ${STANDALONE_NOTE}.`,
    critical: true
  },
  {
    key: 'sso',
    positive: normalized.sso,
    positiveText: 'A aplicação é integrada à autenticação centralizada (SSO).',
    negativeText: 'Ausência de autenticação centralizada (SSO), o que dificulta a gestão e a revogação de acessos.',
    naoAplicavelText: `Autenticação centralizada (SSO): não avaliada, por se tratar de ${STANDALONE_NOTE}.`
  },
  {
    key: 'rbac',
    positive: normalized.rbac,
    positiveText: 'A aplicação possui controle de acesso por papéis (RBAC).',
    negativeText: 'Controle de acesso por papéis (RBAC) não identificado, o que amplia o alcance de uma conta comprometida.',
    naoAplicavelText: `Controle de acesso por papéis (RBAC): não avaliado, por se tratar de ${STANDALONE_NOTE}.`
  },
  {
    key: 'audit',
    positive: normalized.audit,
    positiveText: 'A aplicação mantém trilhas de auditoria (logs).',
    negativeText: 'Ausência de trilhas de auditoria (logs), o que dificulta a detecção e a investigação de incidentes.',
    naoAplicavelText: `Trilhas de auditoria (logs): não avaliadas, por se tratar de ${STANDALONE_NOTE}.`
  },
  {
    key: 'internet_exposed',
    positive: !normalized.internet_exposed,
    positiveText: 'A aplicação não possui exposição direta à internet.',
    negativeText: 'A aplicação possui exposição direta à internet, o que amplia a superfície de ataque.'
  },
  {
    key: 'personal_data',
    positive: !normalized.personal_data,
    positiveText: 'Não há indicação de tratamento de dados pessoais.',
    negativeText: 'A aplicação realiza tratamento (processamento ou armazenamento) de dados pessoais.'
  }
];

const ranked = CRITERIA.map((c) => {
  const info = criteriaByKey[c.key] || { weight: 0, risk: 0, applicable: true };
  return { ...c, applicable: info.applicable !== false, contribution: info.weight * info.risk };
}).sort((a, b) => b.contribution - a.contribution);

const pontos_positivos = [];
const pontos_atencao = [];
const riscos_criticos = [];
const nao_aplicaveis = [];

ranked.forEach((c) => {
  if (!c.applicable) {
    nao_aplicaveis.push(c.naoAplicavelText);
  } else if (c.positive) {
    pontos_positivos.push(c.positiveText);
  } else if (c.critical) {
    riscos_criticos.push(c.negativeText);
  } else {
    pontos_atencao.push(c.negativeText);
  }
});

const topRiscos = ranked.filter((c) => c.applicable && !c.positive).slice(0, 2);
// Fora a criticidade (que tem texto estendido proprio), o item em "Principais
// fatores" ganha a parcela do risco que ele representa - assim nao repete, com
// as mesmas palavras, a frase que aparece em "Pontos de atenção" ou "Riscos
// críticos".
function factorTextWithShare(c) {
  if (c.factorText) return c.factorText;
  const share = shareOfRisk(c.contribution);
  return share === null
    ? c.negativeText
    : `${c.negativeText} Nesta avaliação, esse critério responde por ${share}% do risco calculado.`;
}
const principaisFatoresItens = topRiscos.map(factorTextWithShare);

/**
 * Todas as respostas do formulário, agrupadas por seção (gerado pelo
 * Apps Script em full_answers_json) - garante que nenhuma resposta coletada
 * fica de fora do parecer, mesmo a que não entra no cálculo de risco.
 */
function buildFullAnswersText(json) {
  if (!json) return '';

  let sections;
  try {
    sections = JSON.parse(json);
  } catch (error) {
    return '';
  }

  return sections
    .filter((section) => section.answers && section.answers.length > 0)
    .map((section) => {
      const lines = section.answers
        .map((a) => `- ${a.question}: ${a.answer}`)
        .join('\n');
      return `${section.section}\n${lines}`;
    })
    .join('\n\n');
}

const full_answers_text = buildFullAnswersText(data.full_answers_json);

/**
 * Campos separados pro documento formal do parecer: cada secao do template
 * recebe o seu pedaco, em vez de um bloco de texto unico. Lista vazia vira
 * uma frase completa propria da secao.
 */
function bulletList(items, emptyText) {
  return items.length > 0 ? items.map((item) => `- ${item}`).join('\n') : emptyText;
}

function answerOr(value) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return text === '' ? 'Não informado' : text;
}

const avisos = [];
const missingFields = Array.isArray(analysis.missing_fields) ? analysis.missing_fields : [];
if (analysis.missing_fields_warning) avisos.push(analysis.missing_fields_warning);
if (analysis.calculation_error) avisos.push(analysis.calculation_error);
if (analysis.criticality_review_flag) avisos.push(analysis.criticality_review_flag);
if (!criticalityKnown && !missingFields.includes('app_criticality')) {
  avisos.push('A criticidade do software para a operação não foi informada no formulário. O analista deve confirmá-la antes da assinatura, pois ela é o critério de maior peso do modelo.');
}

/**
 * Seções do template que têm conteúdo nesta submissão, citadas pela
 * recomendação pra orientar o analista sobre onde estão os riscos.
 */
const secoesComRisco = [];
if (riscos_criticos.length > 0) secoesComRisco.push('"Riscos críticos"');
if (pontos_atencao.length > 0) secoesComRisco.push('"Pontos de atenção"');
const referenciaRiscos = secoesComRisco.length > 0
  ? `nas seções ${secoesComRisco.join(' e ')}`
  : 'neste parecer';

let recomendacao_texto;
switch (analysis.recommendation) {
  case 'Não Homologado':
    recomendacao_texto = `Classificação sugerida: Não Homologado, com score final abaixo de 3,0. A aplicação apresenta riscos de segurança relevantes, e a recomendação é não homologá-la até a adequação dos controles apontados ${referenciaRiscos}. A decisão final cabe ao analista responsável.`;
    break;

  case 'Homologado com Ressalvas':
    recomendacao_texto = `Classificação sugerida: Homologado com Ressalvas, com score final entre 3,0 e 3,49. Caso o analista responsável decida pela homologação, ela deve ser condicionada ao aceite formal dos riscos apontados ${referenciaRiscos} ou a um plano de adequação dos controles correspondentes.`;
    break;

  case 'Homologado':
    recomendacao_texto = 'Classificação sugerida: Homologado, com score final entre 3,5 e 5,0. A aplicação atende aos critérios mínimos de segurança do modelo de avaliação. A homologação para uso depende da revisão e da decisão do analista responsável.';
    break;

  // Falha fechada: 'Revisão Manual Necessária' ou qualquer classificacao
  // desconhecida/ausente nunca vira texto de aprovacao por padrao.
  default:
    recomendacao_texto = 'Não foi possível determinar uma classificação automática para esta submissão (ver seção "Avisos"). Nenhuma classificação deve ser considerada sugerida: a avaliação deve ser conduzida integralmente pelo analista responsável.';
}

const aviso_insumo = 'Este parecer foi gerado automaticamente a partir das respostas do formulário e constitui insumo para a decisão de homologação. A classificação apresentada é uma sugestão do modelo de avaliação; a decisão final, incluindo eventual ajuste da criticidade declarada, cabe ao analista responsável, mediante revisão e assinatura deste documento.';

const principais_fatores = principaisFatoresItens.length > 0
  ? bulletList(principaisFatoresItens)
  : 'Nenhum fator de risco relevante foi identificado nos critérios avaliados.';

let parecer = `PARECER TÉCNICO DE AVALIAÇÃO DE SOFTWARE

Aplicação: ${normalized.app_name}
Criticidade: ${normalized.criticality}
Modelo de hospedagem: ${normalized.hosting}

Score final (0 a 5, maior = mais seguro): ${analysis.risk_score}
Classificação sugerida: ${analysis.recommendation}
Probabilidade de ocorrência: ${analysis.probability_level} (${analysis.probability_score})
Impacto potencial: ${analysis.impact_level} (${analysis.impact_score})
${avisos.length > 0 ? `\nAvisos:\n${bulletList(avisos)}\n` : ''}
Principais fatores desta avaliação:
${principais_fatores}
`;

[
  ['Pontos positivos', pontos_positivos],
  ['Pontos de atenção', pontos_atencao],
  ['Riscos críticos', riscos_criticos],
  ['Critérios não aplicáveis a este software', nao_aplicaveis]
].forEach(([titulo, itens]) => {
  if (itens.length > 0) parecer += `\n${titulo}:\n${bulletList(itens)}\n`;
});

parecer += `\nRecomendação:\n${recomendacao_texto}\n\n${aviso_insumo}`;

// As opcoes reais do formulario sao "Sim - via <meio>" (ex.: "Sim - via banco
// de dados"), nao um "Sim" puro - por isso startsWith, nao igualdade. No Doc,
// o hifen da opcao vira virgula ("Sim, via banco de dados").
const integracoesResposta = answerOr(data.app_integrations);
const hasIntegrations = integracoesResposta.toLowerCase().startsWith('sim');
const integracoesFormatada = integracoesResposta.replace(/^sim\s*-\s*/i, 'Sim, ');
const integracoesDetalhes = answerOr(data.app_integrations_details);
const integracoes_texto = hasIntegrations && integracoesDetalhes !== 'Não informado'
  ? `${integracoesFormatada}. Sistemas integrados: ${integracoesDetalhes}`
  : integracoesFormatada;

const dados_protegidos_texto = normalized.personal_data && answerOr(data.data_personal_type) !== 'Não informado'
  ? `Sim. Tipo de dado tratado: ${answerOr(data.data_personal_type)}`
  : answerOr(data.data_personal_data);

return {
  ...data,

  workflow_version: WORKFLOW_VERSION,

  technical_opinion: parecer,
  full_answers_text,
  // O parecer automatico e insumo, nao decisao: o status so muda quando o
  // analista revisar e assinar.
  analysis_status: 'Aguardando revisão do analista',

  principais_fatores,
  pontos_positivos_texto: bulletList(pontos_positivos, 'Nenhum ponto positivo foi identificado nos critérios avaliados.'),
  pontos_atencao_texto: bulletList(pontos_atencao, 'Nenhum ponto de atenção foi identificado.'),
  riscos_criticos_texto: bulletList(riscos_criticos, 'Nenhum risco crítico foi identificado.'),
  nao_aplicaveis_texto: bulletList(nao_aplicaveis, 'Todos os critérios do modelo se aplicam a este software.'),
  avisos_texto: bulletList(avisos, 'Nenhum aviso.'),
  recomendacao_texto,
  aviso_insumo,
  integracoes_texto,
  dados_protegidos_texto,
  hospedagem_texto: answerOr(data.infra_hosting),
  controle_perfis_texto: answerOr(data.sec_role_based_access),

  risk_score: analysis.risk_score,
  risk_level: analysis.risk_level,
  recommendation: analysis.recommendation,

  probability_score: analysis.probability_score,
  probability_level: analysis.probability_level,
  impact_score: analysis.impact_score,
  impact_level: analysis.impact_level,
  criticality_review_flag: analysis.criticality_review_flag,
  calculation_error: analysis.calculation_error
};
