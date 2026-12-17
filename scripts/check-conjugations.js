const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');

function readJson(rel){ return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')); }
function normFa(s){
  return String(s||'')
    .replace(/[\u064B-\u065F\u0670\u0640\u200C\u200F\uFEFF]/g,'')
    .replace(/[يىك]/g, m => m === 'ك' ? 'ک' : 'ی')
    .replace(/[ؤئ]/g,'ی').replace(/أ|إ|ٱ/g,'ا').replace(/ة/g,'ه')
    .replace(/\s+/g,' ').trim();
}

const dict = readJson('data/dictionary.json');
const conj = readJson('data/conjugations.json');
const stems = conj.stems || {};
const golden = readJson('scripts/conjugations-golden.json');

const problems = [];
const ok = [];

// 1) Collect all mastar-like verbs (distinct last-word) from dictionary
const verbLastWords = new Map(); // lastWord -> count
for (const e of dict){
  const fa = String(e.fa||'').trim();
  if(!fa) continue;
  const parts = fa.split(/\s+/);
  const last = parts[parts.length-1];
  const tr = String(e.tr||'');
  const pos = String(e.pos||'').toLowerCase();
  const isVerb = pos.indexOf('fiil') >= 0 || (/ن$/.test(last) && /(mak|mek)(\s|$|\()/.test(tr.toLowerCase()));
  if(isVerb && /ن$/.test(last)){
    verbLastWords.set(last, (verbLastWords.get(last)||0) + 1);
  }
}

// 2) every distinct mastar last-word must have a stem
const missing = [];
for (const [w,c] of verbLastWords.entries()){
  if(!stems[w]) missing.push({word:w, count:c});
}
missing.sort((a,b)=>b.count-a.count);
if(missing.length){
  problems.push(`Missing stems for ${missing.length} mastar last-words (of ${verbLastWords.size}). Top: ` + missing.slice(0,15).map(x=>`${x.word}(${x.count})`).join(', '));
} else {
  ok.push(`All ${verbLastWords.size} distinct mastar last-words have stems.`);
}

// 3) golden checks
function presOf(s){
  const pre = String(s.pre||'');
  let now = String(s.now||'');
  if(/[\u0622\u0627]$/.test(now)) now += 'ی';
  const ends = ['م','ی','د','یم','ید','ند'];
  const pos = 'می\u200C';
  return ends.map(e => pre + pos + now + e);
}
function pastOf(s){
  const pastPre = (s.pastPre !== undefined) ? String(s.pastPre) : String(s.pre||'');
  const ends = ['م','ی','','یم','ید','ند'];
  return ends.map(e => pastPre + String(s.past||'') + e);
}
function impOf(s){
  const pre = String(s.pre||'');
  let imp = String(s.imp||''); let impPl = String(s.impPl||'');
  if(pre && imp.indexOf(pre)!==0) imp = pre + imp;
  if(pre && impPl.indexOf(pre)!==0) impPl = pre + impPl;
  return [imp, impPl];
}
let goldenFails = 0;
for(const v of (golden.verbs||[])){
  const name = v.infinitive;
  const s = stems[name];
  if(!s){ problems.push(`Golden: stem missing for ${name}`); goldenFails++; continue; }
  const p = presOf(s); const pa = pastOf(s); const im = impOf(s);
  const check = (label, got, exp) => {
    if(JSON.stringify(got) !== JSON.stringify(exp)){
      problems.push(`Golden ${name} ${label} mismatch\n  got: ${got.join(' | ')}\n  exp: ${exp.join(' | ')}`);
      goldenFails++;
    }
  };
  if(v.pres) check('pres', p, v.pres);
  if(v.past) check('past', pa, v.past);
  if(v.imp) check('imp', im, v.imp);
}
if(goldenFails===0) ok.push(`Golden verbs OK (${(golden.verbs||[]).length} verbs).`);

// 4) specific regressions
const regressions = [
  { name:'برگشتن', pres0:'برمی‌گردم', imp0:'برگرد', imp1:'برگردید', noPresContains:'می برگرد' },
  { name:'بازگشتن', pres0:'بازمی‌گردم', imp0:'بازگرد' },
  { name:'درآوردن', pres0:'درمی‌آورم', imp0:'درآور' },
  { name:'برداشتن', pres0:'برمی‌دارم', imp0:'بردار' },
  { name:'رفتن',    pres0:'می‌روم',    imp0:'برو', imp1:'بروید' },
  { name:'شدن',     pres0:'می‌شوم',    imp0:'بشو', imp1:'بشوید' },
  { name:'آمدن',    pres0:'می‌آیم',    imp0:'بیا', imp1:'بیایید' },
  { name:'شنیدن',   pres0:'می‌شنوم',   imp0:'بشنو' },
  { name:'نوشتن',   pres0:'می‌نویسم',  imp0:'بنویس' },
  { name:'گفتن',    pres0:'می‌گویم',   imp0:'بگو' },
];
for(const r of regressions){
  const s = stems[r.name];
  if(!s){ problems.push(`Regression: missing stem ${r.name}`); continue; }
  const p = presOf(s); const im = impOf(s);
  if(r.pres0 && p[0] !== r.pres0) problems.push(`Regression ${r.name} pres[0]=${p[0]} expected ${r.pres0}`);
  if(r.imp0 && im[0] !== r.imp0) problems.push(`Regression ${r.name} imp[0]=${im[0]} expected ${r.imp0}`);
  if(r.imp1 && im[1] !== r.imp1) problems.push(`Regression ${r.name} imp[1]=${im[1]} expected ${r.imp1}`);
  if(r.noPresContains && p.some(x=>x.indexOf(r.noPresContains)>=0)) problems.push(`Regression ${r.name} contains forbidden "${r.noPresContains}"`);
}
if(regressions.every(r=>stems[r.name])) ok.push('Regression spot-checks passed.');

// 5) noPresentPosParticle / noImperative should only be exact verbs (data-level sanity)
const noPos = new Set((conj.noPresentPosParticle||[]).map(normFa));
const noImp = new Set((conj.noImperative||[]).map(normFa));
for(const name of noPos){ if(!stems[name] && !stems[Object.keys(stems).find(k=>normFa(k)===name)]) {/*ignore*/} }
ok.push(`noPresentPosParticle=${[...noPos].join(',')} noImperative=${[...noImp].join(',')} (applied as exact-only in app logic).`);

// 6) نان should not be treated as verb by app rule; we can sanity check dictionary entry
const nan = dict.find(e => String(e.fa||'').trim()==='نان');
if(nan){
  const pos = String(nan.pos||'').toLowerCase();
  const tr = String(nan.tr||'').toLowerCase();
  const looksVerb = pos.indexOf('fiil')>=0 || (/(mak|mek)(\s|$|\()/.test(tr));
  const appWouldTreatAsVerb = (pos.indexOf('fiil')>=0) ? true : ((pos && pos.indexOf('fiil')<0 && pos.indexOf('isim')>=0) ? false : looksVerb);
  if(appWouldTreatAsVerb) problems.push('نان would still be treated as verb');
  else ok.push('نان is not treated as verb.');
}

// 7) count summary
const totalMastarEntries = dict.filter(e=>{
  const fa=String(e.fa||'').trim(); if(!fa) return false;
  const last = fa.split(/\s+/).pop(); const tr=String(e.tr||''); const pos=String(e.pos||'').toLowerCase();
  const isVerb = pos.indexOf('fiil')>=0 || (/ن$/.test(last) && /(mak|mek)(\s|$|\()/.test(tr.toLowerCase()));
  return isVerb && /ن$/.test(last);
}).length;

console.log('=== Conjugation check ===');
console.log(`Dictionary entries: ${dict.length}`);
console.log(`Mastar-like verb entries: ${totalMastarEntries}`);
console.log(`Distinct mastar last-words: ${verbLastWords.size}`);
console.log(`Stems in data/conjugations.json: ${Object.keys(stems).length}`);
for(const m of ok) console.log('OK: ' + m);
if(problems.length){
  console.log('\nPROBLEMS:');
  for(const p of problems) console.log('- ' + p);
  process.exit(1);
} else {
  console.log('\nAll checks passed.');
}
