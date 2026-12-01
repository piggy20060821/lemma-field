"""Create four real worker receipts for the public, fixed three-parent integration fixture."""
import argparse
import json
import os
from pathlib import Path

from dependency_smoke import cases, check, header
from worker import sample_job, verify


def checked(job):
    receipt = verify(job)
    if receipt["outcome"] != "accepted":
        raise RuntimeError("Fixed graph fixture failed: " + receipt.get("reason", "unknown"))
    return {**{key: job[key] for key in ("claims", "proof", "challenge", "proofHash", "challengeHash")},
            "receipt": receipt}


def generate():
    case, job, expected, expected_paths = next(c for c in cases() if c[0] == "three-independent-and-unused")
    parents = sorted(job["dependencies"]["modules"], key=lambda module: module["claims"])
    nodes = []
    for parent in parents:
        original = sample_job(parent["challenge"], parent["source"], parent["claims"])
        nodes.append(checked(original))
        print("Parent accepted " + parent["claims"][0], flush=True)
    child = checked(job)
    check(case, job, child["receipt"], expected, expected_paths)
    prefix = header(parents)
    assert child["proof"].startswith(prefix) and child["challenge"].startswith(prefix)
    child["fragment"] = child["proof"][len(prefix):]
    child["challengeFragment"] = child["challenge"][len(prefix):]
    return {"version": 1, "parents": nodes, "child": child, "roots": sorted(p["sha256"] for p in parents)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="new JSON file for the fixed graph and Linux receipts")
    args = parser.parse_args()
    os.umask(0o077)
    data = generate()
    with args.output.open("x", encoding="utf-8") as out:
        json.dump(data, out, ensure_ascii=False, indent=2)
        out.write("\n")
    print("Child and dependency paths accepted", flush=True)
