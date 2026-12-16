"""Independent pandas check of the JS engine's numbers for every month."""
import json, subprocess, pandas as pd
b = pd.read_csv('data/budget.csv'); a = pd.read_csv('data/actuals.csv')
m = b.merge(a, on=['month', 'department', 'gl_code', 'account', 'category'], suffixes=('_b', '_a'))
m['var'] = m.amount_a - m.amount_b
m['pct'] = m['var'] / m.amount_b.abs()
m['mat'] = (m['var'].abs() >= 10000) | ((m.pct.abs() >= 0.05) & (m['var'].abs() >= 2000))
js = json.loads(subprocess.check_output(['node', '-e', '''
const V=require("./src/variance");const fs=require("fs");
const r=f=>{const [h,...rows]=fs.readFileSync("data/"+f,"utf8").trim().split("\\n");const c=h.split(",");return rows.map(l=>Object.fromEntries(l.split(",").map((v,i)=>[c[i],v])))};
const b=r("budget.csv"),a=r("actuals.csv"),cfg=V.readConfig(r("config.csv"));
const out=[];for(const m of [...new Set(b.map(x=>x.month))]) for(const l of V.computeVariances(V.matchRows(b,a,m),cfg)) out.push(l);
console.log(JSON.stringify(out));''']))
j = pd.DataFrame(js)
x = m.merge(j, on=['month', 'department', 'gl_code'])
assert len(x) == 324
assert (x['var'] == x['variance']).all()
assert ((x.mat) == (x.material == 'Y')).all()
print('cross-check OK: 324 lines, material lines =', int(x.mat.sum()))
print(x[x.mat].groupby('month').size().to_dict())
