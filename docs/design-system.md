# IPODhan design system

One home for the look of every page, existing and new. Approved from the IPO page mockup (Abhay, 20 Dec 2026).
Written so it can move to a global CLAUDE.md for other sites: nothing here is IPO-specific except the example.

## Where things live
| What | File |
|---|---|
| Colours, palette, radius, surfaces | `web/app/globals.css` (`@theme`, `:root`) |
| Fonts (IBM Plex Sans text and headings, IBM Plex Mono codes) | `web/app/layout.tsx` (next/font/local, files in `web/app/fonts/`), nothing else loads a font; never `next/font/google` |
| Shared blocks `.ds-card`, `.ds-tile`, `.ds-chip`, `.ds-btn`, `.ds-table`, `.ds-pill-nav` | `web/app/globals.css` (`@layer components`) |
| Guard | `scripts/ci/check-design-tokens.mjs`, baseline `design-tokens-baseline.json` |

Tailwind 4 has no `tailwind.config`; the theme is the CSS file above.

## Tokens
- Page `--page` #f2f5f9 (body); cards and surfaces white (`--background`, `--card`).
- Ink `--foreground` #14213d; muted text `--muted-foreground` #5d6b82; lines `--border` #dfe5ee; tile fill `--muted` #f2f5f9.
- Brand `--primary` #1f5fae (soft `--brand-soft` #e6eefa); live/positive `--ok` #0f7b4a on `--ok-soft` #e3f5ec.
- Radius `--radius` 12px: `rounded-lg` cards, `rounded-md` 10px tiles and buttons, `rounded-sm` 8px, chips full.
- Text: body 14px / 1.45, tabular numbers; card title 13px 600 muted; tile label 11px, tile value 20px 700; table head 11px 600, cell 13px.
- Tailwind palette names (`gray-*`, `slate-*`, `blue-*`, `green-50/100/600`) are remapped to the navy and blue family, so `text-gray-500` already follows the look.
- Text contrast is at least 4.5:1 (most readers are on phones): `green-700`, `emerald-600`, `teal-600`, `amber-600`, `yellow-600`, grey text `gray-400` (#656e7e; light on dark admin panels) and red `destructive` text are darkened in `globals.css` from the shades that failed. Guard: `web/tests/unit/app/status-contrast.test.ts`.

## Rules
1. A colour or font is added in `globals.css` / `layout.tsx` only, never as raw hex or `font-family` in a component. Use `text-foreground`, `bg-card`, `text-primary`, `font-mono` and the `.ds-*` blocks.
2. Mobile first: 360 / 768 / 1280, tap targets at least 44px (`.ds-btn` 48px, `.ds-btn-alt` and `.ds-pill-nav a` 44px), no horizontal page scroll.
3. Charts that need literal colours are listed in the baseline and may not grow. Remove an entry when you migrate the file.
4. Mockup review aids (block numbers, "Always shown" pills, stage switchers) are never shipped.

## Size check against the mockup
`web/tests/e2e/ipo-page-mockup-sizes.spec.ts` reads the mockup's tokens (card title 13px/600, card padding 14/16, radius 12, stepper 13px, table head 11px/600, cell 13px) and asserts them on a live IPO page at 360, 768 and 1280. Run it against staging after a train: `PROD_BASE_URL=https://staging.ipodhan.com IPO_SLUG=<slug> npx playwright test ipo-page-mockup-sizes --project=chromium`. A new section uses `.ds-card`, `.ds-card-title`, `.ds-table` or `.ds-steps` and passes without further work.
