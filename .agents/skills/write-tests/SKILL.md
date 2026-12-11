---
name: write-tests
description: >
  Guidance for writing, modifying, and reviewing unit, Node integration, and Playwright E2E
  tests in this repository. Use whenever adding or changing tests, including during feature
  development, bug fixes, refactoring, or addressing CI and coverage requirements—even when
  the user has not explicitly requested tests. Also use when assessing whether existing
  coverage is sufficient.
---

# Write Tests

## Workflow

- Choose the smallest test scope that exercises the behavior: Vitest for isolated logic,
  Node integration tests for instrumentation against real envelopes, or Playwright E2E
  tests for a real application's framework and request lifecycle.
- Read neighboring tests and match their imports, setup, mocking, naming, and cleanup.
  Check for companion initialization required by the code under test.
- Reuse existing helpers, scenario files, and test applications before creating new ones.
  Look in `packages/core/test/mocks/`, `dev-packages/test-utils/`, and
  `dev-packages/node-integration-tests/utils/` as appropriate.

### Write the smallest useful set of tests

Check existing coverage before adding tests. Extend an existing test when it can cover the
changed behavior clearly. If existing tests already cover the behavior, run them rather than
adding duplicates.

Before adding a case, ask: "If this test didn't exist, what bug could ship?" Each case should
catch a distinct plausible regression. Prioritize relevant boundaries, error paths, integration
seams, and behavior that previously broke. Choose representative inputs; do not mechanically
enumerate every combination or add a test for every changed function.

For a bug fix, prefer a focused regression test that fails before the fix and passes afterward.
Avoid tests of trivial delegation, TypeScript-enforced constraints, or behavior already covered
adequately elsewhere.

### Make intent clear

Use a descriptive behavior name and keep setup, action, and assertions in distinct blocks,
separated by blank lines. Use realistic inputs that exercise the relevant behavior. Keep
nesting shallow and each test focused on one behavioral claim; multiple assertions can check
different facets of that outcome.

## Assertions

Each test makes one behavioral claim. Multiple assertions are fine for different facets of the same outcome.
Assert behavior rather than implementation details. Do not silently skip assertions with early returns in test callbacks.

Default to `toEqual` and spell out all arguments in `toHaveBeenCalledWith`. Use `toMatchObject` or `objectContaining`
only for framework/third-party objects with uncontrolled fields, or objects with 10+ fields where the test cares about
2–3 fields. Prefer individual field assertions in those cases.

Pair every `toContain` / `toContainEqual` with `toHaveLength` to catch unexpected extra items.
Use exported constants such as `SPAN_STATUS_OK` rather than magic numbers.

Use `toThrow` / `rejects.toThrow` for error testing, not try/catch. For async callbacks where you need to verify an
assertion actually ran, use `expect.assertions(n)`.

## Vitest

Name files `*.test.ts`, mirroring the source path. Use `it.each` or `it.for` for data-driven
unit cases so each case has independent reporting. For browser-environment tests, use the
package's existing jsdom setup (`/** @vitest-environment jsdom */` where applicable).

Import the module under test from its source path; use package imports for dependencies from another workspace package.
Prefer spies and stubs over full module mocks. Match the package's existing `vi.mock` style; for a package's first test,
prefer the import form for type safety.

Restore mocks using the package's existing cleanup. The repo does not set `restoreMocks: true` globally.

### Test isolation

Tests must never depend on execution order or share mutable state. For this codebase, many tests
need to reset global Sentry state. Use whatever reset the existing tests in your package use (many
packages have a `resetSdk()` or `cleanupOtel()` helper). Otherwise, pick one:

```typescript
// Unbind the client. Cheap, and enough for most tests that call `init()`.
getCurrentScope().setClient(undefined);

// Reset the global, isolation, and current scopes, and the client bound to them.
// `setupOnce` still does not run again, because installed integrations are tracked
// outside the carrier.
getMainCarrier().__SENTRY__ = undefined;

// Close and unbind the client. Also flushes, so it is slower.
await Sentry.close();
```

**Reset the client in every test that calls `init()`.** A second `init()` while a client is bound
prints a "`Sentry.init()` was called more than once" warning. After the next major version, it will
return the bound client instead of a new one, so a test without a reset gets the previous test's
client and options. See `docs/repeated-init.md`.

To assert on that warning (or any `consoleSandbox` output), stub `originalConsoleMethods.warn` from
`@sentry/core`. `consoleSandbox` calls the stored original method, so a spy on `console.warn` misses
it once the console integration is set up.

## Node integration tests

Node integration tests (`dev-packages/node-integration-tests/`) use `createEsmAndCjsTests` to run a real Node scenario
and assert on captured Sentry envelopes. Other runtimes run these suites too; see "Other Runtimes" in
`dev-packages/node-integration-tests/README.md`.

### Reuse servers and expensive setup

Starting a Node runner launches a new process with SDK and application startup costs.
Avoid route/method/input matrices that start an identical server for every case.

For compatible requests, reuse one scenario run per SDK configuration, dependency version,
and module format. Register span collectors before starting the runner, send the requests,
await completion, and expose captured results to separate named tests. The Hapi and Koa
suites cache the scenario promise inside the `createEsmAndCjsTests` callback so whichever
assertion test runs first starts the scenario once:

