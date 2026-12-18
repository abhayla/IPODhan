---
paths:
  - "web/lib/**"
  - "scraper/src/**"
  - "packages/shared/src/**"
---

# Design Principles

Short rule (must-do lines). Full text, examples and rationale: skill `design-principles-reference` (loads on demand).

## Top-Level MUST NOTs

- MUST NOT duplicate knowledge — if a value, rule, or concept appears in two places, one MUST be derived from the other
- MUST NOT inline literal values that appear in more than one place or whose meaning is not obvious — extract to a named constant or enum
- MUST NOT build deep chains of knowledge (`a.b().c().d()`) across module boundaries — this couples callers to internal structure

## CRITICAL RULES

- MUST NOT allow a single class, module, or function to own more than one responsibility
- MUST NOT inline magic numbers or magic strings that appear more than once or whose meaning is non-obvious
- MUST NOT mix persistence, business logic, and presentation in a single module
- MUST NOT chain more than one `.` dereference across module boundaries — refactor to pass only what's needed
- MUST prefer composition over deep inheritance (>2 levels is a refactoring signal)
- MUST use typed enums / sealed types for closed sets of values — never stringly-typed categories
