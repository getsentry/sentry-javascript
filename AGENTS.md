# Sentry JavaScript SDK

Monorepo with 40+ packages in `@sentry/*`, managed with pnpm workspaces and Nx.

## Setup

- pnpm manages Node.js and pnpm versions (see `CONTRIBUTING.md`): Node.js in `devEngines.runtime`, pnpm in `packageManager`
- After cloning: `pnpm install && pnpm run build`
- Never change Node.js, pnpm, or package manager versions unless explicitly asked

### Code Intelligence

Prefer LSP over Grep/Read for code navigation — it's faster, precise, and avoids reading entire files:

- `workspaceSymbol` to find where something is defined
- `findReferences` to see all usages across the codebase
- `goToDefinition` / `goToImplementation` to jump to source
- `hover` for type info without reading the file

Use Grep only when LSP isn't available or for text/pattern searches (comments, strings, config).

After writing or editing code, check LSP diagnostics and fix errors before proceeding.

## Package Manager

Use **pnpm**, never npm or yarn. Scripts live in the root `package.json`.
`pnpm run build:dev:filter @sentry/<pkg>` builds one package and its deps.

Single package: `cd packages/<name> && pnpm run test`

## Commit Attribution

AI commits MUST include a `Co-Authored-By` line with the appropriate committer email when known:

```
Co-Authored-By: <Claude model name> <noreply@anthropic.com>
Co-Authored-By: <OpenAI/ChatGPT model name> <codex@openai.com>
Co-Authored-By: <Cursor agent name> <cursoragent@cursor.com>
```

Use the Cursor email for Cursor, even when it runs a Claude or OpenAI model. Omit the line only when there is no known committer email address for the agent.

## Git Workflow

Uses **Git Flow** (see `docs/gitflow.md`).

- **All PRs target `develop`** (NOT `master`)
- `master` = last released state — never merge directly
- Feature branches: `feat/descriptive-name`
- Never update dependencies, `package.json`, or build scripts unless explicitly asked

## Before Every Pull Request

1. `pnpm run format`
2. `pnpm run build:dev`
3. `pnpm run lint`
4. Run the unit and integration/E2E tests for the affected packages.
5. NEVER push on `develop`

## Pull Requests

- Use `.github/PULL_REQUEST_TEMPLATE.md` for the body (`gh pr create --body` skips it). Ideally 1-2 sentences per field, no AI walkthrough.
- Always open PRs as draft.
- Never apply the `Accept Bundlesize Increase` label.
- When you review, do not ask for a regression test on a `fix(deps)` PR that only bumps a first-party package (`sentry`,
  `@sentry/*`) to a version with the fix, or on an early PR of a stack when a later PR of the stack adds the tests.
- Junior (`sentry-junior[bot]`), on a PR that you opened: a comment that only asks `@sentry-junior` for a review starts
  a separate review run, and that run posts the review. Do not review, post a review, or push in answer to that comment.
  Act on all other comments as usual, for example a reply that asks you to fix a finding.
- **Keep PR descriptions condensed** — usually a few sentences. Explain the _reasoning_: why the change is needed, and any non-obvious decisions or tradeoffs made along the way. Do **not** walk through the implementation or describe what changed file-by-file — the diff already shows that. Only go longer when the decisions genuinely warrant it.

## Architecture

- `Sentry.init()` follows one rule for repeated calls: the first call wins. See
  `docs/repeated-init.md` before you add or change an `init()`.

- Span origins are `<type>.<category>.<integration_name>.<integration_part>`, and the category
  is the span op category (`auto.queue.kafkajs.producer`, not `auto.kafkajs.producer`).
  `sdk/valid-span-origin` checks the rest.

- Prefer the call-site rewriter in `@sentry/bundler-plugins/rewriter`
  (`packages/bundler-plugins/src/rewriter/`) for build-time code that rewrites, wraps or injects
  into a module. Write a `RewriteRule` and run it with `createTransformPlugin` (Vite, Rollup) or
  `createTransformLoader` (webpack, Turbopack). Do not add another parser, a regex or string
  rewrite, or your own source map code. If the rewriter cannot do what you need, extend it.

## Linting & Formatting

Use `pnpm run lint` (Oxlint) and `pnpm run format` (Oxfmt). Never run ESLint or Prettier, and never add their config
files. ESLint packages in the repo belong to legacy and E2E test apps.

## Coding Standards

- **JSDoc of public APIs is written for users and agents.** This covers every public export: functions, classes, types
  and their options, and integrations. Users and agents read it to decide whether and how to use the API. Say at a high
  level what it does for them and when to use it, for example "Adds tracing for queries made with node-postgres
  (`pg` >=8 <9)". Name the supported version range when it depends on another package, in that `(package range)` form.
  Keep it as compact as it can be. It can run longer when the extra content helps users, and an `@example` often does.
  Leave out how it works (orchestrion, diagnostics channels, patched files or methods, internal helpers, the exact spans
  it creates), comparisons to an older implementation, and behavior that differs between SDKs and goes out of date, such
  as whether an SDK adds an integration by default.
- **Write few comments; default to none.** Comments explain **why**, never **what** — never add a comment that restates what the code does or narrates the change being made. Only add one when the reasoning isn't clear from the code itself, or to flag a tradeoff or something that would otherwise look surprising to a reader. When in doubt, leave it out.

## Tests

- Prefer integration tests over unit tests. Test SDK behavior with the real SDK in an integration test
  (`dev-packages/*-integration-tests`) or an E2E test (`dev-packages/e2e-tests`). Extend an existing suite or app before
  you add a new one.
- Avoid unit tests that map directly to the implementation. Keep unit tests (`packages/<name>/test/`) for complicated
  self-contained logic, such as parsing, normalizing, or matching. Do not write a unit test that mocks the SDK, the
  instrumented library, or several modules, or that builds a framework's spans or requests by hand. If it needs more
  than one `vi.mock`, use an integration or E2E test instead.
- You can write unit tests to check an implementation while you work, but do not commit them or add them to the PR
  unless they are necessary.
- Add few tests, each for a regression that could really ship. Do not add tests for coverage, or test the same behavior
  at two levels.
- Use the `write-tests` skill before you write or change tests.

## Lazy Loading Is a Last Resort

Do NOT "fix" a bundler, runtime, or platform incompatibility by making an import lazy or opaque — `createRequire`, require-inside-a-function, dynamic `import()`, computed specifiers. Not all bundlers understand `createRequire`, and anything opaque to static analysis just moves the breakage to a different consumer (pnpm isolation, workerd, Turbopack, nft tracing) while masking the real defect. SDK code must stay statically analyzable.

Before even proposing lazy loading:

1. Reproduce the failure and read the **actual** error — not a plausible theory about it. If the error is swallowed, extract it (debug logging, running the server/bundle directly) before choosing a fix.
2. Fix the root cause at the layer it lives in, in roughly this order: build output shape (rollup/commonjs options like `interop`, `strictRequires`, `requireReturnsDefault`, `output.paths`), module resolution (`exports` maps, self-references, absolute-path externals), packaging (what ships in the tarball, bundled vs external deps), and only then consumer-side configuration.
3. If, after exhausting these, lazy loading still seems necessary, stop and ask — explain what was tried and why nothing else works. Do not implement it first.

## Reference Documentation

- [Span Attributes](https://develop.sentry.dev/sdk/telemetry/attributes.md)
- [Scopes (global, isolation, current)](https://develop.sentry.dev/sdk/telemetry/scopes.md)
