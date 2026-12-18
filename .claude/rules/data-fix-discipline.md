# Scope: global

# Data-fix discipline (digest; full texts: skills `defect-fix-contract`, `signal-ownership`, `spec-verified-recommendations`; rule `root-cause-first.md`)

- **Defect-fix contract.** Every fix carries, in order: RCA (mechanism, one sentence), Class (the filter over statuses, segments, sources, slots, past and future rows), failing test first on the real function, class-level fix in the LIVE path, one real-data proof, detection upgrade or `No detection change: <reason>`. Worker briefs for fixes carry `Class:` and `Proof:` lines.
- **Signals.** Resolve a failure count to identities (row, document, error class) before reporting it. A failure is "known" only with an issue number or registry class on the same line. A NEW failing id is acted on before queued feature work. Fixed on main is not fixed until it is on the prod tag and the signal is GONE.
- **Failures carry their cause** (`err.cause` message and code); a gate prints its reason before a non-zero exit.
- **Spec first.** Before asking Abhay anything or recommending a design or data rule, grep `docs/design/data-sourcing-pull-model.md` by every key term (plus section 0.0.1 OD rows and 1.11) and put a `Spec basis:` line in the question. Every owner decision lands in the spec as an OD row, every proven finding in `docs/design/findings.json`.
- **Time.** Every time a human reads is IST; storage is UTC; pools use `options: '-c timezone=UTC'` plus `configureUtcTimestampParsing()`. Must-dos: `ist-timezone.md` (loads under web, scraper, shared, scripts); full text: skill `ist-timezone-reference`.
