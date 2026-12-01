"""Authenticated queue controller. Only the isolated judge interprets proof code."""
import argparse
import hashlib
import json
import os
import platform
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from dependencies import AmbiguousOwner, check_bundle

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "https://lemma-field.moistswan1.chatgpt.site"
NAME = re.compile(r"[A-Za-z_][A-Za-z_0-9']*(?:\.[A-Za-z_][A-Za-z_0-9']*)*")
ID = re.compile(r"lf-[tp]-(?:[a-f0-9]{4}|[a-f0-9]{20})")
SHA = re.compile(r"[a-f0-9]{64}")
MAX_RESULT = 255000
MIB = 1024 * 1024
PROJECT_FILES = ("lakefile.toml", "lean-toolchain", "lake-manifest.json")
sha = lambda data: hashlib.sha256(data).hexdigest()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def origin():
    value = os.environ.get("LEMMAFIELD_ORIGIN", ORIGIN).rstrip("/")
    parts = urlsplit(value)
    local_fixture = (parts.scheme == "http" and parts.hostname == "127.0.0.1"
                     and os.environ.get("LEMMAFIELD_LOCAL_CONTROLLER") == "1"
                     and not os.environ.get("GITHUB_ACTIONS"))
    if ((parts.scheme != "https" and not local_fixture) or not parts.hostname or parts.username or parts.password
            or parts.query or parts.fragment or parts.path):
        raise ValueError("Configure LEMMAFIELD_ORIGIN as an HTTPS origin")
    return value


def request_json(url, token, body=None, site_token=None, limit=MIB):
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json",
               "Content-Type": "application/json", "User-Agent": "Lemmafield-verifier/1"}
    if site_token is not None:
        parts = urlsplit(url)
        if parts.scheme != "https" or parts.username or parts.password or parts.scheme + "://" + parts.netloc != origin():
            raise ValueError("Refusing private site access outside the configured HTTPS origin")
        headers["OAI-Sites-Authorization"] = "Bearer " + site_token
    request = Request(url, data=json.dumps(body).encode() if body is not None else None, headers=headers)
    with build_opener(NoRedirect()).open(request, timeout=30) as response:
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("Oversized controller response")
        return json.loads(data)


