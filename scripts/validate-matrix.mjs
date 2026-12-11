#!/usr/bin/env node
/**
 * Valida o motor de risco (nodes/risk/risk-score-generator.js) contra TODAS
 * as combinacoes de entrada que ele le, checando propriedades que precisam
 * valer para qualquer submissao, e opcionalmente gera o heatmap
 * Probabilidade x Impacto versionado em docs/img/.
 *
 * Carrega o arquivo real do node (mesmo padrao do harness descrito em
 * docs/DEVELOPMENT.md: new Function('$json', code)), entao a logica testada
 * e exatamente a que roda no n8n, sem copia.
 *
 * Uso:
 *   node scripts/validate-matrix.mjs                 # valida, sai != 0 se quebrar
 *   node scripts/validate-matrix.mjs --strict        # known issues tambem falham
 *   node scripts/validate-matrix.mjs --svg docs/img/heatmap-probabilidade-impacto.svg
 *
 * Node puro, zero dependencia (mesmo padrao de scripts/check-style.mjs).
 * Chamado tambem pelo CI (.github/workflows/style-check.yml).
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENGINE_PATH = fileURLToPath(new URL('../nodes/risk/risk-score-generator.js', import.meta.url));
const ENGINE_CODE = readFileSync(ENGINE_PATH, 'utf8');
const engine = new Function('$json', ENGINE_CODE);

// O node retorna um objeto (modo "Run Once for Each Item"); aceita lista por compatibilidade.
function firstItem(out) {
  return Array.isArray(out) ? out[0] : out;
}

function run(input) {
  return firstItem(engine(input)).analysis;
}

// ---------------------------------------------------------------------------
// Dominio de entrada: exatamente os campos que o motor le no calculo.
// ---------------------------------------------------------------------------

// Ordem crescente de risco declarado (Baixa = menos critico).
const CRITICALITIES = ['Baixa', 'Média', 'Alta', 'Crítica'];
// Radio fechado do formulario. Só "Sim" conta como verdadeiro no motor.
const ANSWERS = ['Sim', 'Não', 'Não sei informar'];
// O motor só distingue o valor exato de Standalone; qualquer outra
// hospedagem segue o mesmo caminho, "SaaS" representa todas elas.
const STANDALONE = 'Standalone (instalação local, sem login)';
const HOSTINGS = ['SaaS', STANDALONE];
// Controles: "Sim" reduz risco.
const CONTROLS = ['sec_mfa', 'sec_sso', 'sec_role_based_access', 'sec_audit_logging'];
// Fatores de risco: "Sim" aumenta risco.
const RISK_FACTORS = ['infra_internet_exposed', 'data_personal_data'];
const BOOLEAN_FIELDS = [...RISK_FACTORS, ...CONTROLS];
const REQUIRED_FIELDS = ['app_criticality', 'infra_hosting', ...BOOLEAN_FIELDS];

const BANDS = ['Não Homologado', 'Homologado com Ressalvas', 'Homologado'];
const MANUAL_REVIEW = 'Revisão Manual Necessária';
const UNDETERMINED = 'Indeterminado';

const FIELD_LABELS = {
  app_criticality: 'criticidade',
  infra_hosting: 'hospedagem',
  infra_internet_exposed: 'exposição à internet',
  data_personal_data: 'dados pessoais',
  sec_mfa: 'MFA',
  sec_sso: 'SSO',
  sec_role_based_access: 'RBAC',
  sec_audit_logging: 'auditoria',
};

function* cartesian(domains) {
  const keys = Object.keys(domains);
  const idx = keys.map(() => 0);
  while (true) {
    const out = {};
    keys.forEach((k, i) => { out[k] = domains[k][idx[i]]; });
    yield out;
    let i = keys.length - 1;
    while (i >= 0 && ++idx[i] === domains[keys[i]].length) { idx[i] = 0; i--; }
    if (i < 0) return;
  }
}

function baseProfile(p) {
  return { app_name: 'Perfil sintético', app_integrations: 'Não', data_personal_type: '', ...p };
}

// Dominio bruto: inclui "Não sei informar" (4 x 3^6 x 2 = 5832 perfis).
const RAW_DOMAIN = {
  app_criticality: CRITICALITIES,
  infra_hosting: HOSTINGS,
  ...Object.fromEntries(BOOLEAN_FIELDS.map((f) => [f, ANSWERS])),
};
// Dominio efetivo: um perfil por combinacao distinta de fato (4 x 2^6 x 2 = 512).
const EFFECTIVE_DOMAIN = {
  ...RAW_DOMAIN,
  ...Object.fromEntries(BOOLEAN_FIELDS.map((f) => [f, ['Sim', 'Não']])),
};

const rawProfiles = [...cartesian(RAW_DOMAIN)].map(baseProfile);
const effectiveProfiles = [...cartesian(EFFECTIVE_DOMAIN)].map(baseProfile);

const cache = new Map();
function evaluate(profile) {
  const key = JSON.stringify(profile);
  if (!cache.has(key)) cache.set(key, run(profile));
  return cache.get(key);
}

function show(value) {
  if (value === undefined) return '(ausente)';
  if (value === '') return '(vazio)';
  return value === STANDALONE ? 'Standalone' : value;
}

function describe(p) {
  const parts = [`criticidade=${show(p.app_criticality)}`, `hospedagem=${show(p.infra_hosting)}`];
  for (const f of BOOLEAN_FIELDS) parts.push(`${FIELD_LABELS[f]}=${show(p[f])}`);
  return parts.join(', ');
}

// ---------------------------------------------------------------------------
// Propriedades
// ---------------------------------------------------------------------------

// Propriedades que o motor atual viola de proposito ou por decisao ainda
// pendente. Reportadas como VIOLADA (known issue) sem derrubar o CI, a menos
// que --strict. Ver docs/methodology.md, secao "Achados conhecidos".
const KNOWN_ISSUES = new Set([]);

const results = [];
function property(id, title, violations, extra = []) {
  results.push({ id, title, violations, extra });
}

const rank = (a) => BANDS.indexOf(a.recommendation);

// P1: nenhum perfil completo cai em fail-closed.
{
  const v = [];
  for (const p of rawProfiles) {
    const a = evaluate(p);
    if (!BANDS.includes(a.recommendation) || a.risk_level === UNDETERMINED
      || a.probability_level === UNDETERMINED || a.impact_level === UNDETERMINED
      || a.calculation_error) {
      v.push(`${describe(p)} -> ${a.recommendation} (score ${a.risk_score})`);
    }
  }
  property('completo-classificado', `Todo perfil completo (${rawProfiles.length}) cai numa faixa válida, sem fail-closed`, v);
}

// P2: adicionar um controle nunca piora score, probabilidade, impacto nem classificação.
{
  const v = [];
  for (const p of rawProfiles) {
    const a = evaluate(p);
    for (const c of CONTROLS) {
      if (p[c] === 'Sim') continue;
      const b = evaluate({ ...p, [c]: 'Sim' });
      if (b.risk_score < a.risk_score || b.probability_score < a.probability_score
        || b.impact_score < a.impact_score || rank(b) < rank(a)) {
        v.push(`${describe(p)}: ${FIELD_LABELS[c]} -> Sim piorou (${a.risk_score} -> ${b.risk_score})`);
      }
    }
  }
  property('monotonia-controles', 'Adicionar um controle (MFA, SSO, RBAC, auditoria) nunca piora o resultado', v);
}

// P3: remover um fator de risco nunca piora.
{
  const v = [];
  for (const p of rawProfiles) {
    const a = evaluate(p);
    for (const f of RISK_FACTORS) {
      if (p[f] !== 'Sim') continue;
      const b = evaluate({ ...p, [f]: 'Não' });
      if (b.risk_score < a.risk_score || rank(b) < rank(a)) {
        v.push(`${describe(p)}: ${FIELD_LABELS[f]} -> Não piorou (${a.risk_score} -> ${b.risk_score})`);
      }
    }
  }
  property('monotonia-fatores', 'Remover um fator de risco (exposição, dados pessoais) nunca piora o resultado', v);
}

// P4: subir a criticidade nunca melhora.
{
  const v = [];
  for (const p of rawProfiles) {
    const i = CRITICALITIES.indexOf(p.app_criticality);
    if (i === CRITICALITIES.length - 1) continue;
    const a = evaluate(p);
    const b = evaluate({ ...p, app_criticality: CRITICALITIES[i + 1] });
    if (b.risk_score > a.risk_score || b.impact_score > a.impact_score || rank(b) > rank(a)) {
      v.push(`${describe(p)}: ${p.app_criticality} -> ${CRITICALITIES[i + 1]} melhorou (${a.risk_score} -> ${b.risk_score})`);
    }
  }
  property('monotonia-criticidade', 'Subir a criticidade (Baixa -> Média -> Alta -> Crítica) nunca melhora o resultado', v);
}

// P5: "Não sei informar" é tratado exatamente como "Não".
{
  const v = [];
  for (const p of rawProfiles) {
    const swapped = Object.fromEntries(Object.entries(p).map(([k, val]) => [k, val === 'Não sei informar' ? 'Não' : val]));
    if (JSON.stringify(evaluate(p)) !== JSON.stringify(evaluate(swapped))) v.push(describe(p));
  }
  property('nao-sei-igual-nao', '"Não sei informar" produz exatamente o mesmo resultado que "Não"', v);
}

// P6: fail-closed forçado. Um score não finito vira revisão manual, nunca aprovação.
{
  const v = [];
  const anchor = 'function weightedAverageRisk(items) {';
  if (!ENGINE_CODE.includes(anchor)) {
    v.push(`âncora "${anchor}" não encontrada no motor: atualizar a injeção deste teste`);
  } else {
    const broken = new Function('$json', ENGINE_CODE.replace(anchor, `${anchor} return NaN;`));
    for (const p of effectiveProfiles) {
      const a = firstItem(broken(p)).analysis;
      if (a.recommendation !== MANUAL_REVIEW || a.risk_level !== UNDETERMINED || !a.calculation_error) {
        v.push(`${describe(p)} -> ${a.recommendation}`);
      }
    }
  }
  property('nan-fail-closed', 'Score não finito (NaN injetado no cálculo) sempre cai em Revisão Manual Necessária', v);
}

// P7/P8: campo obrigatório ausente (undefined ou string vazia).
const missingReport = [];
{
  const strict = [];
  const weak = [];
  for (const field of REQUIRED_FIELDS) {
    let notClosed = 0;
    let homologado = 0;
    let total = 0;
    const equivalentTo = new Set();
    const candidates = field === 'app_criticality' ? CRITICALITIES
      : field === 'infra_hosting' ? HOSTINGS : ['Sim', 'Não'];
    for (const p of effectiveProfiles) {
      for (const missing of [undefined, '']) {
        const q = { ...p };
        if (missing === undefined) delete q[field]; else q[field] = missing;
        const a = evaluate(q);
        total++;
        if (a.recommendation !== MANUAL_REVIEW) notClosed++;
        if (a.recommendation === 'Homologado') {
          homologado++;
          if (weak.length < 3) weak.push(`${describe(q)} -> Homologado (score ${a.risk_score})`);
        }
        if (a.recommendation !== MANUAL_REVIEW && strict.length < 3) {
          strict.push(`${describe(q)} -> ${a.recommendation} (score ${a.risk_score})`);
        }
      }
    }
    // A qual resposta valida o motor equipara o campo ausente (em todos os perfis)?
    for (const c of candidates) {
      if (effectiveProfiles.every((p) => {
        const q = { ...p }; delete q[field];
        return JSON.stringify(evaluate(q)) === JSON.stringify(evaluate({ ...p, [field]: c }));
      })) equivalentTo.add(c);
    }
    const label = field === 'app_criticality' && equivalentTo.size === 0
      ? 'risco 3 fixo (entre Média e Alta)'
      : [...equivalentTo].map((c) => (c === STANDALONE ? 'Standalone' : c)).join(' / ') || 'nenhuma resposta válida';
    missingReport.push({ field, total, notClosed, homologado, label });
  }
  const strictCount = missingReport.reduce((s, r) => s + r.notClosed, 0);
  const weakCount = missingReport.reduce((s, r) => s + r.homologado, 0);
  property('ausente-fail-closed', 'Perfil com campo obrigatório ausente cai em fail-closed (Revisão Manual Necessária)',
    strictCount ? [`${strictCount} perfil(is) com campo ausente classificados normalmente`, ...strict] : []);
  property('ausente-nunca-homologado', 'Perfil com campo obrigatório ausente nunca sai Homologado',
    weakCount ? [`${weakCount} perfil(is) com campo ausente saíram Homologado`, ...weak] : []);
}

// P9: casos de borda conhecidos, com resultado esperado documentado em docs/methodology.md.
const ALL_CONTROLS = Object.fromEntries(CONTROLS.map((c) => [c, 'Sim']));
const NO_CONTROLS = Object.fromEntries(CONTROLS.map((c) => [c, 'Não']));
const CLEAN = { infra_internet_exposed: 'Não', data_personal_data: 'Não' };
const EDGE_CASES = [
  {
    name: 'Crítica + exposta + todos os controles (SaaS, sem dados pessoais)',
    input: { app_criticality: 'Crítica', infra_hosting: 'SaaS', ...ALL_CONTROLS, ...CLEAN, infra_internet_exposed: 'Sim' },
    expect: { recommendation: 'Homologado com Ressalvas', risk_score: 3.13 },
  },
  {
    name: 'Crítica + exposta + dados pessoais + todos os controles',
    input: { app_criticality: 'Crítica', infra_hosting: 'SaaS', ...ALL_CONTROLS, infra_internet_exposed: 'Sim', data_personal_data: 'Sim' },
    expect: { recommendation: 'Não Homologado', risk_score: 2.29 },
  },
  {
    name: 'Crítica + exposta + dados pessoais + nenhum controle (pior caso)',
    input: { app_criticality: 'Crítica', infra_hosting: 'SaaS', ...NO_CONTROLS, infra_internet_exposed: 'Sim', data_personal_data: 'Sim' },
    expect: { recommendation: 'Não Homologado', risk_score: 0 },
  },
  {
    name: 'Baixa + todos os controles, sem exposição nem dados pessoais (melhor caso)',
    input: { app_criticality: 'Baixa', infra_hosting: 'SaaS', ...ALL_CONTROLS, ...CLEAN },
    expect: { recommendation: 'Homologado', risk_score: 5 },
  },
  {
    name: 'Média + exposta + sem SSO (perfil tipo SaaS de mercado)',
    input: { app_criticality: 'Média', infra_hosting: 'SaaS', ...ALL_CONTROLS, ...CLEAN, infra_internet_exposed: 'Sim', sec_sso: 'Não' },
    expect: { recommendation: 'Homologado com Ressalvas', risk_score: 3.46 },
  },
  {
    name: 'Baixa + Standalone, controles "Não" (utilitário local)',
    input: { app_criticality: 'Baixa', infra_hosting: STANDALONE, ...NO_CONTROLS, ...CLEAN },
    expect: { recommendation: 'Homologado', risk_score: 5 },
  },
  {
    name: 'Média + Standalone com MFA próprio (crédito mantido)',
    input: { app_criticality: 'Média', infra_hosting: STANDALONE, ...NO_CONTROLS, ...CLEAN, sec_mfa: 'Sim' },
    expect: { recommendation: 'Homologado', risk_score: 4.29 },
  },
  {
    name: 'Média + Standalone sem MFA (mesmo perfil, sem o crédito)',
    input: { app_criticality: 'Média', infra_hosting: STANDALONE, ...NO_CONTROLS, ...CLEAN },
    expect: { recommendation: 'Homologado', risk_score: 4.08 },
  },
  {
    name: 'Crítica + Standalone, sem exposição nem dados pessoais',
    input: { app_criticality: 'Crítica', infra_hosting: STANDALONE, ...NO_CONTROLS, ...CLEAN },
    expect: { recommendation: 'Não Homologado', risk_score: 2.69, flagged: true },
  },
  {
    name: 'Crítica + SaaS + todos os controles, sem exposição nem dados pessoais',
    input: { app_criticality: 'Crítica', infra_hosting: 'SaaS', ...ALL_CONTROLS, ...CLEAN },
    expect: { recommendation: 'Homologado', risk_score: 3.75 },
  },
];
const edgeRows = [];
{
  const v = [];
  for (const ec of EDGE_CASES) {
    const a = evaluate(baseProfile(ec.input));
    const flagged = Boolean(a.criticality_review_flag);
    const ok = a.recommendation === ec.expect.recommendation && a.risk_score === ec.expect.risk_score
      && (ec.expect.flagged === undefined || ec.expect.flagged === flagged);
    edgeRows.push({ ...ec, got: a, ok });
    if (!ok) v.push(`${ec.name}: esperado ${ec.expect.recommendation} (${ec.expect.risk_score}), obtido ${a.recommendation} (${a.risk_score})`);
  }
  property('casos-de-borda', `Casos de borda documentados (${EDGE_CASES.length}) dão o resultado esperado`, v);
}

// ---------------------------------------------------------------------------
// Distribuicao e matriz
// ---------------------------------------------------------------------------

function distribution(profiles) {
  const d = Object.fromEntries(BANDS.map((b) => [b, 0]));
  for (const p of profiles) {
    const r = evaluate(p).recommendation;
    d[r] = (d[r] || 0) + 1;
  }
  return d;
}

const PROB_LEVELS = ['Baixa', 'Média', 'Alta'];
const IMPACT_LEVELS = ['Baixo', 'Médio', 'Alto'];

function matrix(profiles) {
  const cells = {};
  for (const i of IMPACT_LEVELS) for (const pr of PROB_LEVELS) {
    cells[`${pr}|${i}`] = { n: 0, sum: 0, bands: Object.fromEntries(BANDS.map((b) => [b, 0])) };
  }
  for (const p of profiles) {
    const a = evaluate(p);
    const cell = cells[`${a.probability_level}|${a.impact_level}`];
    if (!cell) continue;
    cell.n++;
    cell.sum += a.risk_score;
    cell.bands[a.recommendation]++;
  }
  return cells;
}

// ---------------------------------------------------------------------------
// SVG
// ---------------------------------------------------------------------------

function mix(c1, c2, t) {
  const a = c1.match(/\w\w/g).map((h) => parseInt(h, 16));
  const b = c2.match(/\w\w/g).map((h) => parseInt(h, 16));
  return `#${a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

// Rampa sequencial de um tom so (claro -> escuro) para a fracao de perfis
// Não Homologados na celula. O texto de cada celula repete os numeros, entao
// a cor nunca carrega a informacao sozinha.
const RAMP = ['#fdf0e6', '#f4a571', '#d2572a', '#8f1f16'];
function rampColor(t) {
  const seg = Math.min(RAMP.length - 2, Math.floor(t * (RAMP.length - 1)));
  const local = t * (RAMP.length - 1) - seg;
  return mix(RAMP[seg].slice(1), RAMP[seg + 1].slice(1), local);
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildSvg(cells, total) {
  const W = 860;
  const H = 660;
  const left = 150;
  const top = 108;
  const cw = 200;
  const ch = 136;
  const gap = 4;
  const ink = '#191919';
  const ink2 = '#555555';
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif" role="img" aria-labelledby="t d">`);
  out.push(`<title id="t">Matriz Probabilidade x Impacto do motor de risco</title>`);
  out.push(`<desc id="d">Distribuição dos ${total} perfis de entrada distintos por nível de probabilidade e de impacto. Cada célula mostra quantos perfis caem nela, o score médio e quantos saem Homologado, Homologado com Ressalvas e Não Homologado. A cor indica a fração de Não Homologado.</desc>`);
  out.push(`<rect x="0" y="0" width="${W}" height="${H}" rx="8" fill="#ffffff"/>`);
  out.push(`<text x="32" y="40" font-size="20" font-weight="600" fill="${ink}">Matriz Probabilidade x Impacto</text>`);
  out.push(`<text x="32" y="64" font-size="13" fill="${ink2}">${total} perfis distintos: todas as combinações de criticidade, exposição, dados pessoais, controles e hospedagem.</text>`);
  out.push(`<text x="32" y="82" font-size="13" fill="${ink2}">Gerado por scripts/validate-matrix.mjs a partir do motor real (nodes/risk/risk-score-generator.js).</text>`);

  IMPACT_LEVELS.slice().reverse().forEach((imp, row) => {
    PROB_LEVELS.forEach((prob, col) => {
      const c = cells[`${prob}|${imp}`];
      const x = left + col * (cw + gap);
      const y = top + row * (ch + gap);
      if (c.n === 0) {
        out.push(`<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="4" fill="#f2f2f2" stroke="#c2c2c2" stroke-dasharray="4 3"/>`);
        out.push(`<text x="${x + cw / 2}" y="${y + ch / 2 + 5}" text-anchor="middle" font-size="14" fill="${ink2}">nenhum perfil</text>`);
        return;
      }
      const t = c.bands['Não Homologado'] / c.n;
      const fill = rampColor(t);
      const txt = t > 0.55 ? '#ffffff' : ink;
      const sub = t > 0.55 ? '#ffffff' : '#333333';
      out.push(`<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="4" fill="${fill}"><title>${esc(`Probabilidade ${prob}, Impacto ${imp}: ${c.n} perfis`)}</title></rect>`);
      out.push(`<text x="${x + 14}" y="${y + 28}" font-size="16" font-weight="600" fill="${txt}">${c.n} perfis</text>`);
      out.push(`<text x="${x + 14}" y="${y + 50}" font-size="13" fill="${sub}">score médio ${(c.sum / c.n).toFixed(2)}</text>`);
      out.push(`<text x="${x + 14}" y="${y + 80}" font-size="13" fill="${sub}">Homologado: ${c.bands.Homologado}</text>`);
      out.push(`<text x="${x + 14}" y="${y + 100}" font-size="13" fill="${sub}">Com Ressalvas: ${c.bands['Homologado com Ressalvas']}</text>`);
      out.push(`<text x="${x + 14}" y="${y + 120}" font-size="13" fill="${sub}">Não Homologado: ${c.bands['Não Homologado']}</text>`);
    });
    out.push(`<text x="${left - 14}" y="${top + row * (ch + gap) + ch / 2 + 5}" text-anchor="end" font-size="14" font-weight="600" fill="${ink}">${imp}</text>`);
  });
  PROB_LEVELS.forEach((prob, col) => {
    out.push(`<text x="${left + col * (cw + gap) + cw / 2}" y="${top + 3 * (ch + gap) + 18}" text-anchor="middle" font-size="14" font-weight="600" fill="${ink}">${prob}</text>`);
  });
  const gridW = 3 * cw + 2 * gap;
  const gridH = 3 * ch + 2 * gap;
  out.push(`<text x="${left + gridW / 2}" y="${top + gridH + 46}" text-anchor="middle" font-size="13" fill="${ink2}">Probabilidade de ocorrência (aumenta para a direita)</text>`);
  out.push(`<text transform="translate(40 ${top + gridH / 2}) rotate(-90)" text-anchor="middle" font-size="13" fill="${ink2}">Impacto potencial (aumenta para cima)</text>`);

  // Legenda da rampa
  const ly = H - 46;
  const lx = left;
  const lw = 260;
  out.push('<defs><linearGradient id="ramp" x1="0" x2="1" y1="0" y2="0">');
  RAMP.forEach((c, i) => out.push(`<stop offset="${(i / (RAMP.length - 1)).toFixed(3)}" stop-color="${c}"/>`));
  out.push('</linearGradient></defs>');
  out.push(`<text x="${lx}" y="${ly - 8}" font-size="12" fill="${ink2}">Fração de perfis Não Homologados na célula</text>`);
  out.push(`<rect x="${lx}" y="${ly}" width="${lw}" height="12" rx="2" fill="url(#ramp)" stroke="#c2c2c2"/>`);
  out.push(`<text x="${lx}" y="${ly + 28}" font-size="12" fill="${ink2}">0%</text>`);
  out.push(`<text x="${lx + lw}" y="${ly + 28}" text-anchor="end" font-size="12" fill="${ink2}">100%</text>`);
  out.push(`<text x="${lx + lw + 24}" y="${ly + 10}" font-size="12" fill="${ink2}">A classificação final vem do score total, a grade é diagnóstica:</text>`);
  out.push(`<text x="${lx + lw + 24}" y="${ly + 28}" font-size="12" fill="${ink2}">uma mesma célula pode misturar as três classificações.</text>`);
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Saida
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const strictMode = args.includes('--strict');
const svgIdx = args.indexOf('--svg');
const svgPath = svgIdx >= 0 ? args[svgIdx + 1] : null;
if (svgIdx >= 0 && !svgPath) {
  console.error('Uso: --svg <caminho do arquivo .svg>');
  process.exit(2);
}

const pct = (n, t) => `${((100 * n) / t).toFixed(1)}%`;

console.log(`Motor: ${ENGINE_PATH}`);
console.log(`Domínio: ${rawProfiles.length} perfis brutos (com "Não sei informar"), ${effectiveProfiles.length} perfis distintos.\n`);

for (const [label, profiles] of [['distintos', effectiveProfiles], ['brutos', rawProfiles]]) {
  const d = distribution(profiles);
  console.log(`Distribuição de classificações (${profiles.length} perfis ${label}):`);
  for (const b of [...BANDS].reverse()) console.log(`  ${b.padEnd(26)} ${String(d[b]).padStart(5)}  (${pct(d[b], profiles.length)})`);
  console.log('');
}

const cells = matrix(effectiveProfiles);
console.log('Matriz Probabilidade x Impacto (perfis distintos; H / R / N = Homologado / com Ressalvas / Não Homologado):');
for (const imp of [...IMPACT_LEVELS].reverse()) {
  const row = PROB_LEVELS.map((pr) => {
    const c = cells[`${pr}|${imp}`];
    return `${String(c.n).padStart(3)} (${c.bands.Homologado}/${c.bands['Homologado com Ressalvas']}/${c.bands['Não Homologado']})`.padEnd(20);
  });
  console.log(`  Impacto ${imp.padEnd(6)} | ${row.join(' | ')}`);
}
console.log(`  ${''.padEnd(15)}   ${PROB_LEVELS.map((p) => `Prob. ${p}`.padEnd(20)).join('   ')}\n`);

console.log('Casos de borda:');
for (const r of edgeRows) {
  const flag = r.got.criticality_review_flag ? ' [criticidade sinalizada para revisão]' : '';
  console.log(`  ${r.ok ? 'OK  ' : 'FALHA'} ${r.name}: ${r.got.recommendation} (${r.got.risk_score}; P ${r.got.probability_level} ${r.got.probability_score}, I ${r.got.impact_level} ${r.got.impact_score})${flag}`);
}
console.log('');

console.log('Campo obrigatório ausente (undefined ou vazio, sobre os perfis distintos):');
for (const r of missingReport) {
  console.log(`  ${FIELD_LABELS[r.field].padEnd(20)} tratado como: ${r.label.padEnd(34)} fail-closed ${r.total - r.notClosed}/${r.total}, Homologado ${r.homologado}/${r.total}`);
}
console.log('');

let failed = 0;
console.log('Propriedades:');
for (const r of results) {
  const known = KNOWN_ISSUES.has(r.id);
  if (r.violations.length === 0) {
    console.log(`  OK      [${r.id}] ${r.title}`);
    if (known) console.log(`          AVISO: known issue resolvido, remover "${r.id}" de KNOWN_ISSUES e atualizar docs/methodology.md.`);
    continue;
  }
  const blocking = !known || strictMode;
  if (blocking) failed++;
  console.log(`  ${known ? 'VIOLADA (known issue)' : 'FALHA'} [${r.id}] ${r.title}`);
  for (const line of r.violations.slice(0, 5)) console.log(`          - ${line}`);
  if (r.violations.length > 5) console.log(`          ... e mais ${r.violations.length - 5}`);
}

if (svgPath) {
  mkdirSync(dirname(svgPath), { recursive: true });
  writeFileSync(svgPath, buildSvg(cells, effectiveProfiles.length));
  console.log(`\nHeatmap gravado em ${svgPath}`);
}

if (failed > 0) {
  console.log(`\nBLOQUEADO: ${failed} propriedade(s) violada(s).`);
  process.exit(1);
}
console.log(`\nOK: todas as propriedades bloqueantes passaram${KNOWN_ISSUES.size ? ` (known issues: ${[...KNOWN_ISSUES].join(', ')}; use --strict para tratá-los como falha)` : ''}.`);
