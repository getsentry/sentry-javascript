# pnpm 13 alpha installation benchmark

Measured on 2026-12-15 against pnpm 12.11.2 and 13.0.0-alpha.0. These measurements cover dependency installation, not SDK compilation or test execution.

## Method

- Same machine: macOS 26.6.2, arm64, 10 logical CPUs; Node 24.15.0 for every case.
- Same 67-project workspace manifests and pinned dependency versions. The temporary fixtures omit the Nx patch in both versions to measure the installer itself. Installed inventories match across all four cases (3,072 external package versions).
- The v9 benchmark lockfiles remove the same 14 package versions and six optional-peer links that pnpm 13 removes during conversion. Every removed incoming link was verified as an optional peer. The committed repository lockfile was not changed for this adjustment.
- One shared, fully populated content-addressable store, with a separate global virtual store per pnpm version. Each case received an untimed warm-up. The global cases were rerun with new virtual stores after inventory validation detected stale optional-peer links in a pre-existing store.
- Five sequential measured rounds per case, rotating and reversing case order. No builds or tests ran alongside the timings.
- Each fresh installation starts without any workspace `node_modules`. Old directories are renamed outside the timer; deletion is deferred until after measurement. Each unchanged installation immediately follows its fresh installation.
- Network, lifecycle scripts, and supply-chain policy checks are excluded equally. Filesystem caches remain warm. Every command must succeed and leave its lockfile byte-for-byte unchanged.

The timed command was the corresponding native pnpm binary, invoked directly inside its fixture:

```sh
pnpm install --frozen-lockfile --offline --ignore-scripts --trust-lockfile --store-dir <shared-store>
```

pnpm 12 selects layouts with `enableGlobalVirtualStore`; pnpm 13 uses `virtualStoreType`. Both project-local and global layouts are measured.

## Results

Seconds of wall time; median of five runs, with minimum–maximum in parentheses.

| Version | Layout  | Fresh node_modules, warm store |   Unchanged install |
| ------- | ------- | -----------------------------: | ------------------: |
| 12      | project |         11.079 (10.467–12.134) | 0.155 (0.137–0.159) |
| 12      | global  |            0.833 (0.682–2.224) | 0.604 (0.589–0.846) |
| 13      | project |          10.003 (9.111–10.342) | 0.388 (0.382–0.397) |
| 13      | global  |            0.604 (0.553–0.794) | 0.447 (0.404–0.624) |

The project-local layout is 9.7% faster with pnpm 13 by median, about 1.1 seconds saved. The global layout is much faster than the project-local layout with either pnpm version: 0.833 seconds on pnpm 12 and 0.604 seconds on pnpm 13 by median. The latter saves another 0.23 seconds, but the main gain comes from reusing a warm global virtual store. pnpm 13 takes about 0.23 seconds longer on unchanged project-local installs.

The large warm-store improvement is available without adopting pnpm 13. These results do not establish an end-to-end CI speedup: they exclude registry traffic, install scripts, policy checks, cache compression/restoration, and SDK builds. CI currently restores checkout-local dependencies, so the draft keeps `virtualStoreType: project`.

## Raw samples

| Case       | Mode  | Five runs, seconds                     |
| ---------- | ----- | -------------------------------------- |
| 12-project | fresh | 10.467, 11.574, 10.580, 12.134, 11.079 |
| 12-project | noop  | 0.155, 0.159, 0.155, 0.137, 0.137      |
| 12-global  | fresh | 2.224, 0.963, 0.682, 0.833, 0.727      |
| 12-global  | noop  | 0.846, 0.634, 0.590, 0.604, 0.589      |
| 13-project | fresh | 9.111, 10.107, 9.667, 10.342, 10.003   |
| 13-project | noop  | 0.388, 0.382, 0.395, 0.397, 0.387      |
| 13-global  | fresh | 0.794, 0.553, 0.560, 0.651, 0.604      |
| 13-global  | noop  | 0.624, 0.404, 0.407, 0.447, 0.502      |

## Temporary Nx compatibility patch

Nx 24.0.3 cannot read the new lockfile structure. The package patch normalizes v13 project references, aliases, integrity hashes, optional dependencies, and peer contexts into its existing dependency graph representation. It is an experiment for this repository’s graph/build workflow, not a complete upstream implementation of pnpm 13 lockfile writing or pruning.

Validation: the full development build passed all 97 tasks without Nx cache hits; lint and all 91 script tests passed, including four patch regression tests. The unit-target run completed 97/98 tasks; the remaining Deno target failed because `deno` is not installed locally. Browser and integration suites still require CI validation.
