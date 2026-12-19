---
paths:
  - "web/app/**/*.tsx"
  - "web/components/**/*.tsx"
  - "web/**/*.css"
  - "web/tests/e2e/**"
description: Every UI change must work on a phone first; proven in Playwright at 360x800 plus desktop.
---

# Mobile-first UI

Owner rule (Abhay, 2026-12-12): most IPODhan readers open the site on a phone, so every change to
this project must be mobile friendly. Goals served: reliability, SEO (mobile-first indexing) and
demat-affiliate conversion.

## The bar (a UI change is not done until all hold at 360x800)

1. **No horizontal page scroll.** `document.documentElement.scrollWidth <= window.innerWidth`.
2. **Tap targets at least 44x44 CSS px** for every link, button, tab, input and toggle, including
   the demat/affiliate call to action.
3. **Readable text.** Body text at least 16px; nothing below 12px; no text clipped or overlapping.
4. **Tables fit or scroll inside their own box.** A wide table sits in a container with
   `overflow-x: auto` (page itself never scrolls sideways), or reflows to cards.
5. **No hover-only behaviour.** Anything shown on hover must also work by tap.
6. **Layout is written mobile-first**: base styles are the phone layout; Tailwind `sm:`/`md:`/`lg:`
   add the larger layouts. Do not write desktop styles and patch the phone afterwards.

## Proof required in the PR

- Playwright run at **phone 360x800, tablet 768 and desktop 1280x800** for every page or component touched, with ONE
  screenshot per viewport per changed page (three per page; no full-page duplicates). A PR that changes no page takes none.
- The run asserts rule 1 and rule 2 (a script, not an eyeball check). Example:
  ```ts
  test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  ```
- A PR that touches UI and has no 360x800 evidence is not ready for review. A change that has no
  visible UI effect says so in the PR body ("no UI change") instead.

## Notes

- `web/playwright.config.ts` already has `mobile-chrome` (Pixel 5, 393x851) and `mobile-safari`
  (iPhone 12). Those are not the 360x800 bar: a 360 wide phone is narrower than both. Set the
  viewport explicitly.
- Applies to admin screens too where an admin may plausibly use a phone; reader-facing pages are
  always in scope.
- Sibling rules: `react-nextjs.md` (component structure), `design-principles.md`.

## CRITICAL RULES

- MUST make every UI change work at 360x800, 768 and desktop.
- MUST prove it in Playwright with one screenshot per viewport per changed page in the PR; MUST NOT claim mobile support from code reading.
- MUST NOT ship a page that scrolls horizontally, or tap targets under 44px.
