---
name: e2e
description: Run E2E tests for Sentry JavaScript SDK test applications
argument-hint: <test-app-name> [--variant <variant-name>]
---

Follow [How to run E2E tests](../../../dev-packages/e2e-tests/README.md#how-to-run) for the requested app and variant. Consult [Troubleshooting](../../../dev-packages/e2e-tests/README.md#troubleshooting) if the run fails.

Use the current changes to determine which SDK packages need rebuilding and repacking. Avoid a full monorepo build when a scoped rebuild is sufficient.

Report the app and variant tested, the result, and any blockers.
