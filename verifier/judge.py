"""Runs inside the ephemeral, offline Linux filesystem assembled by worker.py."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from dependencies import canonical_hash, manifest_hash

WORK = Path("/work")
INPUT = Path("/input")
LAKE = "/opt/lean/bin/lake"
VERSION = "4.35.0"
COMMIT = "eb6cafb7290e8bd5f2937522d8d804f58f02bafc"
POLICY = "lemmafield-lean-4.35-v1"
AXIOMS = ["propext", "Quot.sound", "Classical.choice"]
KERNELS = ["lean", "lean-paranoid", "lean4lean", "nanoda", "con-leche", "con-ron"]


def make_project(dirname, challenge, proof, names, dependencies=None, side=None):
    root = WORK / dirname
    root.mkdir()
    for filename in ["lakefile.toml", "lean-toolchain", "lake-manifest.json"]:
        shutil.copyfile(INPUT / filename, root / filename)
    if dependencies:
        modules = root / "FieldDeps"
        modules.mkdir()
        with (root / "lakefile.toml").open("a") as config:
            config.write('\n[[lean_lib]]\nname = "FieldDeps"\n')
        for module in dependencies["modules"]:
            (modules / ("D" + module["sha256"] + ".lean")).write_bytes(module[side].encode("utf-8"))
    (root / "Challenge.lean").write_bytes(challenge)
    if proof is not None:
        (root / "Solution.lean").write_bytes(proof)
    config = json.dumps({
        "challenge_module": "Challenge", "solution_module": "Solution",
        "theorem_names": names, "definition_names": [], "permitted_axioms": AXIOMS,
    }, sort_keys=True, separators=(",", ":")).encode()
    (root / "comparator.json").write_bytes(config)
    return root, hashlib.sha256(config).hexdigest()


def digest_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(65536):
            digest.update(chunk)
    return digest.hexdigest()


def run_logged(command, cwd, exported=None):
    # Disk use belongs to the memory-capped tmpfs. Never interpret or display
    # text emitted by a submission; Comparator's process exit decides the gate.
    filename = cwd / "log"
    with filename.open("wb") as output:
        proc = subprocess.run(command, cwd=cwd, stdin=subprocess.DEVNULL,
                              stdout=exported if exported is not None else output,
                              stderr=output, check=False)
    digest = digest_file(filename)
    filename.unlink()
    return proc.returncode, digest


def isolated_command(project, command, writable):
    # An output file descriptor, opened by this supervisor, is the only route
    # by which an NDJSON export leaves the producer. The kernel-audit program,
    # the opposite build tree, and previous exports are hidden by fresh mounts.
    args = ["/usr/bin/bwrap", "--unshare-all", "--new-session", "--die-with-parent",
            "--ro-bind", "/", "/", "--tmpfs", "/work", "--tmpfs", "/input", "--tmpfs", "/tmp",
            "--dir", "/tmp/home", "--tmpfs", "/run", "--tmpfs", "/var",
            "--ro-bind", str(project), "/job", "--chdir", "/job", "--clearenv",
            "--setenv", "PATH", "/opt/lean/bin:/usr/bin:/bin", "--setenv", "HOME", "/tmp/home",
            "--setenv", "LEAN_PATH", "/job/.lake/build/lib/lean", "--setenv", "LANG", "C.UTF-8",
            "--setenv", "LEAN_ABORT_ON_PANIC", "1", "--proc", "/proc", "--dev", "/dev"]
    if writable:
        args += ["--bind", str(project / ".lake"), "/job/.lake"]
    return args + ["--", *command]


def build_export(module, source, names, dependencies=None, label=None):
    label = label or module
    project, _ = make_project("build-" + label, source if module == "Challenge" else b"",
                              source if module == "Solution" else None, names, dependencies,
                              "challenge" if module == "Challenge" else "source")
    (project / ".lake").mkdir()
    rc, log_hash = run_logged(isolated_command(project, [LAKE, "build", module], True), project)
    if rc != 0:
        return rc, log_hash, None
    targets = json.loads(Path("/verifier/targets.json").read_bytes()) + names
    export = WORK / (label + ".ndjson")
    command = ["/opt/lean/bin/leanexport", module, "--", *targets]
    with export.open("xb") as out:
        rc, log_hash = run_logged(isolated_command(project, command, False), project, out)
    if rc == 0:
        export.chmod(0o400)
    return rc, log_hash, export


def compare_exports(project, spec_export, solution_export):
    return run_logged([LAKE, "comparator", "--paranoid", "--challenge-from-export", str(spec_export),
                       "--solution-from-export", str(solution_export)], project)


def parent_reference(bundle):
    # The child never enters either of these independent projects. Recheck all
    # advertised parents against their reviewed declarations in one Comparator run.
    names = sorted(name for module in bundle["modules"] for name in module["claims"])
    imports = "".join("import FieldDeps.D" + h + "\n" for h in bundle["roots"]).encode()
    rc, diag, spec = build_export("Challenge", imports, names, bundle, "ParentSpecs")
    if rc:
        return None, ("dependency_challenge_build", diag)
    spec_project = WORK / "build-ParentSpecs"
    # The trusted helper loads ONLY .oleans built from the approved challenges.
    command = isolated_command(spec_project, ["/opt/lean/bin/lean", "--run",
                                              "/verifier/Owners.lean", "Challenge", *names], False)
    raw = WORK / "owners-output.json"
    with raw.open("xb") as out:
        rc, diag = run_logged(command, spec_project, out)
    if rc or raw.stat().st_size > 120000:
        return None, ("dependency_ownership", diag)
    expected = {n: "FieldDeps.D" + m["sha256"] for m in bundle["modules"] for n in m["claims"]}
    try:
        observed = json.loads(raw.read_bytes())
    except (ValueError, OSError, RecursionError):
        observed = None
    if observed != expected:
        return None, ("dependency_ownership", digest_file(raw))
    rc, diag, ref = build_export("Solution", imports, names, bundle, "ParentProofs")
    if rc:
        return None, ("dependency_solution_build", diag)
    compare, _ = make_project("parent-compare", imports, imports, names)
    rc, diag = compare_exports(compare, spec, ref)
    if rc:
        return None, ("dependency_comparator", diag)
    return ref, None


def dependency_audit(solution_export, ref, bundle, claims):
    ownerfile = WORK / "used-owners.json"
    owners = [{"declaration": n, "module": m["sha256"]} for m in bundle["modules"] for n in m["claims"]]
    ownerfile.write_text(json.dumps(owners), encoding="utf-8")
    raw = WORK / "provenance-output.json"
    root = WORK / "dependency-audit"
    root.mkdir()
    with raw.open("xb") as out:
        rc, diag = run_logged(["/opt/lean/bin/lean", "--run", "/verifier/DependencyAudit.lean",
                               str(solution_export), str(ref), str(ownerfile), *claims], root, out)
    if rc or raw.stat().st_size > 100000:
        return None, diag
    rows = json.loads(raw.read_bytes())
    if not isinstance(rows, dict) or set(rows) != set(claims):
        raise RuntimeError("Incomplete kernel provenance")
    return {"version": 1, "method": "lean-export-parent-closure-v1", "manifestSha256": manifest_hash(bundle),
            "referenceExportSha256": digest_file(ref), "targets": rows}, None


def audit(export, names):
    root = WORK / "audit"
    root.mkdir()
    proc = subprocess.run(["/opt/lean/bin/lean", "--run", "/verifier/Audit.lean", "--with-types", str(export), *names],
                          cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=False)
    if proc.returncode or len(proc.stdout) > 248000:
        raise RuntimeError("Official axiom closure audit failed")
    data = json.loads(proc.stdout)
    rows, types = data["axioms"], data["types"]
    if set(types) != set(names) or any(
            not isinstance(item.get("text"), str) or not 0 < len(item["text"]) <= 2400
            or not isinstance(item.get("truncated"), bool) for item in types.values()):
        raise RuntimeError("Invalid kernel claim text")
    if set(rows) != set(names) or any(
            not isinstance(acc, list) or any(a not in AXIOMS for a in acc) for acc in rows.values()):
        raise RuntimeError("Invalid axiom audit result")
    return rows, types


def control_check():
    source = b"theorem LemmafieldControl : True := True.intro\n"
    root, _ = make_project("control", source, source, ["LemmafieldControl"])
    rc, _ = run_logged([LAKE, "comparator", "--paranoid"], root)
    return rc == 0


def semantics(challenge, names, has_parents=False):
    # This independent directory contains only the reviewed statement. It has
    # no .olean, build cache or file produced during candidate compilation.
    if not Path("/semantic/compute.mjs").is_file() or not Path("/opt/node/bin/node").is_file():
        return None
    folder = WORK / "semantic"
    folder.mkdir()
    (folder / "Challenge.lean").write_bytes(challenge)
    env = os.environ.copy()
    env.pop("LEMMAFIELD_REVIEWED_LIB", None)
    if has_parents:
        env["LEMMAFIELD_REVIEWED_LIB"] = str(WORK / "build-Challenge" / ".lake" / "build" / "lib" / "lean")
    try:
        with (folder / "result").open("wb") as out:
            result = subprocess.run(["/opt/node/bin/node", "/semantic/compute.mjs",
                                     str(folder / "Challenge.lean"), *names],
                                    cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=out,
                                    stderr=subprocess.DEVNULL, timeout=60, check=False)
        result_file = folder / "result"
        if result.returncode == 0 and result_file.stat().st_size <= 220000:
            value = json.loads(result_file.read_bytes())
            if (isinstance(value, dict) and value.get("version") in ("lf-struct-v1", "lf-struct-v2")
                    and isinstance(value.get("declarations"), dict)
                    and set(value["declarations"]).issubset(names)):
                return value
    except (ValueError, OSError, subprocess.TimeoutExpired, RecursionError):
        pass
    return None


def transcript(names, exports, axioms, provenance=None):
    lines = [POLICY, "Lean commit " + COMMIT,
             "Frozen challenge export SHA-256 " + exports["challenge"],
             "Frozen solution export SHA-256 " + exports["solution"],
             "Comparator accepted the statements and the permitted-axiom policy.",
             "Replayed successfully: " + ", ".join(KERNELS)]
    lines.extend(name + " uses " + (", ".join(axioms[name]) or "no axioms") for name in names)
    if provenance is not None:
        lines.append("Dependency audit SHA-256 " + canonical_hash(provenance))
    return "\n".join(lines) + "\n"


def judge():
    start = time.monotonic()
    lean = subprocess.check_output(["/opt/lean/bin/lean", "--version"], text=True, timeout=10)
    if os.getuid() == 0 or VERSION + "," not in lean or COMMIT not in lean:
        raise RuntimeError("wrong user or toolchain")
    names = json.loads((INPUT / "claims.json").read_bytes())
    challenge = (INPUT / "Challenge.lean").read_bytes()
    proof = (INPUT / "Solution.lean").read_bytes()

    manifest = INPUT / "dependencies.json"
    bundle = json.loads(manifest.read_bytes()) if manifest.exists() else None
    ref = None
    compared_targets = list(names)
    if bundle:
        # A child proposition can itself mention a parent theorem as a proof.
        # Comparator must compare that parent's reviewed statement as a theorem target.
        compared_targets.extend(sorted(n for m in bundle["modules"] for n in m["claims"]))
        ref, problem = parent_reference(bundle)
        if problem:
            reason, diag = problem
            return {"outcome": "retry", "reason": reason, "logDigest": diag}

    spec_rc, spec_log, spec_export = build_export("Challenge", challenge, compared_targets, bundle)
    if spec_rc:
        return {"outcome": "retry", "reason": "challenge_build", "logDigest": spec_log}

    rc, log_hash, solution_export = build_export("Solution", proof, compared_targets, bundle)
    root, config_hash = make_project("compare", challenge, proof, compared_targets)
    outcome = "retry"
    reason = "runtime"
    compared = rc == 0
    if compared:
        rc, log_hash = compare_exports(root, spec_export, solution_export)
    if compared and rc == 0:
        outcome, reason = "accepted", "comparator"
    elif rc == 1 and control_check():
        outcome, reason = "rejected", "comparator" if compared else "solution_build"

    result = {
        "outcome": outcome, "reason": reason,
        "tool": "lake comparator", "mode": "paranoid", "policy": POLICY,
        "toolchain": "leanprover/lean4:v" + VERSION, "commit": COMMIT,
        "proofHash": hashlib.sha256(proof).hexdigest(),
        "challengeHash": hashlib.sha256(challenge).hexdigest(),
        "claims": names, "permittedAxioms": AXIOMS,
        "comparatorExit": rc if compared else None, "configSha256": config_hash, "logDigest": log_hash,
        "elapsedMs": int((time.monotonic() - start) * 1000),
        "isolation": "linux-bubblewrap-cgroup-v2",
    }
    if outcome == "accepted":
        result["kernels"] = KERNELS
        result["exports"] = {"challenge": digest_file(spec_export), "solution": digest_file(solution_export)}
        result["axiomAudit"], result["claimTypes"] = audit(solution_export, names)
        result["auditMethod"] = "Lake.Check.checkAxioms/whitelist-subtraction"
        result["rawLogDigest"] = log_hash
        if bundle:
            provenance, error = dependency_audit(solution_export, ref, bundle, names)
            if error:
                return {"outcome": "retry", "reason": "dependency_binding", "logDigest": error}
            result["dependencyAudit"] = provenance
        result["transcript"] = transcript(names, result["exports"], result["axiomAudit"],
                                          result.get("dependencyAudit"))
        result["logDigest"] = hashlib.sha256(result["transcript"].encode("utf-8")).hexdigest()
        evidence = semantics(challenge, names, bool(bundle))
        result["elapsedMs"] = int((time.monotonic() - start) * 1000)
        if evidence is not None:
            with_optional = {**result, "semanticIndex": evidence}
            if len(json.dumps(with_optional, separators=(",", ":")).encode()) < 254000:
                result = with_optional
    return result


if __name__ == "__main__":
    print(json.dumps(judge(), ensure_ascii=True, separators=(",", ":")))
