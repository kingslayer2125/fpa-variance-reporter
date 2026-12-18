// Builds workflow.json for n8n, embedding src/variance.js in each Code node
// so the workflow and the tests always run the same logic.
const fs = require('fs');
const path = require('path');
const lib = fs.readFileSync(path.join(__dirname, '..', 'src', 'variance.js'), 'utf8')
  .replace(/if \(typeof module[\s\S]*$/, '').trim();

const SHEET = { __rl: true, value: 'PASTE_YOUR_GOOGLE_SHEET_ID', mode: 'id' };
const sheet = name => ({ __rl: true, value: name, mode: 'name' });
let x = 0;
const pos = (gap = 240) => [x += gap, 300];

const code = (name, body, gap) => ({
  parameters: { jsCode: `// ---- shared logic (src/variance.js) ----\n${lib}\n\n// ---- node logic ----\n${body}` },
  name, type: 'n8n-nodes-base.code', typeVersion: 2, position: pos(gap),
});
const read = (name, tab) => ({
  parameters: { operation: 'read', documentId: SHEET, sheetName: sheet(tab), options: {} },
  name, type: 'n8n-nodes-base.googleSheets', typeVersion: 4.5, position: pos(), executeOnce: true,
});
const append = (name, tab) => ({
  parameters: {
    operation: 'append', documentId: SHEET, sheetName: sheet(tab),
    columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [], schema: [] }, options: {},
  },
  name, type: 'n8n-nodes-base.googleSheets', typeVersion: 4.5, position: pos(),
});

const nodes = [
  { parameters: {}, name: 'Run Report', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: pos() },
  {
    parameters: {
      assignments: { assignments: [
        { id: 'm1', name: 'report_month', value: '2025-09', type: 'string' },
        { id: 'm2', name: 'report_to', value: 'you@example.com', type: 'string' },
      ] }, options: {},
    },
    name: 'Set Report Month', type: 'n8n-nodes-base.set', typeVersion: 3.4, position: pos(),
  },
  read('Read Budget', 'Budget'),
  read('Read Actuals', 'Actuals'),
  read('Read Config', 'Config'),
  read('Read Notes', 'Notes'),
  code('Calculate Variances', `const month = $('Set Report Month').first().json.report_month;
const rows = n => $(n).all().map(i => i.json);
const budget = rows('Read Budget'), actuals = rows('Read Actuals'), notes = rows('Read Notes');
const cfg = readConfig(rows('Read Config'));
const lines = computeVariances(matchRows(budget, actuals, month), cfg);   // stops if data is missing
const recon = reconcile(lines, budget, actuals, month);
if (!recon.ok) throw new Error('Reconciliation failed: ' + JSON.stringify(recon.checks.filter(c => !c.ok)));
const summary = buildSummary(lines);
const material = lines.filter(l => l.material === 'Y');
const prompt = buildPrompt(material.slice(), summary, notes, month, cfg.company);
return [{ json: { month, company: cfg.company, lines, summary, material, recon, prompt } }];`),
  {
    parameters: { promptType: 'define', text: '={{ $json.prompt }}' },
    name: 'Draft Commentary', type: '@n8n/n8n-nodes-langchain.chainLlm', typeVersion: 1.5, position: pos(),
  },
  {
    parameters: {
      model: { __rl: true, mode: 'list', value: 'claude-sonnet-5-5', cachedResultName: 'Claude Sonnet 5.5' },
      options: { temperature: 0.2, maxTokensToSample: 800 },
    },
    name: 'Claude Chat Model', type: '@n8n/n8n-nodes-langchain.lmChatAnthropic', typeVersion: 1.3, position: [x + 20, 520],
  },
  code('Build Report Email', `const d = $('Calculate Variances').first().json;
const commentary = $json.text || '';
const html = buildEmailHtml(d.summary, d.material, commentary, d.month, d.company, d.recon);
return [{ json: { subject: d.company + ': budget vs actual variance report, ' + d.month, html, commentary } }];`, 360),
  {
    parameters: {
      sendTo: "={{ $('Set Report Month').first().json.report_to }}",
      subject: '={{ $json.subject }}', emailType: 'html', message: '={{ $json.html }}', options: {},
    },
    name: 'Send Report', type: 'n8n-nodes-base.gmail', typeVersion: 2.1, position: pos(),
  },
  code('Prepare Output Rows', `const d = $('Calculate Variances').first().json;
return d.lines.map(l => ({ json: { month: l.month, department: l.department, gl_code: l.gl_code, account: l.account,
  category: l.category, budget: l.budget, actual: l.actual, variance: l.variance, variance_pct: l.variance_pct,
  direction: l.direction, material: l.material } }));`),
  append('Write Variance Output', 'Variance_Output'),
  code('Prepare Summary Rows', `const d = $('Calculate Variances').first().json;
return d.summary.map(s => ({ json: s }));`),
  append('Write Summary', 'Summary'),
  code('Prepare Log Row', `const d = $('Calculate Variances').first().json;
return [{ json: { timestamp: new Date().toISOString(), report_month: d.month, rows_processed: d.lines.length,
  material_lines: d.material.length, reconciliation: d.recon.ok ? 'passed' : 'failed', status: 'sent' } }];`),
  append('Write Run Log', 'Run_Log'),
];

const chain = ['Run Report', 'Set Report Month', 'Read Budget', 'Read Actuals', 'Read Config', 'Read Notes',
  'Calculate Variances', 'Draft Commentary', 'Build Report Email', 'Send Report', 'Prepare Output Rows',
  'Write Variance Output', 'Prepare Summary Rows', 'Write Summary', 'Prepare Log Row', 'Write Run Log'];
// Lay nodes out left to right. The LLM chain node is drawn wider, so leave extra room after it.
{
  let px = 0;
  for (const name of chain) {
    const n = nodes.find(nd => nd.name === name);
    n.position = [px, 300];
    px += name === 'Draft Commentary' ? 380 : 240;
  }
  const dc = nodes.find(nd => nd.name === 'Draft Commentary');
  nodes.find(nd => nd.name === 'Claude Chat Model').position = [dc.position[0] + 40, 540];
}
const connections = {};
chain.slice(0, -1).forEach((n, i) => { connections[n] = { main: [[{ node: chain[i + 1], type: 'main', index: 0 }]] }; });
connections['Claude Chat Model'] = { ai_languageModel: [[{ node: 'Draft Commentary', type: 'ai_languageModel', index: 0 }]] };

const wf = { name: 'Kestrel FP&A Variance Reporter', nodes, connections, settings: { executionOrder: 'v1' }, pinData: {} };
fs.writeFileSync(path.join(__dirname, '..', 'workflow.json'), JSON.stringify(wf, null, 2));
console.log('workflow.json written:', nodes.length, 'nodes');
