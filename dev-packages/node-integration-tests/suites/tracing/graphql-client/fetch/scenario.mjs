import * as Sentry from '@sentry/node';

function post(path, body) {
  return fetch(`${process.env.SERVER_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(res => res.text());
}

// eslint-disable-next-line @typescript-eslint/no-floating-promises
Sentry.startSpan({ name: 'test_transaction' }, async () => {
  await post('/graphql', {
    query: 'query RepoIssues { repository { issues { totalCount } } }',
    operationName: 'RepoIssues',
  });
  await post('/graphql', {
    query: 'mutation AddComment($body: String!) { addComment(body: $body) { id } }',
    operationName: 'AddComment',
    variables: { body: 'hello' },
  });
  await post('/rest', { query: 'query NotTraced { a }' });
});
