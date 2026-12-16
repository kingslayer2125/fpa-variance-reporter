const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const V = require('../src/variance');

function readCsv(file) {
  const [head, ...rows] = fs.readFileSync(path.join(__dirname, '..', 'data', file), 'utf8').trim().split('\n');
  const cols = head.split(',');
  return rows.map(line => {
    const out = []; let cur = ''; let q = false;
    for (const ch of line) { if (ch === '"') q = !q; else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch; }
    out.push(cur);
    return Object.fromEntries(cols.map((c, i) => [c, out[i]]));
  });
}
const budget = readCsv('budget.csv'), actuals = readCsv('actuals.csv'), notes = readCsv('notes.csv');
const cfg = V.readConfig(readCsv('config.csv'));

test('dataset shape: 27 lines x 12 months, 648 rows', () => {
  assert.strictEqual(budget.length, 324);
  assert.strictEqual(actuals.length, 324);
  assert.strictEqual(new Set(budget.map(r => `${r.department}|${r.gl_code}`)).size, 27);
  assert.strictEqual(new Set(budget.map(r => r.department)).size, 5);
});

test('direction: revenue above plan is F, cost above plan is U', () => {
  assert.strictEqual(V.direction('Revenue', 100), 'F');
  assert.strictEqual(V.direction('Revenue', -100), 'U');
  assert.strictEqual(V.direction('Opex', 100), 'U');
  assert.strictEqual(V.direction('COGS', -100), 'F');
});

test('materiality rule', () => {
  assert.ok(V.isMaterial(10000, 0.01, cfg));        // abs threshold
  assert.ok(V.isMaterial(2500, 0.06, cfg));         // % with floor
  assert.ok(!V.isMaterial(1500, 0.20, cfg));        // below floor
  assert.ok(!V.isMaterial(9000, 0.03, cfg));        // neither
});

test('every month matches, reconciles, and EBITDA = GP - Opex', () => {
  for (const m of [...new Set(budget.map(r => r.month))]) {
    const lines = V.computeVariances(V.matchRows(budget, actuals, m), cfg);
    assert.strictEqual(lines.length, 27);
    assert.ok(V.reconcile(lines, budget, actuals, m).ok);
    const s = Object.fromEntries(V.buildSummary(lines).map(r => [r.line, r]));
    assert.strictEqual(s['Gross Profit'].actual, s.Revenue.actual - s.COGS.actual);
    assert.strictEqual(s.EBITDA.actual, s['Gross Profit'].actual - s.Opex.actual);
  }
});

test('missing data stops the run', () => {
  assert.throws(() => V.matchRows(budget, actuals.filter(r => r.month !== '2025-05'), '2025-05'));
  const oneMissing = actuals.filter(r => !(r.month === '2025-05' && r.gl_code === '6310'));
  assert.throws(() => V.matchRows(budget, oneMissing, '2025-05'), /Missing actuals/);
});

test('planted stories are flagged as material', () => {
  const flagged = m => V.computeVariances(V.matchRows(budget, actuals, m), cfg).filter(l => l.material === 'Y');
  const has = (m, gl, dept, dir) => flagged(m).some(l => l.gl_code === gl && l.department === dept && l.direction === dir);
  assert.ok(has('2025-03', 5300, 'Operations', 'U'));   // courier rate rise
  assert.ok(has('2025-07', 6210, 'Marketing', 'U'));    // paid social
  assert.ok(has('2025-11', 4100, 'Sales', 'F'));        // Black Friday
  assert.ok(has('2025-07', 4000, 'Sales', 'U'));        // store shortfall, no note
  assert.ok(has('2025-09', 6310, 'Technology', 'U'));   // cloud migration
  assert.ok(has('2025-03', 6400, 'Finance & Admin', 'U')); // audit
});

test('prompt carries the no-guessing guardrail and July has no store note', () => {
  const lines = V.computeVariances(V.matchRows(budget, actuals, '2025-07'), cfg);
  const p = V.buildPrompt(lines.filter(l => l.material === 'Y'), V.buildSummary(lines), notes, '2025-07', cfg.company);
  assert.match(p, /Driver to be confirmed with <department>/);
  assert.ok(!notes.some(n => n.month === '2025-07' && n.department === 'Sales'));
});
