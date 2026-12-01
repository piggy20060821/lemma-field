"""Download the named public LeanDojo release; emit a private metadata-only benchmark input."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tarfile

URL = "https://zenodo.org/records/15382959/files/leandojo_benchmark_4.tar.gz"
MD5 = "1c7c4727e6d94ba79994408efe5f73dd"
COMMIT = "c44e0c8ee63ca166450922a373c7409c5d26b00b"
SALT = "lemmafield-leandojo-v2-sample-1"
# Conservative command head. Ignore nested/quoted attributes, doc comments, private
# declarations, macros, and every unrecognized syntax rather than classify by substring.
HEAD = re.compile(r"^\s*(?:@\[[\w.\s,:=+\-↑↓]*\]\s*)*(?:(?:protected|noncomputable)\s+)*(theorem|lemma)\s+([^\s:(\[{⦃]+)")
def line(obj):
    return (json.dumps(obj,ensure_ascii=False,separators=(",",":"))+"\n").encode()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("private_directory",type=Path)
    parser.add_argument("--archive",type=Path)
    args=parser.parse_args()
    directory=args.private_directory;directory.mkdir(parents=True,exist_ok=True)
    archive=args.archive or directory/"public.tar.gz"
    if not archive.is_file():
        subprocess.run(["curl","--fail","--location","--retry","3","--output",str(archive),URL],check=True)
    md5=hashlib.md5();sha=hashlib.sha256()
    with archive.open("rb") as f:
        for data in iter(lambda:f.read(2**20),b""):md5.update(data);sha.update(data)
    if md5.hexdigest()!=MD5:raise ValueError("archive does not match the publisher's checksum")
    by_name={};ambiguous=set();matched=0; scanned=0
    with tarfile.open(archive) as t:
        info=json.load(t.extractfile("leandojo_benchmark_4/metadata.json"))
        assert info["from_repo"]=={"url":"https://github.com/leanprover-community/mathlib4","commit":COMMIT}
        for raw in t.extractfile("leandojo_benchmark_4/corpus.jsonl"):
            row=json.loads(raw);p=row["path"]
            if not p.startswith("Mathlib/") or not p.endswith(".lean"):continue
            for entry in row["premises"]:
                scanned+=1;name=entry["full_name"];code=entry["code"]
                m=HEAD.match(code)
                if not m or not name or len(name.encode("utf-16-le"))//2>250:continue
                decl=m.group(2)
                if not(name==decl or name.endswith("."+decl)):continue
                matched+=1
                value=[name,p,m.group(1),code]
                if name in by_name and by_name[name]!=value:ambiguous.add(name)
                else:by_name[name]=value
    for name in ambiguous:by_name.pop(name,None)
    ranked=sorted(by_name,key=lambda n:(hashlib.sha256((SALT+"\0"+n).encode()).digest(),n))
    def emit(names,dest=None):
        digest=hashlib.sha256()
        for n in names:
            data=line(by_name[n]);digest.update(data)
            if dest:dest.write(data)
        return digest.hexdigest()
    report={"dataset":"LeanDojo Benchmark 4 v2","creator":"Ryan Hsiang","doi":"10.5281/zenodo.15382959","url":URL,
            "license":"CC BY 4.0 (dataset)","archiveMd5":MD5,"archiveSha256":sha.hexdigest(),"source":info["from_repo"],
            "mathlibPremisesScanned":scanned,"matchedCommandHeads":matched,"conflictingDuplicateNamesExcluded":len(ambiguous),
            "uniqueEligibleTheoremsAndLemmas":len(ranked),"samplingSalt":SALT,"fullEligibleSha256":emit(sorted(by_name)),
            "rowFormat":"UTF-8 compact JSON array [full_name, mathlib_path, theorem_or_lemma, original_code] + LF",
            "schemaVersion":1,"tiers":[]}
    for total in [10000,100000]:
        selection=ranked[:total-6]
        if len(selection)<total-6:continue
        with (directory/f"rows-{total}.jsonl").open("wb") as out: checksum=emit(selection,out)
        report["tiers"].append({"total":total,"selected":len(selection),"selectedSha256":checksum,
                                 "filesRepresented":len({by_name[n][1] for n in selection}),
                                 "theoremCommands":sum(by_name[n][2]=="theorem" for n in selection),
                                 "lemmaCommands":sum(by_name[n][2]=="lemma" for n in selection)})
    (directory/"provenance.json").write_text(json.dumps(report,indent=2)+"\n")
    print(json.dumps(report,indent=2))

if __name__=="__main__":main()