def bearer():
    if os.environ.get("VERIFIER_TOKEN"):
        return os.environ["VERIFIER_TOKEN"]
    # Obtain a fresh short-lived token at receipt time as well as at claim time.
    parts = urlsplit(os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"])
    if (parts.scheme != "https" or not parts.hostname or parts.username or parts.password
            or not parts.hostname.endswith(".actions.githubusercontent.com")):
        raise ValueError("Unexpected Actions OIDC provider")
    params = dict(parse_qsl(parts.query))
    params["audience"] = origin()
    url = urlunsplit(parts._replace(query=urlencode(params)))
    value = request_json(url, os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"])["value"]
    if not isinstance(value, str) or len(value.split(".")) != 3:
        raise ValueError("OIDC provider returned an invalid token")
    return value


def site_access(destination):
    raw = os.environ.get("LEMMAFIELD_SITE_ACCESS")
    if not raw:
        return None
    try:
        config = json.loads(raw)
    except ValueError:
        raise ValueError("Invalid private site access configuration") from None
    if (not isinstance(config, dict) or config.get("origin") != destination
            or urlsplit(destination).scheme != "https"):
        raise ValueError("Private site access does not match the exact HTTPS registry origin")
    token = config.get("token")
    if not isinstance(token, str) or not re.fullmatch(r"[!-~]{1,16384}", token):
        raise ValueError("Invalid private site credential")
    return token


def publish_request(path, body):
    destination = origin()
    site_token = site_access(destination)
    return request_json(destination + "/api/v1/ops/" + path, bearer(), body, site_token, 16 * MIB)


def validate_job(job):
    if not isinstance(job, dict) or not ID.fullmatch(str(job.get("id", ""))):
        raise ValueError("Invalid publication ID")
    if not isinstance(job.get("lease"), str) or not 8 <= len(job["lease"]) <= 256:
        raise ValueError("Invalid lease")
    for field in ["proof", "challenge"]:
        value = job.get(field)
        if not isinstance(value, str) or not 1 <= len(value.encode("utf-8")) <= 360000:
            raise ValueError("Invalid " + field + " size")
        digest = job.get(field + "Hash")
        if not isinstance(digest, str) or not SHA.fullmatch(digest) or sha(value.encode()) != digest:
            raise ValueError("The frozen " + field + " digest does not match")
    claims = job.get("claims")
    if (not isinstance(claims, list) or not 1 <= len(claims) <= 64
            or not all(isinstance(x, str) and len(x) <= 255 and NAME.fullmatch(x) for x in claims)
            or len(set(claims)) != len(claims)):
        raise ValueError("Invalid or duplicate comparator targets")


def write_private(path, value):
    with path.open("x", encoding="utf-8") as out:
        out.write(json.dumps(value))


def claim(path):
    jobs = publish_request("jobs?role=verifier", {})["jobs"]
    if not isinstance(jobs, list) or len(jobs) > 1:
        raise ValueError("Expected at most one leased submission")
    if not jobs:
        print("Queue is empty.")
        return False
    validate_job(jobs[0])
    write_private(path, jobs[0])
    print("Leased " + jobs[0]["id"])
    return True


def build_sandbox(inputs):
    if sys.platform != "linux" or os.geteuid() == 0:
        raise RuntimeError("A non-root Linux worker is required")
    if not Path("/sys/fs/cgroup/cgroup.controllers").is_file():
        raise RuntimeError("A systemd cgroup v2 host is required")
    bwrap = shutil.which("bwrap")
    if not bwrap:
        raise RuntimeError("Install bubblewrap")
    lean = Path(os.environ.get("LEMMAFIELD_LEAN", "/opt/lemmafield/lean-4.35.0")).resolve(strict=True)
    cmd = [bwrap, "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
           "--ro-bind", "/usr", "/usr"]
    for name in ("bin", "sbin", "lib", "lib64"):
        dirname = Path("/") / name
        if dirname.is_symlink():
            cmd += ["--symlink", os.readlink(dirname), str(dirname)]
        elif dirname.is_dir():
            cmd += ["--ro-bind", str(dirname), str(dirname)]
    # No host /proc, /tmp, /home, /run, /etc, checkout, socket, token, or network.
    cmd += ["--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/work",
            "--dir", "/home", "--dir", "/root", "--dir", "/var", "--dir", "/run/user", "--dir", "/job",
            "--dir", "/tmp/home", "--ro-bind", str(lean), "/opt/lean",
            "--ro-bind", str(inputs), "/input", "--ro-bind", str(ROOT / "verifier"),
            "/verifier", "--ro-bind", str(Path(shutil.which("which")).resolve(strict=True)),
            "/opt/lf-tools/which", "--setenv", "PATH", "/opt/lean/bin:/opt/node/bin:/opt/lf-tools:/usr/bin:/bin",
            "--setenv", "HOME", "/tmp/home", "--setenv", "LANG", "C.UTF-8",
            "--setenv", "LEAN_NUM_THREADS", "2", "--setenv", "PYTHONDONTWRITEBYTECODE", "1",
            "--chdir", "/work"]
    # Semantic certificates come exclusively from a trusted program and statement.
    if (ROOT / "semantic" / "compute.mjs").is_file() and shutil.which("node"):
        node = Path(shutil.which("node")).resolve()
        cmd += ["--ro-bind", str(node), "/opt/node/bin/node", "--ro-bind", str(ROOT / "semantic"), "/semantic"]
    cmd += ["--", "/usr/bin/python3", "-I", "/verifier/judge.py"]

    if os.environ.get("LEMMAFIELD_SYSTEM_SERVICE") == "1":
        # Hosted CI has passwordless service setup. The service drops UID and GID
        # before the judge starts. Its child gets no sudo or network authority.
        prefix = ["sudo", "-n", "systemd-run", "--uid=" + str(os.geteuid()), "--gid=" + str(os.getegid())]
    else:
        prefix = ["systemd-run", "--user"]
    return prefix + ["--quiet", "--wait", "--pipe", "--collect",
                     "--property=MemoryAccounting=yes", "--property=MemoryMax=4G",
                     "--property=MemorySwapMax=0", "--property=CPUQuota=200%",
                     "--property=TasksMax=160", "--property=RuntimeMaxSec=540",
                     "--property=LimitNOFILE=512", "--property=LimitFSIZE=67108864",
                     "--property=NoNewPrivileges=yes", "--property=OOMPolicy=kill",
                     "--property=UMask=0077", "--"] + cmd


def failure(kind):
    return {"outcome": "retry", "reason": kind, "logDigest": sha(kind.encode())}


def verify(job):
    validate_job(job)
    try:
        dependencies = check_bundle(job.get("dependencies"), job["challenge"], job["proof"], job["claims"])
    except AmbiguousOwner:
        return failure("dependency_name_conflict")
    except (ValueError, RecursionError):
        return failure("dependency_manifest")
    with tempfile.TemporaryDirectory(prefix="lemmafield-job-") as temp:
        inputs = Path(temp)
        # Only frozen sources and fixed project configuration cross the boundary.
        # The lease, OIDC and private site credentials stay in the controller.
        for filename in PROJECT_FILES:
            shutil.copyfile(ROOT / "seed" / filename, inputs / filename)
        (inputs / "claims.json").write_text(json.dumps(job["claims"]))
        if dependencies:
            (inputs / "dependencies.json").write_text(json.dumps(dependencies, ensure_ascii=False), encoding="utf-8")
        (inputs / "Challenge.lean").write_bytes(job["challenge"].encode("utf-8"))
        (inputs / "Solution.lean").write_bytes(job["proof"].encode("utf-8"))
        cmd = build_sandbox(inputs)
        try:
            proc = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, timeout=565, check=False)
        except subprocess.TimeoutExpired:
            return failure("resource_limit")
        if proc.returncode != 0 or len(proc.stdout) > MAX_RESULT:
            # Only fixed tooling diagnostics leave an unsuccessful sandbox. Its
            # stderr can contain author-controlled tokens and workflow commands.
            print("Isolated judge failed, exit " + str(proc.returncode)
                  + ", diagnostic SHA-256 " + sha(proc.stderr), file=sys.stderr)
            for line in proc.stderr.decode("utf-8", "replace").splitlines():
                if line.startswith(("bwrap:", "Failed to ", "sudo:", "systemd-run:")):
                    print("Runner diagnostic: " + re.sub(r"[^\w .:/=+()'-]", "?", line)[:280], file=sys.stderr)
                    break
            return failure("isolation_or_resource")
        try:
            result = json.loads(proc.stdout)
        except (ValueError, RecursionError):
            return failure("judge_protocol")
        if (not isinstance(result, dict) or result.get("outcome") not in ("accepted", "rejected", "retry")
                or not SHA.fullmatch(str(result.get("logDigest", "")))):
            return failure("judge_protocol")
        if result["outcome"] != "retry" and (
                result.get("proofHash") != job["proofHash"] or result.get("challengeHash") != job["challengeHash"]
                or result.get("claims") != job["claims"]):
            return failure("digest_mismatch")
        return result


def report(job, result):
    validate_job(job)
    receipt = {**result, "proofHash": job["proofHash"], "challengeHash": job["challengeHash"], "lease": job["lease"]}
    if os.environ.get("GITHUB_RUN_ID"):
        receipt["runId"] = os.environ["GITHUB_RUN_ID"]
    for attempt in range(3):
        try:
            publish_request("verification/" + job["id"], receipt)
            print(job["id"] + " " + receipt["outcome"])
            return
        except HTTPError as error:
            if error.code < 500 or attempt == 2:
                raise
        except (TimeoutError, URLError):
            if attempt == 2:
                raise
        time.sleep(2 ** attempt)


def sample_job(challenge, proof, claims):
    return {"id": "lf-t-0001", "lease": "fixture-only", "claims": claims, "challenge": challenge,
            "proof": proof, "challengeHash": sha(challenge.encode()), "proofHash": sha(proof.encode())}


def smoke(state=None):
    seeds = ROOT / "seed"
    names = json.loads((seeds / "comparator.json").read_bytes())["theorem_names"]
    reference = sample_job((seeds / "Challenge.lean").read_text(), (seeds / "Solution.lean").read_text(), names)
    claim_src = "theorem Baseline : 1 = 1 := by sorry\n"
    cases = [
        ("reference", reference, "accepted"),
        ("unfinished", sample_job(claim_src, claim_src, ["Baseline"]), "rejected"),
        ("different type", sample_job(claim_src, "theorem Baseline : True := True.intro\n", ["Baseline"]), "rejected"),
        ("definition instead of theorem", sample_job(claim_src, "def Baseline : 1 = 1 := rfl\n", ["Baseline"]), "rejected"),
    ]
    cases.extend([
        ("unapproved axiom", sample_job(claim_src,
            "axiom Unapproved : False\ntheorem Baseline : 1 = 1 := False.elim Unapproved\n",
            ["Baseline"]), "rejected"),
        ("invalid reviewed statement", sample_job("theorem Baseline : UnknownFormalType := by sorry\n",
            "theorem Baseline : True := True.intro\n", ["Baseline"]), "retry"),
    ])
    results = []
    for label, job, expected in cases:
        started = time.monotonic()
        result = verify(job)
        results.append({
            "case": label, "expected": expected, "observed": result["outcome"], "reason": result.get("reason"),
            "wallMs": round((time.monotonic() - started) * 1000), "logDigest": result["logDigest"],
            "proofSha256": job["proofHash"], "challengeSha256": job["challengeHash"], "claims": job["claims"],
        })
        print(label + ": " + result["outcome"] + " (" + result["logDigest"] + ")", flush=True)
        if result["outcome"] != expected:
            raise RuntimeError("Unexpected smoke-test result for " + label)
        if label == "reference" and state is not None:
            state.mkdir(mode=0o700, parents=True, exist_ok=True)
            write_private(state / "reference-receipt.json", result)
    if state is not None:
        release = Path("/etc/os-release").read_text()
        pretty = next((line.split("=", 1)[1].strip('"') for line in release.splitlines()
                       if line.startswith("PRETTY_NAME=")), "Linux")
        ram = next(line.split(":")[1].strip() for line in Path("/proc/meminfo").read_text().splitlines()
                   if line.startswith("MemTotal:"))
        write_private(state / "smoke-results.json", {
            "schema": 1, "dateUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "os": pretty, "arch": platform.machine(), "kernel": platform.release(),
            "vmLogicalCpus": os.cpu_count(), "vmAvailableRamTotal": ram,
            "policy": "lemmafield-lean-4.35-v1", "passed": True, "cases": results,
            "command": "python3 -B verifier/worker.py smoke --state <new-directory>",
        })


def dependency_smoke(state=None):
    from dependency_smoke import cases, check
    evidence = []
    for label, job, expected, paths in cases():
        started = time.monotonic()
        checked = verify(job)
        check(label, job, checked, expected, paths)
        keys = ("outcome", "reason", "logDigest", "exports", "axiomAudit", "dependencyAudit", "kernels",
                "commit", "policy", "comparatorExit", "isolation", "transcript")
        evidence.append({"case": label, "claims": job["claims"], "proofSha256": job["proofHash"],
                         "challengeSha256": job["challengeHash"], "wallMs": round((time.monotonic() - started) * 1000),
                         **{k: checked[k] for k in keys if k in checked}})
        print(label + ": " + checked["outcome"] + " (" + checked["logDigest"] + ")", flush=True)
    if state is not None:
        state.mkdir(mode=0o700, parents=True, exist_ok=True)
        write_private(state / "dependency-receipts.json", {"version": 1, "arch": platform.machine(),
                      "release": platform.release(), "kernels": 6, "cases": evidence})


def drain(max_jobs=7, start_window=240):
    # A scheduled wake pays for a single toolchain download. The first lease is
    # handled by separate CI steps so an install failure can still be reported.
    started = time.monotonic()
    for _ in range(max_jobs):
        if time.monotonic() - started >= start_window:
            break
        with tempfile.TemporaryDirectory(prefix="lemmafield-controller-") as dirname:
            path = Path(dirname) / "job.json"
            if not claim(path):
                break
            job = json.loads(path.read_bytes())
            result = verify(job)
            report(job, result)
            if result["outcome"] == "retry":
                # An unhealthy worker should not consume the rest of the queue.
                break


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["once", "drain", "claim", "check", "report", "smoke", "dependency-smoke"])
    parser.add_argument("--state", type=Path)
    args = parser.parse_args()
    if args.action == "smoke":
        smoke(args.state)
        dependency_smoke(args.state)
        for test in ("test_binding.py", "test_transport.py"):
            subprocess.run([sys.executable, "-B", str(ROOT / "verifier" / test)], check=True)
        return
    if args.action == "dependency-smoke":
        dependency_smoke(args.state)
        return
    if args.action in {"once", "drain"}:
        drain(max_jobs=1 if args.action == "once" else 7)
        return
    if args.state is None:
        parser.error("use --state with claim, check and report")
    args.state.mkdir(mode=0o700, parents=True, exist_ok=True)
    jobfile = args.state / "job.json"
    resultfile = args.state / "receipt.json"
    if args.action == "claim":
        if jobfile.exists():
            raise RuntimeError("Use a fresh state directory for each lease")
        leased = claim(jobfile)
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a") as out:
                out.write("leased=" + str(leased).lower() + "\n")
        return
    job = json.loads(jobfile.read_bytes())
    if args.action == "check":
        result = verify(job)
        write_private(resultfile, result)
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a") as out:
                out.write("healthy=" + str(result["outcome"] != "retry").lower() + "\n")
    else:
        result = json.loads(resultfile.read_bytes()) if resultfile.exists() else failure("runner_setup")
        report(job, result)


if __name__ == "__main__":
    main()
