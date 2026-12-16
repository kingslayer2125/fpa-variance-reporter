// Core variance logic. Pure functions: no n8n or Google APIs here.
// The same code is embedded in the n8n Code nodes by scripts/build_workflow.js,
// and tested directly by tests/variance.test.js.

const REVENUE = 'Revenue';

function num(v) {
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[£,\s]/g, ''));
  return Number.isFinite(n) ? n : NaN;
}

function key(r) {
  return `${r.month}|${r.department}|${r.gl_code}`;
}

// Pair every budget line with its actual for one month. Throws if data is missing.
function matchRows(budget, actuals, month) {
  const b = budget.filter(r => r.month === month);
  const a = actuals.filter(r => r.month === month);
  if (b.length === 0) throw new Error(`No budget rows for ${month}`);
  if (a.length === 0) throw new Error(`No actual rows for ${month}`);
  const actualByKey = new Map(a.map(r => [key(r), r]));
  const missing = [];
  const lines = b.map(r => {
    const act = actualByKey.get(key(r));
    if (!act) missing.push(`${r.department} ${r.gl_code} ${r.account}`);
    return {
      month, department: r.department, gl_code: Number(r.gl_code), account: r.account,
      category: r.category, budget: num(r.amount), actual: act ? num(act.amount) : NaN,
    };
  });
  if (missing.length) throw new Error(`Missing actuals for ${month}: ${missing.join('; ')}`);
  if (a.length !== b.length) throw new Error(`Row count mismatch for ${month}: budget ${b.length}, actuals ${a.length}`);
  return lines;
}

function readConfig(rows) {
  const c = Object.fromEntries(rows.map(r => [r.key, r.value]));
  return {
    pct: num(c.pct_threshold ?? 0.05),
    abs: num(c.abs_threshold ?? 10000),
    floor: num(c.floor ?? 2000),
    company: c.company || 'Company',
  };
}

// Favourable if revenue is above plan or a cost is below plan.
function direction(category, variance) {
  if (variance === 0) return '-';
  const good = category === REVENUE ? variance > 0 : variance < 0;
  return good ? 'F' : 'U';
}

function isMaterial(variance, pct, cfg) {
  const v = Math.abs(variance);
  return v >= cfg.abs || (Math.abs(pct) >= cfg.pct && v >= cfg.floor);
}

function computeVariances(lines, cfg) {
  return lines.map(l => {
    const variance = l.actual - l.budget;
    const pct = l.budget === 0 ? 0 : variance / Math.abs(l.budget);
    return {
      ...l,
      variance,
      variance_pct: Math.round(pct * 10000) / 10000,
      direction: direction(l.category, variance),
      material: isMaterial(variance, pct, cfg) ? 'Y' : 'N',
    };
  });
}

// Roll lines up to Revenue, COGS, Gross Profit, Opex, EBITDA.
function buildSummary(lines) {
  const sum = (cat, field) => lines.filter(l => l.category === cat).reduce((s, l) => s + l[field], 0);
  const t = {};
  for (const f of ['budget', 'actual']) {
    t[f] = { rev: sum('Revenue', f), cogs: sum('COGS', f), opex: sum('Opex', f) };
    t[f].gp = t[f].rev - t[f].cogs;
    t[f].ebitda = t[f].gp - t[f].opex;
  }
  const row = (line, k, profitLike) => {
    const variance = t.actual[k] - t.budget[k];
    const pct = t.budget[k] === 0 ? 0 : variance / Math.abs(t.budget[k]);
    return {
      month: lines[0].month, line, budget: t.budget[k], actual: t.actual[k], variance,
      variance_pct: Math.round(pct * 10000) / 10000,
      direction: direction(profitLike ? REVENUE : 'Cost', variance),
    };
  };
  return [
    row('Revenue', 'rev', true), row('COGS', 'cogs', false), row('Gross Profit', 'gp', true),
    row('Opex', 'opex', false), row('EBITDA', 'ebitda', true),
  ];
}

// Totals in the report must tie back to the raw rows.
function reconcile(lines, budget, actuals, month) {
  const raw = (rows, cat) => rows.filter(r => r.month === month && r.category === cat).reduce((s, r) => s + num(r.amount), 0);
  const checks = [];
  for (const cat of ['Revenue', 'COGS', 'Opex']) {
    const lb = lines.filter(l => l.category === cat).reduce((s, l) => s + l.budget, 0);
    const la = lines.filter(l => l.category === cat).reduce((s, l) => s + l.actual, 0);
    checks.push({ check: `${cat} budget ties to source`, ok: Math.abs(lb - raw(budget, cat)) < 0.5 });
    checks.push({ check: `${cat} actual ties to source`, ok: Math.abs(la - raw(actuals, cat)) < 0.5 });
  }
  return { ok: checks.every(c => c.ok), checks };
}

