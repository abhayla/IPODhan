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

    def test_braces_brackets_comma_string(self):
        m = lambda g, f: ra.matcher(g)(f)
        self.assertTrue(m("**/{*.test.ts,*.spec.ts}", "a/b.spec.ts"))
        self.assertTrue(m("src/[ab].ts", "src/a.ts")); self.assertFalse(m("src/[ab].ts", "src/c.ts"))
        self.assertEqual(ra.parse_rule("---\npaths: src/**, lib/**\n---\n"), ("ok", ["src/**", "lib/**"]))
        self.assertEqual(ra.parse_rule("---\npaths: **/{a,b}.ts, x/**\n---\n"), ("ok", ["**/{a,b}.ts", "x/**"]))
        self.assertEqual(ra.parse_rule("---\npaths:\n---\nx")[0], "empty-paths")
        self.assertEqual(ra.parse_rule("---\nbroken: [\n")[0], "no-frontmatter")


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

    def write(self, path, text):
        os.makedirs(os.path.dirname(f"{self.d}/{path}"), exist_ok=True); open(f"{self.d}/{path}", "w").write(text)

    def test_subfolder_and_nested_rules_are_audited(self):
        self.write(".claude/rules/sub/hidden.md", "no frontmatter\n")
        self.write("web/.claude/rules/n.md", "---\npaths:\n  - \"app/**\"\n---\nx")
        self.commit(); code, out = self.run_check()
        self.assertEqual(code, 1); self.assertIn("sub/hidden.md", out); self.assertIn("web/.claude/rules/n.md", out)

    def test_dead_glob_on_unchanged_rule_after_code_moves(self):
        os.remove(f"{self.d}/src/a.ts"); self.write("lib/a.ts", "x"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("ok.md", out)

    def test_pr_cannot_raise_its_own_allowlist_or_baseline(self):
        self.write("scripts/context/rule-globals.txt", "g.md\nok.md\n"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("gate files changed", out)
        r = subprocess.run([sys.executable, SCRIPT, "--check", "--base", "main", "--allow-gate-change", "approved"], cwd=self.d, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout)

    def test_global_cap(self):
        self.write(".claude/rules/g.md", "# Scope: global\n" + "x" * 5000); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("global rule is", out)

    def test_claude_md_and_skill_limits(self):
        self.write("CLAUDE.md", "x\n" * 250); self.write(".claude/skills/k/SKILL.md", "---\nname: k\ndescription: " + "d" * 2000 + "\n---\n")
        self.commit(); code, out = self.run_check()
        self.assertEqual(code, 1); self.assertIn("CLAUDE.md: 250 lines", out); self.assertIn("description is", out)

    def test_review_findings(self):
        self.assertEqual(ra.parse_rule('---\npaths:\n- "src/**"\n---\n'), ("ok", ["src/**"]))
        self.assertEqual(ra.parse_rule("---\npaths:\n\t- x/**\n---\n")[0], "no-frontmatter")
        self.write("CLAUDE.md", "@big.md\n"); self.write("big.md", "x\n" * 250)
        self.write(".claude/skills/h/SKILL.md", "---\nname: h\ndisable-model-invocation: true\ndescription: " + "d" * 2000 + "\n---\n")
        for i in range(6): self.write(f".claude/skills/s{i}/SKILL.md", f"---\nname: s{i}\ndescription: " + "d" * 1500 + "\n---\n")
        self.commit(); sh(self.d, "git", "branch", "-f", "main"); self.write("src/b.ts", "y"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 0, out)
        self.write(".claude/skills/n/SKILL.md", "---\nname: n\ndescription: new skill\n---\n"); self.commit()
        self.assertEqual(self.run_check()[0], 1)
        r = subprocess.run([sys.executable, SCRIPT, "--check", "--base", "main"], cwd=self.d, capture_output=True, text=True, env=dict(os.environ, LEAN_GATE_CHANGE="ok"))
        self.assertEqual(r.returncode, 0, r.stdout)

    def test_unknown_base_prints_reason(self):
        r = subprocess.run([sys.executable, SCRIPT, "--check", "--base", "nope"], cwd=self.d, capture_output=True, text=True)
        self.assertEqual(r.returncode, 1); self.assertIn("not found", r.stdout)

    def test_noloss_exit_code(self):
        nl = os.path.join(HERE, "noloss-check.py")
        self.write(".claude/rules/ok.md", "---\npaths:\n  - \"src/**\"\n---\nother\n"); self.commit()
        r = subprocess.run([sys.executable, nl, "main", "HEAD"], cwd=self.d, capture_output=True, text=True)
        self.assertEqual(r.returncode, 1); self.assertIn("short", r.stdout)
        r = subprocess.run([sys.executable, nl, "main", "HEAD", "--allow-missing", "1"], cwd=self.d, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0)


if __name__ == "__main__":
    unittest.main()
