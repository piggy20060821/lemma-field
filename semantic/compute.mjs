// Operator-side only. The caller must isolate and approve Challenge.lean before invoking this command.
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {compiler, indexDeclaration, legacyVersion, planDeclaration, sameClass, version} from './index.mjs';

const extract = fileURLToPath(new URL('Extract.lean', import.meta.url));
const pinnedLean = 'leanprover/lean4:v4.35.0';
let pinnedLibrary;

function compilerEnvironment(cwd) {
  const env = {PATH:process.env.PATH, ELAN_TOOLCHAIN:pinnedLean};
  for (const key of ['HOME','ELAN_HOME','TMPDIR']) {
    if (process.env[key]) env[key]=process.env[key];
  }
  if (cwd) {
    const paths=[cwd];
    const reviewed=process.env.LEMMAFIELD_REVIEWED_LIB;
    if (reviewed) {
      if (!isAbsolute(reviewed) || reviewed.includes(delimiter))
        throw new TypeError('expected one absolute reviewed Lean library directory');
      // The judge supplies only its isolated Challenge build. The pinned standard library
      // takes precedence over any package of the same name in the additional directory.
      if (!pinnedLibrary) {
        const prefix=execFileSync('lean',['--print-prefix'],{encoding:'utf8',env,timeout:10_000}).trim();
        if (!isAbsolute(prefix) || prefix.includes(delimiter)) throw new Error('invalid pinned Lean prefix');
        pinnedLibrary=join(prefix,'lib','lean');
      }
      paths.push(pinnedLibrary,reviewed);
    }
    env.LEAN_PATH=paths.join(delimiter);
  }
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

function checkNames(names) {
  if (!names.length || names.length>32 || names.some(n => typeof n!=='string' || !/^[A-Za-z_][A-Za-z_0-9']*(?:\.[A-Za-z_][A-Za-z_0-9']*)*$/.test(n)))
    throw new TypeError('one to 32 qualified declaration names required');
}

function withChallenge(challenge, jobOperation) {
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
    return jobOperation(job,challengeSha256);
  } finally {
    rmSync(job,{recursive:true,force:true});
  }
}

function indexIn(job, challengeSha256, names, suppliedWitnesses, profile) {
  const inspect = profile === legacyVersion ? 'inspect-v1' : 'inspect-v2';
  const input = JSON.parse(command(['--run',extract,inspect,'Challenge',...names],job));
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
        input:rows.get(proof.name), witness:plans[i], canonicalExpr:proof.canonicalExpr, challengeSha256, profile,
      });
    }
  }
  return {rows,declarations};
}

export function compute(challenge, names, suppliedWitnesses, profile=version) {
  if (profile !== version && profile !== legacyVersion) throw new TypeError('unknown structural profile');
  checkNames(names);
  return withChallenge(challenge,(job,digest)=>({
    version:profile,declarations:indexIn(job,digest,names,suppliedWitnesses,profile).declarations,
  }));
}

/** Independently compile both sources and have Lean check the composed cross-file equivalence. */
export function compareSources(leftFile, leftName, rightFile, rightName) {
  checkNames([leftName,rightName]);
  const rhs=withChallenge(rightFile,(job,sha)=>indexIn(job,sha,[rightName],null,version));
  return withChallenge(leftFile,(job,sha)=>{
    const lhs=indexIn(job,sha,[leftName],null,version);
    const left=lhs.declarations[leftName], right=rhs.declarations[rightName];
    if (!sameClass(left,right)) return {matched:false,version};
    const [, , universeArity, normal, closure]=JSON.parse(left.canonical);
    const request={
      left:left.witness,right:right.witness,rightExpr:rhs.rows.get(rightName).expr,universeArity,normal,closure,
    };
    const checked=JSON.parse(command(['--run',extract,'bridge-v2','Challenge'],job,JSON.stringify(request)));
    if (checked.kernelChecked!==true) throw new Error('cross-file equivalence failed kernel checking');
    return {
      matched:true,kernelChecked:true,version,hash:left.hash,method:'Iff.trans(left, Iff.symm(right))',
      sources:[left,right].map(row=>({name:row.name,challengeSha256:row.certificate.challengeSha256})),
    };
  });
}

function boundedWitness(source, entry) {
  const witness=entry?.witness;
  if (!source || !witness || !Array.isArray(witness.order) || witness.order.length>32 ||
      !Array.isArray(witness.leaves) || witness.leaves.length>128)
    throw new Error('expected a source file and one bounded certificate');
  return witness;
}

function checkReplay(actual, entry) {
  if (!actual || actual.hash!==entry.hash || actual.canonical!==entry.canonical ||
      actual.version!==entry.version || actual.scope!==entry.scope ||
      ['challengeSha256','sourceTypeSha256','method','compiler','verifier']
        .some(key=>actual.certificate[key]!==entry.certificate?.[key]))
    throw new Error('transport, provenance or exact normal form did not verify');
  return {accepted:true,name:entry.name,version:actual.version,hash:actual.hash};
}

export function replay(source, entry) {
  const witness=boundedWitness(source,entry);
  const {declarations} = compute(source,[entry.name],{[entry.name]:witness},entry.version);
  return checkReplay(declarations[entry.name],entry);
}

/** Upgrade evidence from the same frozen bytes. A null current entry leaves the old row intact. */
export function migrateLegacy(source, entry) {
  if (entry?.version!==legacyVersion) throw new TypeError('expected a v1 certificate');
  const witness=boundedWitness(source,entry);
  checkNames([entry.name]);
  return withChallenge(source,(job,sha)=>{
    if (sha!==entry.certificate?.challengeSha256) throw new Error('source provenance differs');
    const history=indexIn(job,sha,[entry.name],{[entry.name]:witness},legacyVersion);
    const previous=checkReplay(history.declarations[entry.name],entry);
    const {declarations}=indexIn(job,sha,[entry.name],undefined,version);
    return {previous,current:declarations[entry.name]};
  });
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const [, , challenge, ...names]=process.argv;
    if (challenge === '--replay') {
      console.log(JSON.stringify(replay(names[0],JSON.parse(readFileSync(0,'utf8')))));
    } else if (challenge === '--migrate-v1') {
      console.log(JSON.stringify(migrateLegacy(names[0],JSON.parse(readFileSync(0,'utf8')))));
    } else if (challenge === '--compare') {
      if (names.length!==4) throw new Error('expected left file, left declaration, right file, right declaration');
      console.log(JSON.stringify(compareSources(...names)));
    } else {
      console.log(JSON.stringify(compute(challenge,names)));
    }
  } catch (error) {
    console.error(String(error.message));
    process.exitCode=1;
  }
}