const gbp = n => (n < 0 ? '-£' : '£') + Math.abs(Math.round(n)).toLocaleString('en-GB');
const pctFmt = p => (p >= 0 ? '+' : '') + (p * 100).toFixed(1) + '%';

// Prompt for the commentary. The model may only use drivers in the notes.
function buildPrompt(material, summary, notes, month, company) {
  const ebitda = summary.find(s => s.line === 'EBITDA');
  const varLines = material
    .sort((x, y) => Math.abs(y.variance) - Math.abs(x.variance))
    .map(l => `- ${l.department} | ${l.account} (${l.gl_code}) | budget ${gbp(l.budget)} | actual ${gbp(l.actual)} | variance ${gbp(l.variance)} (${pctFmt(l.variance_pct)}) ${l.direction}`)
    .join('\n');
  const monthNotes = notes.filter(n => n.month === month);
  const noteLines = monthNotes.length ? monthNotes.map(n => `- ${n.department}: ${n.note}`).join('\n') : '- (no notes this month)';
  return `You are an FP&A analyst writing the monthly variance commentary for ${company}, month ${month}.

EBITDA: budget ${gbp(ebitda.budget)}, actual ${gbp(ebitda.actual)}, variance ${gbp(ebitda.variance)} (${pctFmt(ebitda.variance_pct)}).

Material variances (F = favourable, U = unfavourable):
${varLines || '- none'}

Department notes for this month:
${noteLines}

Rules:
1. Write a 2-sentence headline on EBITDA, then one bullet per material variance, largest first.
2. Explain a variance ONLY with a driver stated in the department notes. Never guess a reason.
3. If no note explains a variance, write exactly: "Driver to be confirmed with <department>."
4. Use the £ figures given. Do not recalculate or invent numbers.
5. Plain text, under 220 words.`;
}

function buildEmailHtml(summary, material, commentary, month, company, recon) {
  const th = s => `<th style="text-align:left;padding:4px 8px;border-bottom:1px solid #999">${s}</th>`;
  const td = (s, right) => `<td style="padding:4px 8px;${right ? 'text-align:right' : ''}">${s}</td>`;
  const color = d => (d === 'U' ? '#b00020' : d === 'F' ? '#1b7f3b' : '#444');
  const sumRows = summary.map(s => `<tr>${td(s.line)}${td(gbp(s.budget), 1)}${td(gbp(s.actual), 1)}${td(`<span style="color:${color(s.direction)}">${gbp(s.variance)} (${pctFmt(s.variance_pct)}) ${s.direction}</span>`, 1)}</tr>`).join('');
  const matRows = material.map(l => `<tr>${td(l.department)}${td(l.account)}${td(gbp(l.budget), 1)}${td(gbp(l.actual), 1)}${td(`<span style="color:${color(l.direction)}">${gbp(l.variance)} (${pctFmt(l.variance_pct)}) ${l.direction}</span>`, 1)}</tr>`).join('');
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">
<h2 style="margin:0 0 4px">${esc(company)}: budget vs actual, ${month}</h2>
<p style="margin:0 0 12px;color:#666">Automated variance report. Reconciliation checks: ${recon.ok ? 'all passed' : 'FAILED, review before use'}.</p>
<h3>Commentary</h3><p style="white-space:pre-wrap">${esc(commentary)}</p>
<h3>P&amp;L summary</h3><table style="border-collapse:collapse">${'<tr>' + th('Line') + th('Budget') + th('Actual') + th('Variance') + '</tr>'}${sumRows}</table>
<h3>Material variances (${material.length})</h3><table style="border-collapse:collapse">${'<tr>' + th('Department') + th('Account') + th('Budget') + th('Actual') + th('Variance') + '</tr>'}${matRows || '<tr><td>None</td></tr>'}</table>
</div>`;
}

if (typeof module !== 'undefined') {
  module.exports = { num, matchRows, readConfig, direction, isMaterial, computeVariances, buildSummary, reconcile, buildPrompt, buildEmailHtml, gbp, pctFmt };
}
