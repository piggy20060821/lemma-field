// Operator-side only. The caller must isolate and approve Challenge.lean before invoking this command.
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {compiler, indexDeclaration, planDeclaration, version} from './index.mjs';

const extract = fileURLToPath(new URL('Extract.lean', import.meta.url));
const pinnedLean = 'leanprover/lean4:v4.35.0';

function compilerEnvironment(cwd) {
  const env = {PATH:process.env.PATH, ELAN_TOOLCHAIN:pinnedLean};
  for (const key of ['HOME','ELAN_HOME','TMPDIR']) {
    if (process.env[key]) env[key]=process.env[key];
  }
  if (cwd) env.LEAN_PATH=cwd;
  return env;
}

function command(args, cwd, input) {
  const proc = spawnSync('lean',args,{
    cwd, input, encoding:'utf8', maxBuffer:8*1024*1024, timeout:45_000,
    env:compilerEnvironment(cwd),
  });
  if (proc.error) throw proc.error;
  if (proc.status!==0) throw new Error('Lean index operation failed: '+(proc.stderr || proc.stdout).slice(-1500));
  return proc.stdout;
}

export function compute(challenge, names, suppliedWitnesses) {
  if (!names.length || names.length>32 || names.some(n => !/^[A-Za-z_][A-Za-z_0-9']*(?:\.[A-Za-z_][A-Za-z_0-9']*)*$/.test(n)))
    throw new TypeError('one to 32 qualified declaration names required');
  const toolchain = execFileSync('lean',['--version'],{
    encoding:'utf8',env:compilerEnvironment(), timeout:10_000,
  });
  if (!toolchain.includes(compiler.split(':')[2])) throw new Error('wrong Lean compiler commit');
  const bytes=readFileSync(challenge);
  if (bytes.length>256000) throw new RangeError('challenge size limit exceeded');
  const challengeSha256=createHash('sha256').update(bytes).digest('hex');
  const job=mkdtempSync(join(tmpdir(),'lemmafield-struct-'));
  try {
    writeFileSync(join(job,'Challenge.lean'),bytes);
    command(['-o','Challenge.olean','Challenge.lean'],job);
    const input = JSON.parse(command(['--run',extract,'inspect','Challenge',...names],job));
    const rows=new Map();
    const plans=[];
    const declarations=Object.fromEntries(names.map(name=>[name,null]));
    for (const datum of input) {
      if (!datum) continue;
      const plan=suppliedWitnesses ? suppliedWitnesses[datum.name] : planDeclaration(datum);
      if (plan && plan.name === datum.name) {
        rows.set(datum.name,datum);
        plans.push(plan);
      }
    }
    if (plans.length) {
      const checked = JSON.parse(command(['--run',extract,'certify','Challenge'],job,JSON.stringify(plans)));
      for (let i=0;i<plans.length;i++) {
        const proof=checked[i];
        if (!proof || proof.name!==plans[i].name) continue;
        declarations[proof.name]=indexDeclaration({
          input:rows.get(proof.name), witness:plans[i], canonicalExpr:proof.canonicalExpr, challengeSha256,
        });
      }
    }
    return {version,declarations};
  } finally {
    rmSync(job,{recursive:true,force:true});
  }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const [, , challenge, ...names]=process.argv;
    if (challenge === '--replay') {
      const [source] = names;
      const entry = JSON.parse(readFileSync(0,'utf8'));
      const witness=entry.witness;
      if (!source || !witness || !Array.isArray(witness.order) || witness.order.length>32 ||
          !Array.isArray(witness.leaves) || witness.leaves.length>128)
        throw new Error('expected a source file and one bounded certificate on stdin');
      const {declarations} = compute(source,[entry.name],{[entry.name]:witness});
      const actual = declarations[entry.name];
      if (!actual || actual.hash!==entry.hash || actual.canonical!==entry.canonical ||
          actual.version!==entry.version ||
          actual.certificate.challengeSha256!==entry.certificate?.challengeSha256 ||
          actual.certificate.sourceTypeSha256!==entry.certificate?.sourceTypeSha256)
        throw new Error('transport or exact normal form did not verify');
      console.log(JSON.stringify({accepted:true,name:entry.name,version:actual.version,hash:actual.hash}));
    } else {
      console.log(JSON.stringify(compute(challenge,names)));
    }
  } catch (error) {
    console.error(String(error.message));
    process.exitCode=1;
  }
}
