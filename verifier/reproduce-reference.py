"""Reproduce the initial receipt from the fixed, locally authored reference files."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
sys.dont_write_bytecode = True
from judge import AXIOMS, COMMIT, KERNELS, POLICY, digest_file, transcript

HERE = Path(__file__).resolve().parent
SEED = HERE.parent / "seed"
SOURCE_HASHES = {
    "Solution.lean": "da2b34feaeb026d27818f242992cad17afdb1d74157082b4908ef498746ac866",
    "Challenge.lean": "8a983b72963d832dd77c49e4e0b296980336739309e11c182b7f4349ad112a20",
}


def reproduce():
    for filename, digest in SOURCE_HASHES.items():
        if digest_file(SEED / filename) != digest:
            raise ValueError("Only the reviewed initial source bytes may use this reference command.")
    with tempfile.TemporaryDirectory(prefix="lemmafield-reference-") as dirname:
        cwd = Path(dirname)
        # Fixed declarative project; no contributor or ambient Lake configuration.
        (cwd / "lakefile.toml").write_text('name="reference"\n[[lean_lib]]\nname="Challenge"\n[[lean_lib]]\nname="Solution"\n')
        (cwd / "lean-toolchain").write_text("leanprover/lean4:v4.35.0\n")
        for filename in SOURCE_HASHES:
            shutil.copyfile(SEED / filename, cwd / filename)
        claims = ["Lemmafield.Automata.run_append", "Lemmafield.Automata.extend_merge",
                  "Lemmafield.Automata.synchronize_list", "Lemmafield.Euclid.gcd_reduction",
                  "Lemmafield.Euclid.gcd_reduction_reverse", "Lemmafield.Euclid.gcd_orientations"]
        config = {"theorem_names": claims, "challenge_module": "Challenge", "solution_module": "Solution",
                  "permitted_axioms": AXIOMS, "definition_names": []}
        (cwd / "comparator.json").write_text(json.dumps(config, sort_keys=True, separators=(",", ":")))
        def run(command, stdout=subprocess.DEVNULL):
            return subprocess.run(command, cwd=cwd, stdout=stdout, check=True)
        if COMMIT not in run(["lean", "--version"], subprocess.PIPE).stdout.decode():
            raise ValueError("Incorrect compiler commit")
        run(["lake", "build", "Challenge", "Solution"])
        extra = json.loads((HERE / "targets.json").read_bytes())
        for name in ["Challenge", "Solution"]:
            with (cwd / (name + ".ndjson")).open("wb") as out:
                run(["lake", "env", "leanexport", name, "--", *extra, *claims], out)
        command = ["lake", "comparator", "--paranoid", "--challenge-from-export", "Challenge.ndjson",
                   "--solution-from-export", "Solution.ndjson"]
        if sys.platform == "darwin":
            # Both exports were just produced from the two SHA-pinned files above.
            # Public submissions exclusively use the Linux worker.
            command.append("--inadvisably-no-sandbox")
        output = subprocess.run(command, cwd=cwd, capture_output=True, check=True)
        audit = json.loads(run(["lean", "--run", str(HERE / "Audit.lean"), "Solution.ndjson", *claims],
                               subprocess.PIPE).stdout)
        exports = {key.lower(): digest_file(cwd / (key + ".ndjson")) for key in ["Challenge", "Solution"]}
        log = transcript(claims, exports, audit)
        return {"outcome": "accepted", "tool": "lake comparator", "mode": "paranoid", "policy": POLICY,
                "isolation": "locally authored, SHA-pinned reference exports on " + sys.platform,
                "toolchain": "leanprover/lean4:v4.35.0", "commit": COMMIT, "claims": claims,
                "proofHash": SOURCE_HASHES["Solution.lean"], "challengeHash": SOURCE_HASHES["Challenge.lean"],
                "exports": exports, "permittedAxioms": AXIOMS, "kernels": KERNELS,
                "axiomAudit": audit, "auditMethod": "Lake.Check.checkAxioms/whitelist-subtraction",
                "comparatorExit": output.returncode, "transcript": log, "logDigest": hashlib.sha256(log.encode()).hexdigest(),
                "configSha256": digest_file(cwd / "comparator.json")}


if __name__ == "__main__":
    print(json.dumps(reproduce(), indent=2))
