"""Fixed authored fixtures for the production, isolated multi-parent verification path."""
import hashlib


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def header(parents):
    return "".join("import FieldDeps.D" + key + "\n" for key in sorted(m["sha256"] for m in parents))


def module(declarations, imports=()):
    prefix = header(imports)
    proof = prefix + "".join(sig + " := " + body + "\n" for _, sig, body in declarations)
    spec = prefix + "".join(sig + " := by sorry\n" for _, sig, _ in declarations)
    return {"sha256": digest(proof), "source": proof, "challengeSha256": digest(spec),
            "challenge": spec, "claims": [name for name, _, _ in declarations]}


def fixture(roots, modules, claims):
    prefix = header(roots)
    proof = prefix + "".join(sig + " := " + body + "\n" for _, sig, body in claims)
    spec = prefix + "".join(sig + " := by sorry\n" for _, sig, _ in claims)
    return {"id": "lf-t-0001", "lease": "fixture-only", "claims": [name for name, _, _ in claims],
            "challenge": spec, "proof": proof, "challengeHash": digest(spec), "proofHash": digest(proof),
            "dependencies": {"version": 1, "roots": [m["sha256"] for m in roots], "modules": modules}}


def theorem(name, statement, body):
    return name, "theorem " + name + " " + statement, body


def cases():
    alpha = module([theorem("Dep.alpha", "(x : Nat) : x + 0 = x", "Nat.add_zero x")])
    beta = module([theorem("Dep.beta", "(x : Nat) : 0 + x = x", "Nat.zero_add x")])
    gamma = module([theorem("Dep.gamma", "(x : Nat) : x * 1 = x", "Nat.mul_one x")])
    single = fixture([alpha], [alpha], [
        theorem("Child.single", "(x : Nat) : x + 0 = x", "Dep.alpha x")])
    yield "single", single, "accepted", {"Child.single": {"Dep.alpha": ["Child.single", "Dep.alpha"]}}

    triple = fixture([alpha, beta, gamma], [gamma, alpha, beta], [
        theorem("Child.three", "(x : Nat) : x + 0 = x ∧ 0 + x = x ∧ x * 1 = x",
                "⟨Dep.alpha x, Dep.beta x, Dep.gamma x⟩"),
        theorem("Child.unused", "(x : Nat) : x = x", "rfl")])
    yield "three-independent-and-unused", triple, "accepted", {
        "Child.three": {name: ["Child.three", name] for name in ["Dep.alpha", "Dep.beta", "Dep.gamma"]},
        "Child.unused": {}}

    base = module([theorem("Dep.base", "(x : Nat) : x = x", "rfl")])
    left = module([theorem("Dep.left", "(x : Nat) : x = x", "Dep.base x")], [base])
    right = module([theorem("Dep.right", "(x : Nat) : x = x", "Dep.base x")], [base])
    diamond = fixture([left, right], [right, base, left], [
        theorem("Child.diamond", "(x : Nat) : x = x ∧ x = x", "⟨Dep.left x, Dep.right x⟩")])
    yield "diamond", diamond, "accepted", {"Child.diamond": {
        "Dep.left": ["Child.diamond", "Dep.left"], "Dep.right": ["Child.diamond", "Dep.right"],
        "Dep.base": ["Child.diamond", "Dep.left", "Dep.base"]}}

    first = module([theorem("Dep.first", ": True", "True.intro"),
                    theorem("Dep.conflict", ": True", "True.intro")])
    second = module([theorem("Dep.second", ": True", "True.intro"),
                     theorem("Dep.conflict", ": 2 = 2", "rfl")])
    # They advertise different names. The kernel loader detects the incompatible
    # unadvertised helper that merely comparing advertised names would miss.
    ambiguous = fixture([first, second], [first, second], [theorem("Child.ambiguous", ": True", "True.intro")])
    yield "ambiguous-registered-parent-name", ambiguous, "retry", "dependency_name_conflict"
    first["claims"], second["claims"] = ["Dep.first"], ["Dep.second"]
    conflict = fixture([first, second], [first, second], [theorem("Child.conflict", ": True", "True.intro")])
    yield "incompatible-parent-names", conflict, "retry", "dependency_challenge_build"

    owner_parent = module([theorem("Dep.original", ": True", "True.intro"),
                           theorem("Dep.other", ": True", "True.intro")])
    false_owner = module([theorem("Dep.realName", ": True", "True.intro")], [owner_parent])
    owner_parent["claims"], false_owner["claims"] = ["Dep.other"], ["Dep.original"]
    ownership = fixture([false_owner], [false_owner, owner_parent],
                        [theorem("Child.owner", ": True", "Dep.original")])
    yield "wrong-parent-owner", ownership, "retry", "dependency_ownership"

    illegal = fixture([alpha], [alpha], [theorem("Child.illegal", "(x : Nat) : x + 0 = x", "Dep.alpha x")])
    illegal["proof"] = header([alpha]) + ("axiom Dep.unapproved : False\n"
        "theorem Child.illegal (x : Nat) : x + 0 = x := False.elim Dep.unapproved\n")
    illegal["proofHash"] = digest(illegal["proof"])
    yield "nonstandard-axiom-in-child", illegal, "rejected", "comparator"

    parent_hole = module([theorem("Dep.bad", ": False", "Dep.unapproved")])
    parent_hole["source"] = "axiom Dep.unapproved : False\n" + parent_hole["source"]
    parent_hole["sha256"] = digest(parent_hole["source"])
    untrusted = fixture([parent_hole], [parent_hole], [theorem("Child.badParent", ": False", "Dep.bad")])
    yield "nonstandard-axiom-in-parent", untrusted, "retry", "dependency_comparator"


def check(case, job, result, expected, details):
    from dependencies import manifest_hash
    if result["outcome"] != expected:
        raise AssertionError(f"{case}: expected {expected}, observed {result}")
    if expected != "accepted":
        if result.get("reason") != details:
            raise AssertionError(f"{case}: unexpected diagnostic {result.get('reason')}")
        return
    audit = result.get("dependencyAudit", {})
    modules = {n: m["sha256"] for m in job["dependencies"]["modules"] for n in m["claims"]}
    if (audit.get("method") != "lean-export-parent-closure-v1" or audit.get("version") != 1
            or audit.get("manifestSha256") != manifest_hash(job["dependencies"])
            or set(audit.get("targets", {})) != set(job["claims"])):
        raise AssertionError(f"{case}: incomplete or unbound audit")
    for child, need in details.items():
        rows = audit["targets"][child]
        expected_rows = sorted((modules[n], n, path) for n, path in need.items())
        if [(row["module"], row["declaration"], row["path"]) for row in rows] != expected_rows:
            raise AssertionError(f"{case}: unexpected paths {rows}")
