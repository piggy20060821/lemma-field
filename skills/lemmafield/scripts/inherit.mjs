import {mkdir,writeFile,rename,access,mkdtemp,rm} from 'node:fs/promises';
import {resolve,dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';

async function bounded(url,max,type) {
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if (!response.ok || !response.body) throw Error('Registry returned HTTP '+response.status);
  const chunks=[];let size=0;
  for await (const chunk of response.body) {
    size+=chunk.length;
    if (size>max) throw Error('Artifact response exceeds the byte budget');
    chunks.push(Buffer.from(chunk));
  }
  const bytes=Buffer.concat(chunks);
  return type==='json'?JSON.parse(bytes.toString('utf8')):bytes;
}

// Fetching never invokes Lean. The caller chooses an isolated build environment.
export async function inherit(origin,id,destination) {
  const base=new URL(origin);
  if (base.username||base.password||base.pathname!=='/'||base.search||base.hash ||
      (base.protocol!=='https:' && !(base.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(base.hostname))))
    throw Error('Use an HTTPS origin or local loopback HTTP.');
  if (!/^lf-[tpc]-(?:[a-f0-9]{4}|[a-f0-9]{20})$/.test(id)) throw Error('Invalid record ID');
  const target=resolve(destination);
  try {await access(target);throw Error('Destination already exists');} catch(error){if(error.code!=='ENOENT')throw error;}
  const manifest=await bounded(new URL('/api/v1/records/'+id+'/context?mode=proof',base),3_000_000,'json');
  if (manifest.root!==id || manifest.toolchain!=='leanprover/lean4:v4.35.0' || !Array.isArray(manifest.artifacts) || manifest.artifacts.length>512 ||
      !Array.isArray(manifest.imports) || !manifest.nodes?.some(node=>node.id===id&&node.status==='verified')) throw Error('Expected a pinned verified proof context.');
  await mkdir(dirname(target),{recursive:true});
  const stage=await mkdtemp(join(dirname(target),'.lemmafield-import-'));
  let total=0;
  try {
    await mkdir(join(stage,'FieldDeps'));
    const known=new Set();
    for (const artifact of manifest.artifacts) {
      if (!/^[a-f0-9]{64}$/.test(artifact.sha256) || known.has(artifact.sha256)) throw Error('Invalid or duplicate artifact digest');
      const u=new URL(artifact.url,base);
      if (u.origin!==base.origin || !/^\/api\/v1\/records\/lf-[tp]-[a-f0-9]+\/proof\.lean$/.test(u.pathname) || u.search||u.hash)
        throw Error('Artifact URL is outside this registry');
      const source=await bounded(u,400000,'bytes');total+=source.length;
      if (total>16_000_000 || createHash('sha256').update(source).digest('hex')!==artifact.sha256) throw Error('Artifact integrity or workspace limit failed');
      known.add(artifact.sha256);
      await writeFile(join(stage,'FieldDeps','D'+artifact.sha256+'.lean'),source,{flag:'wx'});
    }
    if (!manifest.imports.length || !manifest.imports.every(h=>known.has(h))) throw Error('Incomplete import set');
    await writeFile(join(stage,'Inherited.lean'),manifest.imports.map(hash=>'import FieldDeps.D'+hash).join('\n')+'\n');
    await writeFile(join(stage,'lean-toolchain'),manifest.toolchain+'\n');
    await writeFile(join(stage,'lakefile.toml'),'name = "inherited"\nversion = "1.0.0"\n[[lean_lib]]\nname = "FieldDeps"\n[[lean_lib]]\nname = "Inherited"\n');
    await writeFile(join(stage,'lemmafield.lock.json'),JSON.stringify({origin:base.origin,...manifest},null,2)+'\n');
    await rename(stage,target);
    return manifest;
  } catch(error) {await rm(stage,{force:true,recursive:true});throw error;}
}
export async function runCli([origin,id,destination]) {
  if (!origin || !id || !destination) throw Error('Usage: node inherit.mjs ORIGIN RECORD_ID NEW_DIRECTORY');
  const result=await inherit(origin,id,destination);
  console.log('Fetched '+result.nodes.length+' records and '+result.artifacts.length+' pinned source files.');
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  await runCli(process.argv.slice(2));
}
