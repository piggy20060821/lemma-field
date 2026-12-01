"""Content-addressed, paired Lean source trees supplied by the registry."""
import hashlib
import json
import re

SHA = re.compile(r"[0-9a-f]{64}")
NAME = re.compile(r"[A-Za-z_][A-Za-z_0-9']*(?:\.[A-Za-z_][A-Za-z_0-9']*)*")
IMPORT = re.compile(r"import FieldDeps\.D([0-9a-f]{64})")
MAX_MODULES = 32
MAX_CLAIMS = 256
MAX_BYTES = 2 * 1024 * 1024


class AmbiguousOwner(ValueError):
    """Two frozen records both advertise the same declaration name."""


def canonical_hash(value):
    data = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(data).hexdigest()


def manifest_hash(bundle):
    modules = sorted([m["sha256"], m["challengeSha256"], sorted(m["claims"])] for m in bundle["modules"])
    return canonical_hash([1, sorted(bundle["roots"]), modules])


def imports(source):
    # The registry injects this prefix in *both* frozen source artifacts.
    # The actual imported environment and owners are checked again by Lean.
    found = []
    for line in source.splitlines():
        entry = IMPORT.fullmatch(line)
        if entry is None:
            break
        found.append(entry[1])
    return found


def check_bundle(bundle, challenge, proof, targets):
    if bundle is None:
        return None
    if (not isinstance(bundle, dict) or type(bundle.get("version")) is not int or bundle["version"] != 1
            or not isinstance(bundle.get("roots"), list) or not isinstance(bundle.get("modules"), list)
            or len(bundle["roots"]) > 8 or len(bundle["modules"]) > MAX_MODULES):
        raise ValueError("Invalid dependency manifest or module budget")
    roots = bundle["roots"]
    if (any(not isinstance(h, str) or not SHA.fullmatch(h) for h in roots)
            or len(set(roots)) != len(roots)):
        raise ValueError("Invalid or duplicate dependency root")
    if not roots and not bundle["modules"]:
        return None
    if (sorted(imports(challenge)) != sorted(roots) or sorted(imports(proof)) != sorted(roots)):
        raise ValueError("Frozen root imports disagree with the dependency manifest")
    parents = {}
    owners = set(targets)
    claim_count = 0
    byte_count = 0
    for m in bundle["modules"]:
        if not isinstance(m, dict):
            raise ValueError("Invalid dependency module")
        for key, hash_key in (("source", "sha256"), ("challenge", "challengeSha256")):
            raw = m.get(key)
            digest = m.get(hash_key)
            if not isinstance(raw, str) or not isinstance(digest, str) or not SHA.fullmatch(digest):
                raise ValueError("Invalid dependency artifact")
            data = raw.encode("utf-8")
            byte_count += len(data)
            if not 0 < len(data) <= 360000 or byte_count > MAX_BYTES:
                raise ValueError("Dependency source budget exceeded")
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError("Dependency artifact digest mismatch")
        module_id = m["sha256"]
        claims = m.get("claims")
        if (module_id in parents or not isinstance(claims, list) or not 1 <= len(claims) <= MAX_CLAIMS
                or any(not isinstance(n, str) or len(n) > 255 or not NAME.fullmatch(n) for n in claims)
                or len(set(claims)) != len(claims)):
            raise ValueError("Invalid, duplicate dependency module or claim")
        if not owners.isdisjoint(claims):
            raise AmbiguousOwner("Ambiguous declaration ownership across pinned modules or child")
        owners.update(claims)
        claim_count += len(claims)
        if claim_count > MAX_CLAIMS:
            raise ValueError("Dependency claim budget exceeded")
        project_imports = imports(m["source"])
        if (sorted(project_imports) != sorted(imports(m["challenge"]))
                or len(set(project_imports)) != len(project_imports)):
            raise ValueError("Dependency module imports differ between reviewed and proof sources")
        parents[module_id] = project_imports
    visited = set()
    active = set()

    def visit(module_id):
        if module_id in visited:
            return
        if module_id not in parents or module_id in active:
            raise ValueError("Dependency module tree contains an unresolved import or cycle")
        active.add(module_id)
        for ancestor in parents[module_id]:
            visit(ancestor)
        active.remove(module_id)
        visited.add(module_id)

    for root in roots:
        visit(root)
    if len(visited) != len(parents):
        raise ValueError("Dependency manifest contains unreachable modules")
    return {"version": 1, "roots": sorted(roots), "modules": [
        {k: m[k] for k in ("sha256", "source", "challengeSha256", "challenge", "claims")}
        for m in sorted(bundle["modules"], key=lambda row: row["sha256"])]}
