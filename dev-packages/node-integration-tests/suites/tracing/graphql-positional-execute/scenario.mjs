import * as Sentry from '@sentry/node';
import { execute, GraphQLObjectType, GraphQLSchema, GraphQLString, parse } from 'graphql';

const schema = new GraphQLSchema({
  query: new GraphQLObjectType({ name: 'Query', fields: { hello: { type: GraphQLString } } }),
});

async function run() {
  await Sentry.startSpan({ name: 'Test Transaction', op: 'transaction' }, async span => {
    const document = parse('{ hello }');
    const fieldResolver = () => 'from field resolver';
    const result = await execute(schema, document, undefined, undefined, undefined, undefined, fieldResolver);
    span.setAttribute('test.result', JSON.stringify(result));
  });
}

run();
