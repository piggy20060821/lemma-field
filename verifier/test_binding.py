"""Exercise kernel identity with three fixed mathematical fixtures, without network or input files."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
COMMIT = "eb6cafb7290e8bd5f2937522d8d804f58f02bafc"
PARENT = "Binding.parent"
CHILD = "Binding.child"


def tool(name):
    prefix = os.environ.get("LEMMAFIELD_LEAN")
    if prefix:
        return str(Path(prefix) / "bin" / name)
    available = shutil.which(name)
    if available:
        return available
    return str(Path("/opt/lemmafield/lean-4.35.0/bin") / name)


class KernelBinding(unittest.TestCase):
    def test_matches_kind_and_entire_parent_body(self):
        with tempfile.TemporaryDirectory(prefix="lf-binding-") as raw:
            root = Path(raw)
            version = subprocess.check_output([tool("lean"), "--version"], cwd=root, text=True)
            self.assertIn(COMMIT, version)
            ownerfile = root / "owners.json"
            ownerfile.write_text(json.dumps([{"module": "0" * 64, "declaration": PARENT}]))
            exports = {}
            for label, declaration in [
                ("reference", "theorem Binding.parent : True := True.intro"),
                ("otherProof", "theorem Binding.parent : True := id True.intro"),
                ("onlyAxiom", "axiom Binding.parent : True"),
            ]:
                project = root / label
                project.mkdir()
                (project / "Fixture.lean").write_text(
                    declaration + "\ntheorem Binding.child : True := Binding.parent\n")
                subprocess.run([tool("lean"), "-o", "Fixture.olean", "Fixture.lean"], cwd=project,
                               stdout=subprocess.DEVNULL, check=True)
                export = root / (label + ".ndjson")
                with export.open("wb") as out:
                    lean_sysroot = Path(subprocess.check_output([tool("lean"), "--print-prefix"],
                                         cwd=project, text=True).strip())
                    exporter = str(lean_sysroot / "bin" / "leanexport")
                    env = {"PATH": str(lean_sysroot / "bin") + os.pathsep + os.defpath,
                           "LEAN_PATH": str(project)}
                    subprocess.run([exporter, "Fixture", "--", CHILD, PARENT], cwd=project, env=env,
                                   stdout=out, check=True)
                exports[label] = export
            for label, expected in [("reference", True), ("otherProof", False), ("onlyAxiom", False)]:
                probe = subprocess.run([tool("lean"), "--run", str(HERE / "DependencyAudit.lean"),
                                        str(exports[label]), str(exports["reference"]), str(ownerfile), CHILD],
                                       cwd=root, capture_output=True)
                self.assertEqual(probe.returncode == 0, expected, label)
                if expected:
                    self.assertEqual(json.loads(probe.stdout)[CHILD][0]["path"], [CHILD, PARENT])


if __name__ == "__main__":
    unittest.main()
