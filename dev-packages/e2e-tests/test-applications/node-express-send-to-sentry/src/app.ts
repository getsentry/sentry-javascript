import * as Sentry from '@sentry/node';

let lastSpanTraceId: string | undefined;
let lastTransactionId: string | undefined;
let lastTransactionTraceId: string | undefined;
let lastErrorTraceId: string | undefined;

Sentry.init({
  traceLifecycle: process.env.E2E_TEST_TRACE_LIFECYCLE === 'static' ? 'static' : undefined,
  environment: 'qa', // dynamic sampling bias to keep traces
  dsn: process.env.E2E_TEST_DSN,
  includeLocalVariables: true,
  tracesSampleRate: 1,
  beforeSend(event) {
    lastErrorTraceId = event.contexts?.trace?.trace_id;
    return event;
  },
  beforeSendSpan(span) {
    if (span.name === 'test-span') {
      lastSpanTraceId = span.trace_id;
    }
    return span;
  },
  beforeSendTransaction(event) {
    // The tests run in parallel, so the transactions of other requests also end up here.
    if (event.transaction === 'test-transaction') {
      lastTransactionId = event.event_id;
      lastTransactionTraceId = event.contexts?.trace?.trace_id;
    }
    return event;
  },
});

import express from 'express';

const app = express();
const port = 3030;

app.get('/test-span', function (req, res) {
  Sentry.withActiveSpan(null, async () => {
    Sentry.startSpan({ name: 'test-span', op: 'e2e-test' }, () => {
      Sentry.startSpan({ name: 'test-child-span' }, () => undefined);
    });

    await Sentry.flush();

    res.send({
      traceId: lastSpanTraceId,
    });
  });
});

app.get('/test-transaction', function (req, res) {
  Sentry.withActiveSpan(null, async () => {
    Sentry.startSpan({ name: 'test-transaction', op: 'e2e-test' }, () => {
      Sentry.startSpan({ name: 'test-span' }, () => undefined);
    });

    await Sentry.flush();

    res.send({
      transactionId: lastTransactionId,
      traceId: lastTransactionTraceId,
    });
  });
});

app.get('/test-error', async function (req, res) {
  const exceptionId = Sentry.captureException(new Error('This is an error'));

  await Sentry.flush(2000);

  res.send({ exceptionId, traceId: lastErrorTraceId });
});

Sentry.setupExpressErrorHandler(app);

// @ts-ignore
app.use(function onError(err, req, res, next) {
  // The error id is attached to `res.sentry` to be returned
  // and optionally displayed to the user for support.
  res.statusCode = 500;
  res.end(res.sentry + '\n');
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});
