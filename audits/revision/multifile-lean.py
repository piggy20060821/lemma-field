"""Independently authored cross-module tests; only these fixed Lean files are run."""
import hashlib,json,os,subprocess,tempfile
from pathlib import Path
here=Path(__file__).resolve().parent
checker=here/'candidate/verifier'
with tempfile.TemporaryDirectory(prefix='qa-modules-') as place:
 root=Path(place);env={**os.environ,'ELAN_TOOLCHAIN':'leanprover/lean4:v4.35.0','LEAN_PATH':place}
 def run(cmd,**kw):return subprocess.run(cmd,cwd=root,env=env,check=True,capture_output=True,**kw).stdout
 lean='lean'; exporter=str(Path(run([lean,'--print-prefix']).decode().strip())/'bin/leanexport')
 (root/'FieldDeps').mkdir()
 owners=[];mods=[]
 for name,code in [('identity','theorem QA.identity (q : Prop) (h : q) : q := h\n'),('spare','theorem QA.spare : True := trivial\n')]:
  digest=hashlib.sha256(code.encode()).hexdigest();module='FieldDeps.D'+digest;rel='FieldDeps/D'+digest
  (root/(rel+'.lean')).write_text(code);run([lean,'-o',rel+'.olean',rel+'.lean'])
  mods.append(module);owners.append({'module':digest,'declaration':'QA.'+name})
 head=''.join('import '+m+'\n' for m in mods)
 (root/'Parents.lean').write_text(head)
 (root/'Derived.lean').write_text(head+'theorem QA.helper (P : Prop) (v : P) : P := QA.identity P v\ntheorem QA.child (P : Prop) (v : P) : P := QA.helper P v\ntheorem QA.unused : True := trivial\n')
 for m in ['Parents','Derived']: run([lean,'-o',m+'.olean',m+'.lean'])
 names=['QA.identity','QA.spare']
 ownerMap=json.loads(run([lean,'--run',str(checker/'Owners.lean'),'Parents',*names]));assert ownerMap==dict(zip(names,mods))
 (root/'owners.json').write_text(json.dumps(owners))
 for m,tgts in [('Parents',names),('Derived',names+['QA.child','QA.unused'])]:
  (root/(m+'.ndjson')).write_bytes(run([exporter,m,'--',*tgts]))
 audit=json.loads(run([lean,'--run',str(checker/'DependencyAudit.lean'),'Derived.ndjson','Parents.ndjson','owners.json','QA.child','QA.unused']))
 assert len(audit['QA.child'])==1 and audit['QA.child'][0]['path']==['QA.child','QA.helper','QA.identity']
 assert audit['QA.unused']==[]
 (here/'multi-lean.json').write_text(json.dumps({'declarationOwners':ownerMap,'measuredPaths':audit},indent=2)+'\n')
 print('two immutable parent files, correct owner digests, transitive use path and unused import omission')
