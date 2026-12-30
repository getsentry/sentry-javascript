// The real workload the bundle instruments: a `graphql` query and a request to a `koa` server. Whether
// the libraries are inlined into the bundle or kept external is decided per-variant by `build.mjs`; the
// `plugin` builds' orchestrion transform rewrites the inlined copies. graphql 16.x sits in the supported
// orchestrion range (`>=14.0.0 <17`). The conventional `runWorkload` export lets the shared `entry.mjs`
// stay library-agnostic.
//
// Bundlers pick the ES module build of graphql, while the code of koa is CommonJS, so this covers both.
import { once } from 'node:events';
import { buildSchema, graphql } from 'graphql';
import Koa from 'koa';

const schema = buildSchema('type Query { hello: String }');

export async function runWorkload() {
  const graphqlResult = await graphql({ schema, source: '{ hello }', rootValue: { hello: () => 'world' } });
  return { ...graphqlResult, koa: await requestKoa() };
}

async function requestKoa() {
  const app = new Koa();
  app.use(ctx => {
    ctx.body = 'Hello from koa';
  });

  const server = app.listen(0);
  await once(server, 'listening');
  const response = await fetch(`http://localhost:${server.address().port}`);
  const body = await response.text();
  server.close();
  return body;
}
