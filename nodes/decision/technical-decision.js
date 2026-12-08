/**
 * Node: Decisão Técnica
 * Workflow: Software Risk Assessment
 *
 * Consome os dados já normalizados e pontuados pelo "Gerador de Score" e
 * monta o parecer técnico. Não recalcula score nem realiza normalização
 * adicional - qualquer critério novo entra no "Gerador de Score" primeiro.
 */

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
const criticalityKnown = ['baixa', 'média', 'alta', 'crítica'].includes((normalized.criticality || '').toLowerCase());
const criticalityText = criticalityKnown
  ? `Criticidade declarada como ${normalized.criticality} para a operação`
  : 'Criticidade para a operação não informada no formulário (tratada como risco moderado-alto)';

/**
 * Cada critério com sua contribuição real pro score final (peso × risco
 * individual, já calculados pelo Gerador de Score) - usado pra ranquear os
 * fatores que mais pesaram nesta submissão específica, em vez de textos
 * fixos repetidos em todo parecer. `positive` é o sentido em que o critério
 * reduz risco (ex.: MFA presente, exposição ausente).
 */
const CRITERIA = [
  {
    // Criterio de maior peso do modelo - precisa entrar no ranking, senao um
    // software Critico nunca teria a criticidade citada entre os fatores
    // principais, mesmo sendo o que mais pesou no score.
    key: 'criticality',
    positive: criticalityRisk === 0,
    positiveText: `${criticalityText}.`,
    negativeText: `${criticalityText}, o critério de maior peso do modelo.`,
    critical: criticalityRisk >= 4
  },
  {
    key: 'mfa',
    positive: normalized.mfa,
    positiveText: 'Aplicação utiliza autenticação multifator (MFA).',
    negativeText: 'Ausência de autenticação multifator (MFA).',
    naoAplicavelText: 'Autenticação multifator (MFA) não avaliada - software standalone sem superfície de autenticação.',
    critical: true
  },
  {
    key: 'sso',
    positive: normalized.sso,
    positiveText: 'Aplicação integrada a autenticação centralizada (SSO).',
    negativeText: 'Ausência de autenticação centralizada (SSO).',
    naoAplicavelText: 'Autenticação centralizada (SSO) não avaliada - software standalone sem superfície de autenticação.'
  },
  {
    key: 'rbac',
    positive: normalized.rbac,
    positiveText: 'Aplicação possui controle de acesso baseado em papéis (RBAC).',
    negativeText: 'Controle de acesso baseado em papéis (RBAC) não identificado.',
    naoAplicavelText: 'Controle de acesso baseado em papéis (RBAC) não avaliado - software standalone sem contas de usuário.'
  },
  {
    key: 'audit',
    positive: normalized.audit,
    positiveText: 'Aplicação mantém trilhas de auditoria (logging).',
    negativeText: 'Ausência de trilhas de auditoria (logging). Possível dificuldade em investigações.',
    naoAplicavelText: 'Trilhas de auditoria (logging) não avaliadas - software standalone sem contas de usuário.'
  },
  {
    key: 'internet_exposed',
    positive: !normalized.internet_exposed,
    positiveText: 'Aplicação sem exposição direta à internet.',
    negativeText: 'Aplicação exposta à internet, aumentando a superfície de ataque.'
  },
  {
    key: 'personal_data',
    positive: !normalized.personal_data,
    positiveText: 'Não há indicação de tratamento de dados pessoais.',
    negativeText: 'Aplicação realiza processamento ou armazenamento de dados pessoais.'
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

const topRiscos = ranked.filter((c) => c.applicable && !c.positive);
const principaisFatores = topRiscos.length > 0
  ? topRiscos.slice(0, 2).map((c) => c.negativeText).join(' ')
  : 'Nenhum fator de risco relevante identificado nos critérios avaliados.';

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

let parecer = `PARECER TÉCNICO DE AVALIAÇÃO DE SOFTWARE

Aplicação: ${normalized.app_name}
Criticidade: ${normalized.criticality}
Modelo de hospedagem: ${normalized.hosting}

Score final (0-5, maior = mais seguro): ${analysis.risk_score}
Classificação: ${analysis.recommendation}
${analysis.calculation_error ? `\n⚠ ${analysis.calculation_error}\n` : ''}${analysis.criticality_review_flag ? `\n⚠ Revisar criticidade declarada: ${analysis.criticality_review_flag}\n` : ''}
Probabilidade de ocorrência: ${analysis.probability_level} (${analysis.probability_score})
Impacto potencial: ${analysis.impact_level} (${analysis.impact_score})

Principais fatores desta avaliação:
${principaisFatores}

Resumo da análise:
`;

if (pontos_positivos.length > 0) {
  parecer += `\nPontos positivos:\n`;
  pontos_positivos.forEach((item) => {
    parecer += `- ${item}\n`;
  });
}

if (pontos_atencao.length > 0) {
  parecer += `\nPontos de atenção:\n`;
  pontos_atencao.forEach((item) => {
    parecer += `- ${item}\n`;
  });
}

if (riscos_criticos.length > 0) {
  parecer += `\nRiscos críticos:\n`;
  riscos_criticos.forEach((item) => {
    parecer += `- ${item}\n`;
  });
}

if (nao_aplicaveis.length > 0) {
  parecer += `\nCritérios não aplicáveis a este software:\n`;
  nao_aplicaveis.forEach((item) => {
    parecer += `- ${item}\n`;
  });
}

let recomendacao_texto;
switch (analysis.recommendation) {
  case 'Não Homologado':
    recomendacao_texto = 'A aplicação apresenta riscos relevantes de segurança e não deve ser homologada até a adequação dos controles identificados.';
    break;

  case 'Homologado com Ressalvas':
    recomendacao_texto = 'A aplicação pode ser homologada mediante avaliação complementar e aceite dos riscos identificados.';
    break;

  case 'Homologado':
    recomendacao_texto = 'A aplicação atende aos critérios mínimos de segurança e pode ser homologada para uso.';
    break;

  // Falha fechada: classificacao desconhecida/ausente nunca vira texto de
  // aprovacao por padrao.
  default:
    recomendacao_texto = 'Não foi possível determinar uma recomendação automática para esta submissão. A avaliação deve ser feita manualmente pelo analista responsável.';
}

const aviso_insumo = 'Este parecer é gerado de forma automatizada a partir das respostas do formulário e serve como insumo para a decisão de homologação. A confirmação final, incluindo eventual ajuste da criticidade declarada, cabe ao analista responsável antes da assinatura.';

parecer += `\nRecomendação:\n\n${recomendacao_texto}\n\n${aviso_insumo}`;

/**
 * Campos separados pro documento formal do parecer: cada secao do template
 * recebe o seu pedaco, em vez de um bloco de texto unico. `technical_opinion`
 * continua existindo como saida interna/log do motor (e o exemplo do README),
 * mas nao vai pro Doc.
 */
function bulletList(items) {
  return items.length > 0 ? items.map((item) => `- ${item}`).join('\n') : 'Nenhum.';
}

function answerOr(value) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return text === '' ? 'Não informado' : text;
}

const avisos = [];
if (analysis.calculation_error) avisos.push(analysis.calculation_error);
if (analysis.criticality_review_flag) avisos.push(`Revisar criticidade declarada: ${analysis.criticality_review_flag}`);

// As opcoes reais do formulario sao "Sim - via <meio>" (ex.: "Sim - via banco
// de dados"), nao um "Sim" puro - por isso startsWith, nao igualdade.
const hasIntegrations = answerOr(data.app_integrations).toLowerCase().startsWith('sim');
const integracoes_texto = hasIntegrations && answerOr(data.app_integrations_details) !== 'Não informado'
  ? `${answerOr(data.app_integrations)}: ${answerOr(data.app_integrations_details)}`
  : answerOr(data.app_integrations);

const dados_protegidos_texto = normalized.personal_data && answerOr(data.data_personal_type) !== 'Não informado'
  ? `Sim (${answerOr(data.data_personal_type)})`
  : answerOr(data.data_personal_data);

return [{
  ...data,

  technical_opinion: parecer,
  full_answers_text,
  // O parecer automatico e insumo, nao decisao: o status so muda quando o
  // analista revisar e assinar.
  analysis_status: 'Aguardando revisão do analista',

  principais_fatores: principaisFatores,
  pontos_positivos_texto: bulletList(pontos_positivos),
  pontos_atencao_texto: bulletList(pontos_atencao),
  riscos_criticos_texto: bulletList(riscos_criticos),
  nao_aplicaveis_texto: bulletList(nao_aplicaveis),
  avisos_texto: bulletList(avisos),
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
}];
