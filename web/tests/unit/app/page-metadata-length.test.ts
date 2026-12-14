import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Search results cut a title near 60 characters and a description near 160 (A44, A50).
const APP = join(__dirname, "../../../app");
const MAX_TITLE = 60;
const MAX_DESCRIPTION = 160;

function pageFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return pageFiles(full);
    return name === "page.tsx" || name === "layout.tsx" ? [full] : [];
  });
}

function text(literal: string): string {
  return literal
    .replace(/\$\{new Date\(\)\.getFullYear\(\)\}/g, "2026")
    .replace(/^\s*[`'"]|[`'"]\s*$/g, "")
    .replace(/['"`]\s*\+\s*['"`]/g, "");
}

function topLevelMetadata(src: string): string | null {
  const m = src.match(/^export const metadata[^=]*=\s*\{([\s\S]*?)^\};/m);
  return m ? m[1] : null;
}

describe("static page metadata length (A50)", () => {
  const rows: { file: string; title?: string; description?: string }[] = [];
  for (const file of pageFiles(APP)) {
    const body = topLevelMetadata(readFileSync(file, "utf8"));
    if (!body) continue;
    const t = body.match(/^  title:\s*((?:`[^`]*`|'[^']*'|"[^"]*"))/m);
    const d = body.match(
      /^  description:\s*((?:`[^`]*`|'[^']*'|"[^"]*")(?:\s*\+\s*(?:'[^']*'|"[^"]*"))*)/m,
    );
    rows.push({
      file: file.slice(APP.length),
      title: t ? text(t[1]) : undefined,
      description: d ? text(d[1]) : undefined,
    });
  }

  it("finds pages to check", () => {
    expect(rows.filter((r) => r.title).length).toBeGreaterThan(10);
  });

  it("keeps every static title within 60 characters", () => {
    const long = rows.filter((r) => r.title && r.title.length > MAX_TITLE);
    expect(long.map((r) => `${r.file} (${r.title!.length})`)).toEqual([]);
  });

  it("keeps every static description within 160 characters", () => {
    const long = rows.filter((r) => r.description && r.description.length > MAX_DESCRIPTION);
    expect(long.map((r) => `${r.file} (${r.description!.length})`)).toEqual([]);
  });
});
