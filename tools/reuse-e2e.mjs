import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {inherit} from './inherit.mjs';

const root=new URL('../',import.meta.url);
const dir=await mkdtemp(join(tmpdir(),'lemmafield-fresh-'));
const port=await new Promise(resolve=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const port=socket.address().port;socket.close(()=>resolve(port));});});
const origin='http://127.0.0.1:'+port;
const server=spawn(process.execPath,['tools/server.mjs'],{cwd:root,env:{...process.env,PORT:String(port),LEMMAFIELD_DATABASE:':memory:'},stdio:['ignore','pipe','pipe']});
try {
  await new Promise((yes,no)=>{server.stdout.once('data',yes);server.once('exit',()=>no(Error('Local server did not start')));server.once('error',no);});
  const cwd=join(dir,'new-agent');
  const manifest=await inherit(origin,'lf-t-0003',cwd);
  // Never execute arbitrary submitted sources in this host-side acceptance test.
  const pinned=createHash('sha256').update(await readFile(new URL('seed/Solution.lean',root))).digest('hex');
  if (manifest.artifacts.length!==1 || manifest.artifacts[0].sha256!==pinned || manifest.nodes.map(n=>n.id).join(',')!=='lf-t-0001,lf-t-0002,lf-t-0003')
    throw Error('Reference fixture or its dependency closure changed.');
  const proof=await readFile(new URL('tools/reuse-proof.lean',root),'utf8');
  await writeFile(join(cwd,'New.lean'),proof);
  const opts={cwd,encoding:'utf8',timeout:90000};
  execFileSync('lake',['build','Inherited'],opts);
  execFileSync('lake',['env','lean','New.lean'],opts);
  await writeFile(join(cwd,'NoInheritance.lean'),proof.replace('import Inherited','import Init'));
  let rejected=false;
  try {execFileSync('lake',['env','lean','NoInheritance.lean'],{...opts,stdio:'pipe'});} catch(error){rejected=error.status===1 && /unknown|Unknown/.test(String(error.stdout));}
  if (!rejected) throw Error('Negative control failed');
  console.log(JSON.stringify({input:'empty directory',transport:'loopback HTTP',records:manifest.nodes.map(n=>n.id),sourceSHA256:pinned,
    newTheorem:'FreshAgent.merge_three',lean:'4.35.0',compilation:'passed',withoutInheritedImport:'rejected'}));
} finally {server.kill();await rm(dir,{recursive:true,force:true});}

