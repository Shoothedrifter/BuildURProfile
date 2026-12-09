import {existsSync, readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {materializeResumeSource} from '../packages/contracts/src/resume-layout.ts';
import {decorationOnly} from '../packages/contracts/src/resume-unicode.ts';

const compact = value => value.normalize('NFKC').replace(/\p{White_Space}/gu, '');
const identityValue = (key, value) => key === 'phone' ? compact(value).replace(/[()-]/g, '')
  : key === 'email' ? compact(value).toLowerCase() : compact(value);

/** Compare source-backed output with human-labelled semantics, not model summaries. */
export function evaluateSemanticPlan(layout, plan, expected) {
  const failures = new Set();
  try { materializeResumeSource(layout, plan); }
  catch { failures.add('SOURCE_VALIDATION'); }
  const spans = new Map(layout.spans.map(s => [s.spanId, Array.from(s.text)]));
  const items = (plan.anchors ?? []).filter(a => a.kind !== 'basicInfo').map((a, index) => ({
    index, kind:a.kind, text:compact(a.sourceRefs.map(r => (spans.get(r.spanId) ?? []).slice(r.start, r.end).join('')).join(''))
  }));
  const used = new Set();
  for (const wanted of expected.items) {
    const found = items.filter(item => item.kind === wanted.kind && wanted.contains.every(text => item.text.includes(compact(text))));
    if (!found.length) failures.add('MODULE_ASSIGNMENT');
    else if (found.length !== 1 || used.has(found[0].index)) failures.add('ITEM_GROUPING');
    else used.add(found[0].index);
  }
  if (items.length !== expected.items.length) failures.add('ITEM_GROUPING');
  const actualIdentity = Object.fromEntries((plan.identityFields ?? []).map(f => [f.key, identityValue(f.key, f.value)]));
  const wantedIdentity = Object.fromEntries(Object.entries(expected.identity).map(([key, value]) => [key, identityValue(key, value)]));
  if (Object.keys(actualIdentity).length !== Object.keys(wantedIdentity).length ||
      Object.entries(wantedIdentity).some(([key, value]) => actualIdentity[key] !== value)) failures.add('IDENTITY_FIELDS');
  if (expected.ordinaryExcludes.some(value => items.some(item => item.text.includes(compact(value))))) failures.add('IDENTITY_ISOLATION');
  return {passed:failures.size === 0, failures:[...failures], ordinaryItems:items.length, identityFields:Object.keys(actualIdentity).length};
}

/** Independent source ranges define category ownership, not generated labels. */
export function evaluateSkillSemanticPlan(layout,plan,expected) {
 const failures=new Set();
 try{materializeResumeSource(layout,plan);}catch{failures.add('SOURCE_VALIDATION');}
 const spans=new Map(layout.spans.map(s=>[s.spanId,Array.from(s.text)]));
 const items=plan.anchors.filter(a=>a.kind!=='basicInfo'),used=new Set();
 const contains=(anchor,refs)=>refs.every(r=>spans.get(r.spanId).slice(r.start,r.end).every((char,i)=>
  decorationOnly(char)||anchor.sourceRefs.some(o=>o.spanId===r.spanId&&o.start<=r.start+i&&o.end>r.start+i)));
 for(const wanted of expected.items){const hits=items.map((a,i)=>({a,i})).filter(({a})=>a.kind===wanted.kind&&contains(a,wanted.sourceRefs));
  if(hits.length!==1)failures.add('SKILL_CATEGORY_OWNERSHIP');
  else if(used.has(hits[0].i))failures.add('SKILL_CATEGORY_MERGED');else used.add(hits[0].i);
 }
 if(items.length!==expected.items.length)failures.add('ITEM_GROUPING');
 return{passed:!failures.size,failures:[...failures],ordinaryItems:items.length,skillItems:items.filter(a=>a.kind==='skills').length};
}

export async function liveProposals(inputs) {
  const {readAgentEnvFile, applyAgentEnvFile} = await import('../apps/launcher/src/agent-env.mjs');
  const env = applyAgentEnvFile({...process.env, PYTHONPATH:resolve('apps/agent/src'), PYTHONUTF8:'1'}, readAgentEnvFile());
  const python = process.env.PYTHON || (existsSync('apps/agent/.venv/bin/python') ? 'apps/agent/.venv/bin/python' : 'apps/agent/.venv/Scripts/python.exe');
  const program = [
    'import asyncio,json,sys,time',
    'from buildurprofile_agent.skills.registry import default_registry',
    'from buildurprofile_agent.providers.text_model import build_text_model',
    'async def main():',
    ' inputs=json.load(sys.stdin); semaphore=asyncio.Semaphore(2)',
    ' async def run(item):',
    '  async with semaphore:',
    '   started=time.monotonic()',
    '   try:',
    '    skill="resume.structure.v2" if item["input"]["version"]=="resume-structure-input-v2" else "resume.structure.v1"',
    '    result=await default_registry().run(skill, {"structureInput":item["input"]}, grants={"text_model":build_text_model()})',
    '   except TimeoutError:',
    '    result={"proposal":None,"fallbackReason":"MODEL_TIMEOUT"}',
    '   except Exception:',
    '    result={"proposal":None,"fallbackReason":"MODEL_UNAVAILABLE"}',
    '   return dict(id=item["id"],result=result,elapsedMs=round((time.monotonic()-started)*1000))',
    ' print(json.dumps(await asyncio.gather(*(run(item) for item in inputs)),ensure_ascii=False))',
    'asyncio.run(main())'
  ].join('\n');
  return new Promise((accept, reject) => {
    const child = spawn(python, ['-c', program], {env, stdio:['pipe','pipe','ignore']});
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.on('error', () => reject(new Error('SEMANTIC_EVALUATION_UNAVAILABLE')));
    child.on('exit', code => {
      if (code !== 0) return reject(new Error('SEMANTIC_EVALUATION_FAILED'));
      try { accept(JSON.parse(output)); } catch { reject(new Error('SEMANTIC_EVALUATION_INVALID')); }
    });
    child.stdin.end(JSON.stringify(inputs));
  });
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.includes('--live') ? 'live' : args.includes('--rules') ? 'rules' : null;
  if (!mode) { console.log('Usage: npm run test:resume-semantics -- --rules|--live [--skills] [--case CASE_ID]'); process.exitCode=2; return; }
  const skills=args.includes('--skills');
  const corpus = JSON.parse(readFileSync(skills?'packages/contracts/fixtures/resume-skill-grouping-acceptance.v1.json':'packages/contracts/fixtures/resume-semantic-acceptance.v1.json', 'utf8'));
  const selected = args.includes('--case') ? args[args.indexOf('--case')+1] : null;
  const cases = corpus.cases.filter(c => !selected || c.id === selected);
  if (!cases.length) throw new Error('SEMANTIC_CASE_NOT_FOUND');
  const {planFromLayout} = await import('../apps/web/src/lib/resumeLayout.ts');
  let proposals = new Map(), compile;
  if (mode === 'live') {
    const api = await import('../apps/web/src/lib/resumeStructure.ts');
    compile = skills?api.compileResumeSkillStructure:api.compileResumeStructure;
    const prepare=skills?api.prepareResumeSkillStructure:api.prepareResumeStructure;
    proposals = new Map((await liveProposals(cases.map(c => ({id:c.id,input:prepare(c.layout)}))))
      .map(result => [result.id, result]));
  }
  const results = cases.map(c => {
    const response = proposals.get(c.id);
    const plan = mode === 'live' ? compile(c.layout, response.result.proposal, {fallbackReason:response.result.fallbackReason}) : planFromLayout(c.layout);
    return {id:c.id, ...(skills?evaluateSkillSemanticPlan:evaluateSemanticPlan)(c.layout, plan, c.expected),
      ...(plan.planning ? {planning:plan.planning, elapsedMs:response.elapsedMs} : {})};
  });
  console.log(JSON.stringify({version:corpus.version, mode, passed:results.filter(r => r.passed).length, total:results.length,
    modelPlanned:results.filter(r => r.planning?.method === 'model').length,
    rulesFallback:results.filter(r => r.planning?.method === 'rules-fallback').length, cases:results}, null, 2));
  if (results.some(r => !r.passed)) process.exitCode=1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(() => { console.error('SEMANTIC_EVALUATION_FAILED'); process.exitCode=1; });
}
