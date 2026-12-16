// Runs every Code node from workflow.json with mocked n8n helpers ($, $json),
// feeding in the sheet rows the Google Sheets nodes would return.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const wf = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'workflow.json'), 'utf8'));
const node = n => wf.nodes.find(x => x.name === n);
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

// Illustrative commentary following the prompt rules (a real run gets this from Claude).
const SAMPLE = `EBITDA came in at £65,175 against a budget of £99,000, an unfavourable variance of -£33,825 (-34.2%). The shortfall is driven by higher delivery and cloud costs.
\n- Operations, Outbound delivery: £90,791 vs £76,000 budget, £14,791 (+19.5%) U. Driver to be confirmed with Operations.\n- Technology, Cloud hosting: £22,483 vs £14,000 budget, £8,483 (+60.6%) U. Cloud costs ran double during the migration to the new e-commerce platform, with old and new systems running in parallel.`;

function run(name, outputs, $json = {}) {
  const $ = n => ({ all: () => outputs[n].map(json => ({ json })), first: () => ({ json: outputs[n][0] }) });
  const fn = new Function('$', '$json', node(name).parameters.jsCode);
  return fn($, $json).map(i => i.json);
}

test('workflow is wired as one chain plus the Claude model', () => {
  assert.strictEqual(wf.nodes.length, 17);
  assert.ok(wf.connections['Claude Chat Model'].ai_languageModel);
  const names = new Set(wf.nodes.map(n => n.name));
  for (const [from, c] of Object.entries(wf.connections)) {
    assert.ok(names.has(from));
    for (const arr of Object.values(c)) for (const t of arr[0]) assert.ok(names.has(t.node), t.node);
  }
});

test('Code nodes run end to end for September 2025', () => {
  const outputs = {
    'Set Report Month': [{ report_month: '2025-09', report_to: 'x@y.com' }],
    'Read Budget': readCsv('budget.csv'), 'Read Actuals': readCsv('actuals.csv'),
    'Read Config': readCsv('config.csv'), 'Read Notes': readCsv('notes.csv'),
  };
  const [calc] = run('Calculate Variances', outputs);
  outputs['Calculate Variances'] = [calc];
  assert.strictEqual(calc.lines.length, 27);
  assert.ok(calc.recon.ok);
  assert.ok(calc.material.some(l => l.account === 'Cloud hosting'));
  assert.match(calc.prompt, /Cloud costs ran double/);

  const [email] = run('Build Report Email', outputs, { text: SAMPLE });
  assert.match(email.html, /Kestrel Outdoor Co\./);
  assert.match(email.subject, /2025-09/);
  fs.writeFileSync(path.join(__dirname, '..', 'docs', 'sample-email-2025-09.html'), email.html);

  assert.strictEqual(run('Prepare Output Rows', outputs).length, 27);
  assert.strictEqual(run('Prepare Summary Rows', outputs).length, 5);
  const [log] = run('Prepare Log Row', outputs);
  assert.strictEqual(log.reconciliation, 'passed');
});
