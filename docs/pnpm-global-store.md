# pnpm global-store CI experiment

This experiment stays on pnpm 12.11.2 and Nx 24.0.3. It is independent of the pnpm 13 draft (#27460) and needs no Nx patch.

## Current cache layout

- Exact hits restore installed dependencies plus `.pnpm-store/*/links`, containing the assembled runtime directories. The extra content-addressable package files and index are omitted, and installation is skipped.
- Only an exact miss restores the fuller store snapshot, with a fallback to an older compatible snapshot, and runs the frozen installer.
- The build job refreshes full fallback snapshots on `develop` when needed. PRs publish their smaller runtime snapshot without uploading another full store.
- This separates the normal-hit payload from the miss-acceleration payload. Cache storage, fallback restore time, and occasional store publication still cost resources; this is not a zero-cost optimization.

## Change size

The functional change touches six configuration/lockfile files: enable the global virtual store, put the CI store inside the checkout, cache that store alongside installed dependencies, and restore earlier store snapshots only on exact-cache misses, matching OS, architecture, and pnpm version. Exact cache hits still skip installation; fallback hits run the frozen installer to reconcile changes. Next.js also needs an optional React-types peer declaration because its type declarations otherwise rely on the project-local hoisting layout. No package versions change.

## What the local benchmark measures

The earlier controlled benchmark used five offline runs with scripts and policy checks disabled and matching inventories of 3,072 external package versions. On pnpm 12, fresh `node_modules` installation from a warm store fell from 11.079 seconds with a project-local layout to 0.833 seconds with the global layout. This is installer work avoided after a warm store is already on disk; it excludes downloading and extracting a GitHub Actions cache.

## Existing CI baseline

The [pnpm 12 develop run](https://github.com/getsentry/sentry-javascript/actions/runs/49390457413) already restored complete installed dependencies and skipped installation on exact hits:

| Job                                                                                                    | Architecture | Cache archive | Cache lookup/download/extraction |
| ------------------------------------------------------------------------------------------------------ | ------------ | ------------: | -------------------------------: |
| [Build](https://github.com/getsentry/sentry-javascript/actions/runs/49390457413/job/152013162045)      | ARM64        |        569 MB |                           14.41s |
| [Lint](https://github.com/getsentry/sentry-javascript/actions/runs/49390457413/job/152013162141)       | ARM64        |        569 MB |                           15.44s |
| [Formatting](https://github.com/getsentry/sentry-javascript/actions/runs/49390457413/job/152013162235) | X64          |        583 MB |                           16.00s |

Times cover the "Check dependency cache" step. There is no 11-second install to remove on these hits. Caching the larger store can make this path slower, so the local benchmark does not establish a normal-PR wall-time improvement.

A [recent cold-cache browser-unit job](https://github.com/getsentry/sentry-javascript/actions/runs/49507190661/job/152413190026) spent 23.58 seconds in dependency installation. That job used pnpm 13, so it is context, not a controlled pnpm 12 before/after comparison. With fallback store reuse, a miss becomes cache restore plus reconciliation and any genuinely new downloads/builds. The whole restore cost must be subtracted from the avoided install work.

## Expected scope of savings

- Exact dependency-cache hit: installation is already skipped; no demonstrated saving. Measure archive growth and restoration time.
- Changed lockfile with an older compatible cache available: potential saving from reusing most packages. Needs an actual CI measurement including restoration and cache-save overhead.
- Empty cache: no existing global structure to reuse; expect no warm-store gain.
- Overall pipeline: jobs run in parallel, so per-job savings cannot be added together as wall time. Only improvements on the critical path shorten completion time.

The independent draft is an experiment, not a claim that CI is already faster. Its first run must create the new cache namespace before warm restores can be evaluated.

## First CI run of the independent draft

[Formatting on X64](https://github.com/getsentry/sentry-javascript/actions/runs/49520781304/job/152459619096) passed with a cold dependency cache: installation took 29.16 seconds and publishing the resulting store/dependency cache took 20.21 seconds. [Lint on ARM64](https://github.com/getsentry/sentry-javascript/actions/runs/49520781304/job/152459619227) also passed; its cold installation took 30.26 seconds. These include real install scripts and registry access, unlike the local microbenchmark.

Local validation passed formatting, development build, lint, frozen installation, deduplication check, and 87 script tests. The five unit targets that timed out under concurrency passed when retried sequentially with two workers. Deno was excluded locally because its executable is unavailable.

## Why the first cache design changed

[The initial full-store warm cache](https://github.com/getsentry/sentry-javascript/actions/runs/49521339646/job/152463351532) took 21.50 seconds to restore on X64, versus 16.00 seconds for the existing pnpm 12 baseline. Both skipped installation. Its archive grew from 583 MiB to 778 MiB. That design added about 5.5 seconds to the measured normal-hit job instead of saving time.

The current layout removes the extra package-file store from normal hits and retrieves it only when installation is required. An isolated offline proof successfully ran `pnpm run`, `pnpm exec`, and `pnpm rebuild esbuild` after omitting all store contents except `links`. Build, lint, and all 87 repository script tests pass after the cache-flow change. The revised archive size and wall time still need CI measurement; the original local benchmark alone does not establish a pipeline saving.