- `dev-packages/node-integration-tests/suites/tracing/hapi/test.ts`
- `dev-packages/node-integration-tests/suites/tracing/koa/test.ts`

Follow those patterns when adding similar coverage. A loop inside one test can also cover
closely related request combinations. Server reuse does not require merging unrelated
behavioral claims into a single test.

Keep configurations and scenarios separate when initialization, instrumentation, error handling,
or isolation requirements differ. Shared results must not depend on test execution order or be
mutated by assertion tests. Keep the existing child-process cleanup.

For Docker-backed suites, use `describeWithDockerCompose` to start the service once for the
group. Tests inside that group must not also call `withDockerCompose()` themselves.

### Assert streamed spans

Do not set `traceLifecycle` in a new test. The default is span streaming, so there is no
`transaction` event with nested `spans`. Assert the span container instead, and find the root span
with `is_segment`. Add `.unordered()` so the span container and error events can arrive in any
order. Errors still come as separate `event` envelopes.

```typescript
await createRunner()
  .unordered()
  .expect({
    span: container => {
      const root = container.items.find(span => span.is_segment);
      expect(root?.name).toBe('GET /users/:id');

      const dbSpans = container.items.filter(span => span.attributes[SENTRY_OP]?.value === 'db');
      expect(dbSpans).toHaveLength(2);
      expect(dbSpans[0]?.status).toBe('ok');
    },
  })
  .expect({ event: { exception: { values: [{ value: 'boom' }] } } })
  .start()
  .completed();
```

A streamed span's attributes are `{ type, value }` objects. Use `streamedAttribute(value)` for
them in strict `toEqual` checks. A failed streamed span has status `'error'`, not the
`'internal_error'` of a classic transaction.

## Playwright E2E tests

Use E2E tests to verify instrumentation against a real application's request lifecycle. Use the `/e2e` skill to run them.

### The waitFor pattern

Set up a promise for the expected Sentry event, trigger the action, then await and assert.

```typescript
test('captures a server span for GET /users/:id', async ({ baseURL }) => {
  const spanPromise = waitForStreamedSpan(APP_NAME, span => {
    return span.is_segment && getSpanOp(span) === 'http.server' && span.name === 'GET /users/:id';
  });

  const response = await fetch(`${baseURL}/users/42`);
  expect(response.status).toBe(200);

  const span = await spanPromise;
  expect(span.status).toBe('ok');
});
```

**The predicate must be specific enough to match only your event.** A vague predicate can match an
unrelated event from a parallel test, causing flaky passes or hangs.

### Asserting on spans

With span streaming (the default), wait for the segment span and assert on the spans of its
trace. The segment span ends last, so `collectStreamedSpansUntilSegment` has the whole trace when
it resolves. Prefer asserting on the exact span count alongside individual field checks:

```typescript
import { SENTRY_ORIGIN } from '@sentry/conventions/attributes';

const spansPromise = collectStreamedSpansUntilSegment(APP_NAME, 'GET /users/:id');
await fetch(`${baseURL}/users/42`);
const spans = await spansPromise;

const middlewareSpans = spans.filter(span => getSpanOp(span) === 'middleware.hono');
expect(middlewareSpans).toHaveLength(2);
expect(middlewareSpans[0]?.attributes[SENTRY_ORIGIN]?.value).toBe('auto.middleware.hono');
expect(middlewareSpans[0]?.status).toBe('ok');
```

Use `waitForStreamedSpan` with `span.is_segment` for a single root span, such as a pageload.
Use `waitForTransaction` and `transaction.spans` only in apps that set `traceLifecycle: 'static'`.

### Error event assertions

Check both the exception value and the mechanism. The mechanism tells you _how_ the error was
captured — that's the SDK's actual responsibility:

```typescript
const errorEvent = await errorPromise;
expect(errorEvent.exception?.values?.[0]?.value).toBe('connection refused');

const mechanism = errorEvent.exception?.values?.[0]?.mechanism;
expect(mechanism?.handled).toBe(false);
expect(mechanism?.type).toBe('auto.http.hono.context_error');
```

### Parameterized E2E tests

Use `.forEach()` outside `test()` to register separate cases, rather than putting the loop inside a single test.
`it.each` and `it.for` are Vitest-only APIs.

### SSR hydration timing

In SSR apps (Nuxt, SvelteKit, Next.js), elements are visible before framework event handlers attach.
Playwright's actionability checks pass on server-rendered HTML, so `.click()` can fire before
hydration, making it a no-op and timing out `waitForError`. Wait for the Sentry SDK before
interacting:

```typescript
await page.goto(`/test-param/1234`);
await page.waitForFunction(() => typeof window.__SENTRY__ === 'object');
await page.locator('#errorBtn').click();
```

Don't use `networkidle`. Playwright discourages it. Use `waitForFunction` with a condition that
directly proves readiness.

### Common pitfalls

- **Proxy name mismatch:** `APP_NAME` must match `proxyServerName` in `start-event-proxy.mjs`.
- **Flaky predicates:** Add enough specificity (path, method, unique marker) to disambiguate.
- **Forgetting `await`:** The `waitFor*` helpers return a promise. Without `await`, the test passes
  vacuously and the assertion never runs.

Verify the tests pass in isolation, using a single Vitest file or Playwright test.
