"""Self-test for rule-audit.py: glob semantics (per Claude Code docs) and the --check gate."""
import importlib.util, os, subprocess, sys, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "rule-audit.py")
spec = importlib.util.spec_from_file_location("ra", SCRIPT)
ra = importlib.util.module_from_spec(spec); spec.loader.exec_module(ra)


class Globs(unittest.TestCase):
    def test_docs_table(self):
        m = lambda g, f: bool(ra.glob_re(g).match(f))
        self.assertTrue(m("**/*.ts", "a/b/c.ts"))
        self.assertTrue(m("*.md", "docs/x/y.md"))      # no slash: anywhere
        self.assertTrue(m("/*.md", "README.md"))        # leading slash: base dir only
        self.assertFalse(m("/*.md", "docs/README.md"))
        self.assertTrue(m("src/**/*", "src/a/b.c"))
        self.assertTrue(m("src/components/*.tsx", "src/components/A.tsx"))
        self.assertFalse(m("src/components/*.tsx", "src/components/x/A.tsx"))


def sh(cwd, *a): subprocess.run(a, cwd=cwd, check=True, capture_output=True)


class Gate(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        os.makedirs(f"{self.d}/.claude/rules"); os.makedirs(f"{self.d}/scripts/context"); os.makedirs(f"{self.d}/src")
        open(f"{self.d}/src/a.ts", "w").write("x")
        open(f"{self.d}/scripts/context/rule-globals.txt", "w").write("g.md\n")
        open(f"{self.d}/.claude/rules/g.md", "w").write("# Scope: global\nshort\n")
        open(f"{self.d}/.claude/rules/ok.md", "w").write('---\npaths:\n  - "src/**"\n---\nshort\n')
        for c in (["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base"], ["checkout", "-qb", "pr"]):
            sh(self.d, "git", *c)

    def run_check(self):
        r = subprocess.run([sys.executable, SCRIPT, "--check", "--base", "main"], cwd=self.d, capture_output=True, text=True)
        return r.returncode, r.stdout

    def commit(self):
        sh(self.d, "git", "add", "-A"); sh(self.d, "git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "pr")

    def test_clean(self):
        self.assertEqual(self.run_check()[0], 0)

    def test_new_rule_without_paths_fails(self):
        open(f"{self.d}/.claude/rules/bad.md", "w").write("# Scope: web\nbody\n"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("bad.md", out)

    def test_dead_glob_and_oversize_fail_only_when_changed(self):
        open(f"{self.d}/.claude/rules/dead.md", "w").write('---\npaths:\n  - "nope/**"\n---\n' + "x" * 5000); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1)
        self.assertIn("matches no tracked file", out); self.assertIn("over its limit", out)

    def test_baseline_allows_legacy_size_but_not_growth(self):
        open(f"{self.d}/.claude/rules/big.md", "w").write('---\npaths:\n  - "src/**"\n---\n' + "x" * 5000)
        open(f"{self.d}/scripts/context/rule-size-baseline.json", "w").write('{"big.md": 5100}')
        sh(self.d, "git", "add", "-A"); sh(self.d, "git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "b")
        sh(self.d, "git", "branch", "-f", "main"); 
        open(f"{self.d}/.claude/rules/big.md", "a").write("y" * 50); self.commit(); self.assertEqual(self.run_check()[0], 0)
        open(f"{self.d}/.claude/rules/big.md", "a").write("y" * 500); self.commit(); self.assertEqual(self.run_check()[0], 1)


if __name__ == "__main__":
    unittest.main()
