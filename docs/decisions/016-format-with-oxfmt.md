# ADR-016: Format with oxfmt

> **Status:** Accepted  
> **Date:** 2026-12-26  
> **Author:** @meseer  
> **Supersedes:** —  
> **Superseded by:** —  

## Context

[ADR-015](015-oxlint-and-typescript-7.md) dropped ESLint's formatting rules
(`indent`, `quotes`, `semi`, spacing and the like) because Oxlint does not
have them. Nothing checked formatting after that, so style could drift.

The ESLint rules only flagged some layouts. They never fixed line breaks or
line length (`max-len` was off), so the code was never uniformly formatted.

## Decision

Code is formatted with [oxfmt](https://oxc.rs), the Prettier-compatible
formatter from the same project as Oxlint, configured in `.oxfmtrc.json`:

- `printWidth: 120`. Fewer than 1% of lines were longer than that, so it fits
  the code as written (80 would rewrap about one line in eleven).
- Single quotes, semicolons, trailing commas and parenthesized arrow
  parameters, as the ESLint rules required.

`npm run format` rewrites `src/`, `test/`, `scripts/` and `vite.config.mjs`.
`npm run format:check` runs in `build:full` and in CI.

The first run reformats most files, so its commit is listed in
`.git-blame-ignore-revs`, and GitHub's blame skips it.

The patch coverage check (`scripts/check-patch-coverage.cjs`) compares each
modified source file with its base version as oxfmt would write it. A line
that was only reformatted is not a change. This applies to the first run and
to any formatter update that changes its output. A real edit still counts,
even when it sits in a reformatted line.

## Consequences

### Positive
- Style is uniform and is never discussed or hand-fixed.
- `npm run format` replaces the formatting half of `lint:fix`.

### Negative / Trade-offs
- The first run touches about 425 files. Open branches need to run
  `npm run format` after rebasing.
- Codecov's `codecov/patch` status does not know about formatting, so it shows
  a lower number on changes that reformat code. The required check is the
  repo's own script.
- oxfmt is not at 1.0 yet; an update may reformat code again.

### Neutral
- Markdown, JSON and YAML are not formatted.

## Alternatives Considered

| Alternative | Why Rejected |
|-------------|-------------|
| Prettier | Same output style, but a separate toolchain and slower |
| Biome | Also brings its own linter, overlapping Oxlint |
| No formatter | Style drifts; ADR-015 left this open, not settled |
| `printWidth: 80` (Prettier default) | Rewraps about one line in eleven, so a larger diff and many more lines |
