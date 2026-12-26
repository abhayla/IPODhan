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
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("allowlist entries added", out)
        r = subprocess.run([sys.executable, SCRIPT, "--check", "--base", "main", "--allow-gate-change", "approved by the owner"], cwd=self.d, capture_output=True, text=True)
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
        self.assertEqual(self.run_check()[0], 0)  # a small new skill fits the per-PR allowance
        self.write(".claude/skills/big/SKILL.md", "---\nname: big\ndescription: " + "d" * 1400 + "\n---\n"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("skills-total", out)
        r = self.run_with("allowlist legacy reason given")  # an untyped/other-kind override does not cover skills
        self.assertEqual(r.returncode, 1)
        r = self.run_with("skills-total new reference skill for the split")
        self.assertEqual(r.returncode, 0, r.stdout); self.assertIn("NOTE  override[skills-total] (new reference skill for the split) let through", r.stdout)

    def run_with(self, change):
        return subprocess.run([sys.executable, SCRIPT, "--check", "--base", "main"] + self.extra, cwd=self.d, capture_output=True, text=True, env=dict(os.environ, LEAN_GATE_CHANGE=change))

    extra = []

    def test_skill_rename_and_base_tree_total(self):
        for i in range(6): self.write(f".claude/skills/s{i}/SKILL.md", f"---\nname: s{i}\ndescription: " + "d" * 1500 + "\n---\n")
        self.commit(); sh(self.d, "git", "branch", "-f", "main")
        sh(self.d, "git", "mv", ".claude/skills/s0", ".claude/skills/renamed"); self.commit()
        self.assertEqual(self.run_check()[0], 0)
        sh(self.d, "git", "rm", "-rq", ".claude/skills/s1"); self.commit()
        self.assertEqual(self.run_check()[0], 0)

    def test_overrides_are_per_kind(self):
        self.write("scripts/context/rule-globals.txt", "g.md\nok.md\n"); self.write("scripts/context/rule-size-baseline.json", '{"x.md": 9000}'); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("Lean-gate change: allowlist", out); self.assertIn("Lean-gate change: baseline", out)
        r = self.run_with("allowlist ok.md is a digest")
        self.assertEqual(r.returncode, 1); self.assertIn("baseline", r.stdout); self.assertIn("let through: allowlist entries added", r.stdout)
        r = self.run_with("allowlist ok.md is a digest\nbaseline legacy x.md entry")
        self.assertEqual(r.returncode, 0, r.stdout)

    def test_symlinked_rule_resolved(self):
        self.write("docs/shared.md", "---\npaths:\n  - \"src/**\"\n---\n" + "x" * 5000)
        os.symlink("../../docs/shared.md", f"{self.d}/.claude/rules/link.md"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("link.md: 5", out)
        os.remove(f"{self.d}/.claude/rules/link.md"); os.symlink("/etc/hostname", f"{self.d}/.claude/rules/out.md"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("link leaves the repo", out)

    def test_rename_does_not_open_allowance(self):
        for i in range(6): self.write(f".claude/skills/p{i}/SKILL.md", f"---\nname: p{i}\ndescription: " + "d" * 1500 + "\n---\n")
        self.write(".claude/skills/a/SKILL.md", "---\nname: a\ndescription: " + "d" * 1000 + "\n---\n"); self.write(".claude/skills/b/SKILL.md", "---\nname: b\ndescription: " + "d" * 500 + "\n---\n")
        self.commit(); sh(self.d, "git", "branch", "-f", "main")
        sh(self.d, "git", "mv", ".claude/skills/a", ".claude/skills/a2"); self.write(".claude/skills/b/SKILL.md", "---\nname: b\ndescription: " + "d" * 1500 + "\n---\n"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("skills-total", out)

    def test_import_change_marks_rule_changed(self):
        self.write("docs/imp.md", "y" * 100); self.write(".claude/rules/imp.md", "---\npaths:\n  - \"src/**\"\n---\nSee @../../docs/imp.md\n")
        self.commit(); sh(self.d, "git", "branch", "-f", "main"); self.write("docs/imp.md", "y" * 6000); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("imp.md", out)

    def test_dir_symlink_and_cycle(self):
        self.write("docs/rs/big.md", "---\npaths:\n  - \"src/**\"\n---\n" + "x" * 5000)
        os.symlink("../../docs/rs", f"{self.d}/.claude/rules/sub"); os.symlink("..", f"{self.d}/docs/rs/loop"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("sub/big.md", out)

    def test_listing_text_counts_when_to_use_and_missing_description(self):
        for i in range(6): self.write(f".claude/skills/p{i}/SKILL.md", f"---\nname: p{i}\ndescription: " + "d" * 1500 + "\n---\n")
        self.commit(); sh(self.d, "git", "branch", "-f", "main")
        for i in range(3): self.write(f".claude/skills/w{i}/SKILL.md", f"---\nname: w{i}\ndescription: short\nwhen_to_use: " + "u" * 1000 + "\n---\n")
        self.commit(); code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("skills-total", out)
        self.assertGreater(len(ra.desc_of("---\nname: x\n---\nFirst body line here\n")), 5)

    def test_invalid_yaml_rule_counts_as_global_and_skill_fails(self):
        self.write(".claude/rules/y.md", "---\ndescription: Release: gate\npaths:\n  - \"src/**\"\n---\nx")
        self.write(".claude/skills/q/SKILL.md", "---\nname: q\ndescription: Use when: things\n---\n"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("y.md", out); self.assertIn("q/SKILL.md: invalid YAML", out)
        self.assertIsNotNone(ra.yaml_problem('paths: "src/**')); self.assertIsNone(ra.yaml_problem('description: "a: b"\npaths: [".x", "y"]'))

    def test_extensionless_import_and_byte_cap(self):
        self.write("docs/README", "y" * 12000); self.write("CLAUDE.md", "See @docs/README\n" + ("z" * 1000 + "\n") * 20)
        self.commit(); code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("CLAUDE.md", out); self.assertIn("B with imports", out)
        self.write("AGENTS.md", ("w" * 3000 + "\n") * 100); self.commit(); self.assertIn("AGENTS.md", self.run_check()[1])

    def test_removed_rule_must_keep_its_text(self):
        self.write(".claude/rules/old.md", "---\npaths:\n  - \"src/**\"\n---\n" + "".join(f"line number {i} of the rule\n" for i in range(10)))
        self.commit(); sh(self.d, "git", "branch", "-f", "main")
        sh(self.d, "git", "rm", "-q", ".claude/rules/old.md"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("rule-removal", out)
        self.write("docs/archive/old.md", "".join(f"line number {i} of the rule\n" for i in range(10))); self.commit(); self.assertEqual(self.run_check()[0], 0)

    def test_review_round3(self):
        ok = ['paths: [\n  "src/**",\n  "lib/**"\n]', 'description: "a b" # note', 'description: "multi\n  line"', "x: &anchor 1"]
        for fm in ok: self.assertIsNone(ra.yaml_problem(fm), fm)
        self.assertIsNotNone(ra.yaml_problem('description: "foo\npaths:\n  - "src/**"')); self.assertIsNone(ra.yaml_problem("d: 'it''s fine'"))
        self.assertIsNotNone(ra.yaml_problem('d: "open')); self.assertIsNotNone(ra.yaml_problem("d: [a"))
        self.write("docs/big.md", "y" * 5000); self.write("CLAUDE.md", "@docs/big.md\n" + ("z" * 1000 + "\n") * 21)
        self.commit(); sh(self.d, "git", "branch", "-f", "main"); self.write("src/b.ts", "y"); self.commit()
        self.assertEqual(self.run_check()[0], 0)  # over the cap with imports at base, unchanged: not a new failure
        self.write(".claude/rules/old.md", "---\npaths:\n  - \"src/**\"\n---\n# Title\n" + "".join(f"- MUST do thing {i}\n" for i in range(8)))
        self.commit(); sh(self.d, "git", "branch", "-f", "main"); sh(self.d, "git", "rm", "-q", ".claude/rules/old.md"); self.write("docs/t.md", "# Title\n"); self.commit()
        self.assertIn("rule-removal", self.run_check()[1])

    def test_commands_ratchet_staged_and_empty_tree_base(self):
        for i in range(6): self.write(f".claude/commands/c{i}.md", f"---\ndescription: " + "d" * 1500 + "\n---\nbody\n")
        self.commit(); sh(self.d, "git", "branch", "-f", "main"); self.write(".claude/commands/new.md", "---\ndescription: " + "d" * 1500 + "\n---\n"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("commands-total", out)
        sh(self.d, "git", "reset", "-q", "--hard", "main")
        self.write(".claude/rules/staged.md", "---\npaths:\n  - \"src/**\"\n---\n" + "x" * 5000); sh(self.d, "git", "add", "-A")  # staged, not committed
        r = subprocess.run([sys.executable, SCRIPT, "--check", "--base", "main"], cwd=self.d, capture_output=True, text=True); self.assertEqual(r.returncode, 1); self.assertIn("staged.md", r.stdout)
        r = subprocess.run([sys.executable, SCRIPT, "--check", "--base", "4b825dc642cb6eb9a060e54bf8d69288fbee4904"], cwd=self.d, capture_output=True, text=True); self.assertIn("staged.md", r.stdout)

    def test_override_needs_a_reason(self):
        self.write("scripts/context/rule-globals.txt", "g.md\nok.md\n"); self.commit()
        r = self.run_with("allowlist because"); self.assertEqual(r.returncode, 1); self.assertIn("at least 3 words", r.stdout)

    def test_symlink_target_change_counts_as_changed_rule(self):
        self.write("docs/shared.md", "---\npaths:\n  - \"src/**\"\n---\nsmall"); os.symlink("../../docs/shared.md", f"{self.d}/.claude/rules/link.md")
        self.commit(); sh(self.d, "git", "branch", "-f", "main")
        self.write("docs/shared.md", "---\npaths:\n  - \"src/**\"\n---\n" + "x" * 5000); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("over its limit", out)

    def test_inline_import_counts_toward_rule_size_and_claude_lines(self):
        self.write("docs/big.md", "y" * 5000)
        self.write(".claude/rules/imp.md", "---\npaths:\n  - \"src/**\"\n---\nSee @../../docs/big.md for more and `@nothing.md` too\n```\n@ignored.md\n```\n")
        self.commit(); code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("imp.md", out); self.assertIn("with imports", out)
        self.assertEqual(ra.find_imports("a@b.com and @src/x.ts, `@y.md`\n```\n@z.md\n```\n @~/home.md @w/v.md"), ["src/x.ts", "w/v.md"])

    def test_agents_ratchet(self):
        for i in range(3): self.write(f".claude/agents/a{i}.md", f"---\nname: a{i}\ndescription: " + "d" * 1400 + "\n---\nbody\n")
        self.commit(); sh(self.d, "git", "branch", "-f", "main"); self.write(".claude/agents/new.md", "---\nname: new\ndescription: " + "d" * 1500 + "\n---\n"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("agents-total", out)
        self.assertEqual(self.run_with("agents-total reviewer split approved").returncode, 0)

    def test_hook_output_cap(self):
        self.write(".claude/settings.json", '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"python3 -c \\"print(\'x\'*6000)\\""}]}]}}')
        self.commit(); self.extra = ["--run-hooks"]
        try:
            code, out = self.run_check_extra(); self.assertEqual(code, 1); self.assertIn("hooks-total", out)
            self.assertEqual(self.run_with("hooks-total approved by the owner").returncode, 0)
        finally: self.extra = []

    def run_check_extra(self):
        r = subprocess.run([sys.executable, SCRIPT, "--check", "--base", "main"] + self.extra, cwd=self.d, capture_output=True, text=True)
        return r.returncode, r.stdout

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

    def test_noloss_default_covers_nested_rules(self):
        nl = os.path.join(HERE, "noloss-check.py")
        self.write("web/.claude/rules/n.md", "---\npaths:\n  - \"app/**\"\n---\nkeepme\n"); self.write("web/AGENTS.md", "agentline\n"); self.commit(); sh(self.d, "git", "branch", "-f", "main")
        self.write("web/.claude/rules/n.md", "---\npaths:\n  - \"app/**\"\n---\nchanged\n"); self.write("web/AGENTS.md", "other\n"); self.commit()
        r = subprocess.run([sys.executable, nl, "main", "HEAD"], cwd=self.d, capture_output=True, text=True)
        self.assertEqual(r.returncode, 1); self.assertIn("keepme", r.stdout); self.assertIn("agentline", r.stdout)

    def test_retired_name_cannot_come_back_or_be_dropped(self):
        self.write("scripts/context/retired-context.txt", "skills/vue-dev/\nagents/old-agent.md\n"); self.commit(); sh(self.d, "git", "branch", "-f", "main")
        self.write("docs/archived-skills/vue-dev/SKILL.md", "---\nname: vue-dev\ndescription: d\n---\n"); self.commit()
        self.assertEqual(self.run_check()[0], 0)
        self.write("web/.claude/skills/vue-dev/SKILL.md", "---\nname: vue-dev\ndescription: d\n---\n"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("skills/vue-dev/ is retired", out)
        os.remove(f"{self.d}/web/.claude/skills/vue-dev/SKILL.md"); self.write("scripts/context/retired-context.txt", "agents/old-agent.md\n"); self.commit()
        code, out = self.run_check(); self.assertEqual(code, 1); self.assertIn("Lean-gate change: retired", out)
        self.assertEqual(self.run_with("retired vue is now used").returncode, 0)


if __name__ == "__main__":
    unittest.main()
