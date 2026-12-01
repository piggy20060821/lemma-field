"""Check a pinned official archive and choose up to 1,024 module/proof pairs deterministically."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tarfile

COMMIT='c44e0c8ee63ca166450922a373c7409c5d26b00b'
TREE='fdf252e589fb338709bf537ba48ce79a78cbe5e9'
ARCHIVE='https://codeload.github.com/leanprover-community/mathlib4/tar.gz/'+COMMIT
API='https://api.github.com/repos/leanprover-community/mathlib4/git/'
DOJO='https://zenodo.org/records/15382959/files/leandojo_benchmark_4.tar.gz'
ARCHIVE_SHA='9fce64f31ba5612df46871eee8b4581c81c120604deb08cc35fa9f0fb543a425'
DOJO_SHA='04ea2a858977db32d53ccdf7b51f0a5e0d505418d57d96c945914ff75886228c'
SALT=b'lemmafield-source-storage-v1\x00'
def sha(b):return hashlib.sha256(b).hexdigest()
def rank(s):return hashlib.sha256(SALT+s.encode()).digest()
def get(file,url):
    if not file.is_file():subprocess.run(['curl','-fLsS','--retry','2',url,'-o',str(file)],check=True)
    return file
def run():
    a=argparse.ArgumentParser();a.add_argument('private_dir',type=Path);a.add_argument('manifest',type=Path);a.add_argument('--dojo-archive',type=Path);args=a.parse_args()
    d=args.private_dir;d.mkdir(parents=True,exist_ok=True);objects=d/'bodies';objects.mkdir(exist_ok=True)
    archive=get(d/'mathlib.tar.gz',ARCHIVE);dojo=get(args.dojo_archive or d/'dojo.tar.gz',DOJO)
    assert sha(archive.read_bytes())==ARCHIVE_SHA and sha(dojo.read_bytes())==DOJO_SHA
    commit=json.loads(get(d/'commit.json',API+'commits/'+COMMIT).read_bytes())
    tree=json.loads(get(d/'verified-tree.json',API+'trees/'+TREE+'?recursive=1').read_bytes())
    assert commit['sha']==COMMIT and commit['tree']['sha']==TREE and tree['sha']==TREE and not tree['truncated']
    blobs={e['path']:e for e in tree['tree'] if e['type']=='blob'}
    perpath=defaultdict(list)
    with tarfile.open(dojo) as t:
        for split in ['test','val']:
            for r in json.load(t.extractfile('leandojo_benchmark_4/random/'+split+'.json')):
                if r['url']!='https://github.com/leanprover-community/mathlib4' or r['commit']!=COMMIT:continue
                path=r['file_path']
                if not path.startswith('Mathlib/') or not path.endswith('.lean') or not r['traced_tactics']:continue
                if r['start'][1]!=1 or r['traced_tactics'][-1]['state_after']!='no goals':continue
                perpath[path].append((r['full_name'],r['start'],r['end']))
    head=re.compile(r'(?m)^\s*(?:protected\s+)?(?:theorem|lemma)\s+([^\s:({\[⦃]+)')
    # Read members in archive order; do not unpack paths supplied by the archive.
    candidates=[]
    with tarfile.open(archive,'r|gz') as t:
        for m in t:
            prefix='mathlib4-'+COMMIT+'/'
            if not m.isfile() or not m.name.startswith(prefix):continue
            path=m.name[len(prefix):]
            if path not in perpath:continue
            content=t.extractfile(m).read();blob=hashlib.sha1(b'blob '+str(len(content)).encode()+b'\0'+content).hexdigest()
            assert blobs[path]['sha']==blob and blobs[path]['size']==len(content)
            lines=content.decode('utf8').split('\n')
            for name,start,end in sorted(perpath[path],key=lambda x:rank(x[0])):
                first,last=start[0]-1,end[0]-1
                if not 0<=first<=last<len(lines) or end[1]!=len(lines[last])+1:continue
                fragment='\n'.join(lines[first:last+1]);h=head.search(fragment)
                if not h or not (name==h[1] or name.endswith('.'+h[1])) or not re.search(r':=\s*by\b',fragment):continue
                proof=fragment.encode();candidates.append((path,blob,content,name,start,end,proof));break
    chosen=sorted(candidates,key=lambda row:rank(row[0]))[:1024]
    assert len({c[3] for c in chosen})==len(chosen)
    records=[]
    for path,blob,content,name,start,end,proof in chosen:
        h1,h2=sha(content),sha(proof)
        for h,value in [(h1,content),(h2,proof)]: (objects/h).write_bytes(value)
        records.append(dict(path=path,gitBlob=blob,moduleSha256=h1,moduleBytes=len(content),declaration=name,start=start,end=end,proofSha256=h2,proofBytes=len(proof)))
    args.manifest.write_text(json.dumps(dict(schema=1,commit=COMMIT,tree=TREE,archive=ARCHIVE,archiveSha256=ARCHIVE_SHA,archiveBytes=archive.stat().st_size,traceDoi='10.5281/zenodo.15382959',traceArchiveSha256=DOJO_SHA,candidateModules=len(candidates),samplingSalt='lemmafield-source-storage-v1',records=records),ensure_ascii=False,separators=(',',':'))+'\n')
    print('eligible modules',len(candidates),'sampled',len(records))
if __name__=='__main__':run()
