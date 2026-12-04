import {createHash} from 'node:crypto';
import {mkdir,copyFile,readFile} from 'node:fs/promises';
import {build} from 'esbuild';
const root=new URL('../',import.meta.url);
const read=name=>readFile(new URL(name,root),'utf8');
const hash=s=>createHash('sha256').update(s).digest('hex');
const [css,client,model,proof,challenge,referenceRaw,config,seedIndex,previousIndex]=await Promise.all(
  ['public/site.css','public/site.js','public/reset-model.js','seed/Solution.lean','seed/Challenge.lean','verifier/reference-receipt.json','seed/comparator.json','semantic/seed-index.json','semantic/seed-index-v1.json'].map(read));
const reference=JSON.parse(referenceRaw),targets=JSON.parse(config).theorem_names;
if (reference.outcome!=='accepted'||reference.comparatorExit!==0||reference.proofHash!==hash(proof)||
    reference.challengeHash!==hash(challenge)||reference.logDigest!==hash(reference.transcript)||
    targets.some(name=>!Array.isArray(reference.axiomAudit[name]) || !reference.claims.includes(name)))
  throw Error('Reference proofs, frozen statements and verification evidence must match before building.');
const assets={css,client,model,modelTag:hash(model),proof,challenge,config,reference,targets,proofHash:hash(proof),challengeHash:hash(challenge),
  cssTag:hash(css),clientTag:hash(client),seedIndex:JSON.parse(seedIndex).declarations,previousIndex:JSON.parse(previousIndex).declarations};
const skillFiles=['SKILL.md','scripts/inherit.mjs','agents/openai.yaml'];
assets.skillFiles=Object.fromEntries(await Promise.all(skillFiles.map(async file=>{
  const body=await read('skills/lemmafield/'+file);
  return [file,{body,tag:hash(body)}];
})));
const icon=await readFile(new URL('public/lemmafield-icon.png',root));
assets.icon={base64:icon.toString('base64'),tag:hash(icon)};
for (const form of [...Object.values(assets.seedIndex),...Object.values(assets.previousIndex)]) {
  if (form && (hash(form.canonical)!==form.hash || form.certificate.challengeSha256!==reference.challengeHash))
    throw Error('Stale semantic witness');
}
await mkdir(new URL('dist/.openai/',root),{recursive:true});
await copyFile(new URL('.openai/hosting.json',root),new URL('dist/.openai/hosting.json',root));
await build({entryPoints:[new URL('src/registry.js',root).pathname],outfile:new URL('dist/server/index.js',root).pathname,
  format:'esm',platform:'browser',target:'es2022',bundle:true,
  plugins:[{name:'local-assets',setup(builder){
    builder.onResolve({filter:/^lemmafield:assets$/},()=>({path:'assets',namespace:'project'}));
    builder.onLoad({filter:/.*/,namespace:'project'},()=>({contents:'export const assets='+JSON.stringify(assets)}));
  }}]});
console.log('Built Lemmafield with verified reference artifacts.');

