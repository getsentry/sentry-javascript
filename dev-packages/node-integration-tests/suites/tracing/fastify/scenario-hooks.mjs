import * as Sentry from '@sentry/node';
import { sendPortToRunner } from '@sentry-internal/node-integration-tests';
import Fastify from 'fastify';

const app = Fastify();

app.addHook('onRequest', async function authenticate() {
  Sentry.startSpan({ name: 'verify-session' }, () => {});
});

app.addHook('onSend', async function signResponse() {
  Sentry.startSpan({ name: 'sign-response' }, () => {});
});

app.get('/orders', { preHandler: async function loadOrders() {} }, async () => {
  return { orders: [] };
});

// This handler sends the reply itself, so the `onSend` hook runs while the handler span is active.
app.get('/health', function health(_request, reply) {
  reply.send({ ok: true });
});

app.setNotFoundHandler({ preHandler: async function logMiss() {} }, function notFound(_request, reply) {
  reply.code(404).send({ error: 'Not Found' });
});

const run = async () => {
  await app.listen({ port: 0, host: 'localhost' });
  sendPortToRunner(app.server.address().port);
};

run();
