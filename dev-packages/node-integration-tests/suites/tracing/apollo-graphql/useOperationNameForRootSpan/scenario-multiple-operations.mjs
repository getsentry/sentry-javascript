import * as Sentry from '@sentry/node';

async function run() {
  const { createApolloServer } = await import('../../apollo-server.mjs');
  const server = createApolloServer();

  await Sentry.startSpan({ name: 'test span name' }, async () => {
    // Ref: https://www.apollographql.com/docs/apollo-server/testing/testing/#testing-using-executeoperation
    await server.executeOperation({
      query: 'query GetWorld {world}',
    });

    await server.executeOperation({
      query: 'query GetHello {hello}',
    });

    setTimeout(() => {
      server.stop();
    }, 500);
  });
}

run();
