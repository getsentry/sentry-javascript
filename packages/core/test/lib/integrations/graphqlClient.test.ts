/**
 * @vitest-environment jsdom
 */

import { URL_FULL } from '@sentry/conventions/attributes';
import { describe, expect, test } from 'vitest';
import type { Client } from '../../../src/client';
import {
  _getGraphQLOperation,
  getGraphQLRequestPayload,
  getRequestPayloadXhrOrFetch,
  graphqlClientIntegration,
  parseGraphQLQuery,
} from '../../../src/integrations/graphqlClient';
import { SentrySpan } from '../../../src/tracing/sentrySpan';
import type { FetchBreadcrumbHint as FetchHint, XhrBreadcrumbHint as XhrHint } from '../../../src/types/breadcrumb';
import { spanToJSON } from '../../../src/utils/spanUtils';

describe('GraphqlClient', () => {
  describe('parseGraphQLQuery', () => {
    const queryOne = `query Test {
      items {
          id
          }
      }`;

    const queryTwo = `mutation AddTestItem($input: TestItem!) {
      addItem(input: $input) {
          name
          }
      }`;

    const queryThree = `subscription OnTestItemAdded($itemID: ID!) {
      itemAdded(itemID: $itemID) {
          id
          }
      }`;

    const queryFour = `query  {
      items {
          id
          }
      }`;

    test.each([
      ['should handle query type', queryOne, { operationName: 'Test', operationType: 'query' }],
      ['should handle mutation type', queryTwo, { operationName: 'AddTestItem', operationType: 'mutation' }],
      [
        'should handle subscription type',
        queryThree,
        { operationName: 'OnTestItemAdded', operationType: 'subscription' },
      ],
      ['should handle query without name', queryFour, { operationName: undefined, operationType: 'query' }],
    ])('%s', (_, input, output) => {
      expect(parseGraphQLQuery(input)).toEqual(output);
    });
  });

  describe('getGraphQLRequestPayload', () => {
    test('should return undefined for non-GraphQL request', () => {
      const requestBody = { data: [1, 2, 3] };

      expect(getGraphQLRequestPayload(JSON.stringify(requestBody))).toBeUndefined();
    });

    test('should return the payload object for standard GraphQL request', () => {
      const requestBody = {
        query: 'query Test {\r\n  items {\r\n    id\r\n   }\r\n }',
        operationName: 'Test',
        variables: {},
        extensions: {},
      };

      expect(getGraphQLRequestPayload(JSON.stringify(requestBody))).toEqual(requestBody);
    });

    test('should return the payload object for persisted operation request', () => {
      const requestBody = {
        operationName: 'GetUser',
        variables: { id: '123' },
        extensions: {
          persistedQuery: {
            version: 1,
            sha256Hash: 'abc123def456...',
          },
        },
      };

      expect(getGraphQLRequestPayload(JSON.stringify(requestBody))).toEqual(requestBody);
    });

    test('should return undefined for persisted operation without operationName', () => {
      const requestBody = {
        variables: { id: '123' },
        extensions: {
          persistedQuery: {
            version: 1,
            sha256Hash: 'abc123def456...',
          },
        },
      };

      expect(getGraphQLRequestPayload(JSON.stringify(requestBody))).toBeUndefined();
    });

    test('should return undefined for request with extensions but no persistedQuery', () => {
      const requestBody = {
        operationName: 'GetUser',
        variables: { id: '123' },
        extensions: {
          someOtherExtension: true,
        },
      };

      expect(getGraphQLRequestPayload(JSON.stringify(requestBody))).toBeUndefined();
    });

    test('should return undefined for persisted operation with incomplete persistedQuery object', () => {
      const requestBody = {
        operationName: 'GetUser',
        variables: { id: '123' },
        extensions: {
          persistedQuery: {},
        },
      };

      expect(getGraphQLRequestPayload(JSON.stringify(requestBody))).toBeUndefined();
    });

    test('should return undefined for persisted operation missing sha256Hash', () => {
      const requestBody = {
        operationName: 'GetUser',
        extensions: {
          persistedQuery: {
            version: 1,
          },
        },
      };

      expect(getGraphQLRequestPayload(JSON.stringify(requestBody))).toBeUndefined();
    });

    test('should return undefined for persisted operation missing version', () => {
      const requestBody = {
        operationName: 'GetUser',
        extensions: {
          persistedQuery: {
            sha256Hash: 'abc123',
          },
        },
      };

      expect(getGraphQLRequestPayload(JSON.stringify(requestBody))).toBeUndefined();
    });

    test('should return undefined for invalid JSON', () => {
      expect(getGraphQLRequestPayload('not valid json {')).toBeUndefined();
    });
  });

  describe('getRequestPayloadXhrOrFetch', () => {
    test('should parse xhr payload', () => {
      const hint: XhrHint = {
        xhr: new XMLHttpRequest(),
        input: JSON.stringify({ key: 'value' }),
        startTimestamp: Date.now(),
        endTimestamp: Date.now() + 1000,
      };

      const result = getRequestPayloadXhrOrFetch(hint);
      expect(result).toEqual(JSON.stringify({ key: 'value' }));
    });
    test('should skip non-string bodies', () => {
      const hint: FetchHint = {
        input: ['http://example.com/test', { method: 'POST', body: new URLSearchParams({ query: '{ a }' }) }],
        startTimestamp: Date.now(),
      };

      expect(getRequestPayloadXhrOrFetch(hint)).toBeUndefined();
    });
    test('should parse fetch payload', () => {
      const hint: FetchHint = {
        input: [
          'http://example.com/test',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ key: 'value' }),
          },
        ],
        response: new Response(JSON.stringify({ key: 'value' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
          },
        }),
        startTimestamp: Date.now(),
        endTimestamp: Date.now() + 1000,
      };

      const result = getRequestPayloadXhrOrFetch(hint);
      expect(result).toEqual(JSON.stringify({ key: 'value' }));
    });
    test('should return undefined if no body is in the response', () => {
      const hint: FetchHint = {
        input: [
          'http://example.com/test',
          {
            method: 'GET',
          },
        ],
        response: new Response(null, {
          status: 200,
        }),
        startTimestamp: Date.now(),
        endTimestamp: Date.now() + 1000,
      };

      const result = getRequestPayloadXhrOrFetch(hint);
      expect(result).toBeUndefined();
    });
  });

  describe('_getGraphQLOperation', () => {
    test('should format standard GraphQL query with operation name', () => {
      const requestBody = {
        query: 'query GetUser { user { id } }',
        operationName: 'GetUser',
      };

      expect(_getGraphQLOperation(requestBody)).toBe('query GetUser');
    });

    test('should format standard GraphQL mutation with operation name', () => {
      const requestBody = {
        query: 'mutation CreateUser($input: UserInput!) { createUser(input: $input) { id } }',
        operationName: 'CreateUser',
      };

      expect(_getGraphQLOperation(requestBody)).toBe('mutation CreateUser');
    });

    test('should format standard GraphQL subscription with operation name', () => {
      const requestBody = {
        query: 'subscription OnUserCreated { userCreated { id } }',
        operationName: 'OnUserCreated',
      };

      expect(_getGraphQLOperation(requestBody)).toBe('subscription OnUserCreated');
    });

    test('should format standard GraphQL query without operation name', () => {
      const requestBody = {
        query: 'query { users { id } }',
      };

      expect(_getGraphQLOperation(requestBody)).toBe('query');
    });

    test('should use query operation name when provided in request body', () => {
      const requestBody = {
        query: 'query { users { id } }',
        operationName: 'GetAllUsers',
      };

      expect(_getGraphQLOperation(requestBody)).toBe('query GetAllUsers');
    });

    test('should format persisted operation request', () => {
      const requestBody = {
        operationName: 'GetUser',
        variables: { id: '123' },
        extensions: {
          persistedQuery: {
            version: 1,
            sha256Hash: 'abc123def456',
          },
        },
      };

      expect(_getGraphQLOperation(requestBody)).toBe('persisted GetUser');
    });

    test('should handle persisted operation with additional extensions', () => {
      const requestBody = {
        operationName: 'GetUser',
        extensions: {
          persistedQuery: {
            version: 1,
            sha256Hash: 'abc123def456',
          },
          tracing: true,
          customExtension: 'value',
        },
      };

      expect(_getGraphQLOperation(requestBody)).toBe('persisted GetUser');
    });

    test('should return "unknown" for unrecognized request format', () => {
      const requestBody = {
        variables: { id: '123' },
      };

      // This shouldn't happen in practice since getGraphQLRequestPayload filters,
      // but test the fallback behavior
      expect(_getGraphQLOperation(requestBody as any)).toBe('unknown');
    });
  });

  describe('beforeOutgoingRequestSpan handler', () => {
    function setupHandler(
      endpoints: Array<string | RegExp>,
      graphQLDocument = true,
      traceLifecycle: 'static' | 'stream' = 'static',
    ): (span: SentrySpan, hint: FetchHint | XhrHint) => void {
      let capturedListener: ((span: SentrySpan, hint: FetchHint | XhrHint) => void) | undefined;
      const mockClient = {
        on: (eventName: string, cb: (span: SentrySpan, hint: FetchHint | XhrHint) => void) => {
          if (eventName === 'beforeOutgoingRequestSpan') {
            capturedListener = cb;
          }
        },
        getOptions: () => ({ traceLifecycle }),
        getDataCollectionOptions: () => ({ graphQL: { document: graphQLDocument, variables: true } }),
      } as unknown as Client;

      const integration = graphqlClientIntegration({ endpoints });
      integration.setup?.(mockClient);

      if (!capturedListener) {
        throw new Error('beforeOutgoingRequestSpan listener was not registered');
      }
      return capturedListener;
    }

    function makeFetchHint(url: string, body: unknown): FetchHint {
      return {
        input: [url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }],
        response: new Response(null, { status: 200 }),
        startTimestamp: Date.now(),
        endTimestamp: Date.now() + 1,
      };
    }

    const requestBody = {
      query: 'query GetHello { hello }',
      operationName: 'GetHello',
      variables: {},
      extensions: {},
    };

    test('enriches http.client span for absolute URLs', () => {
      const handler = setupHandler([/\/graphql$/]);
      const span = new SentrySpan({
        name: 'POST http://localhost:4000/graphql',
        op: 'http.client',
        attributes: {
          'http.method': 'POST',
          [URL_FULL]: 'http://localhost:4000/graphql',
          url: 'http://localhost:4000/graphql',
        },
      });

      handler(span, makeFetchHint('http://localhost:4000/graphql', requestBody));

      const json = spanToJSON(span);
      expect(json.name).toBe('POST http://localhost:4000/graphql (query GetHello)');
      expect(json.attributes['graphql.document']).toBe(requestBody.query);
      expect(json.attributes['graphql.operation.name']).toBe('GetHello');
      expect(json.attributes['graphql.operation.type']).toBe('query');
    });

    test('keeps the low-cardinality span name with span streaming enabled', () => {
      const handler = setupHandler([/\/graphql$/], true, 'stream');
      const span = new SentrySpan({
        name: 'POST localhost:4000',
        op: 'http.client',
        attributes: {
          'http.method': 'POST',
          [URL_FULL]: 'http://localhost:4000/graphql',
        },
      });

      handler(span, makeFetchHint('http://localhost:4000/graphql', requestBody));

      const json = spanToJSON(span);
      expect(json.name).toBe('POST localhost:4000');
      expect(json.attributes['graphql.document']).toBe(requestBody.query);
      expect(json.attributes['graphql.operation.name']).toBe('GetHello');
      expect(json.attributes['graphql.operation.type']).toBe('query');
    });

    test('records the operation on a persisted request, which has no query document', () => {
      const handler = setupHandler([/\/graphql$/], true, 'stream');
      const span = new SentrySpan({
        name: 'POST localhost:4000',
        op: 'http.client',
        attributes: {
          'http.method': 'POST',
          [URL_FULL]: 'http://localhost:4000/graphql',
        },
      });

      handler(
        span,
        makeFetchHint('http://localhost:4000/graphql', {
          operationName: 'GetUser',
          variables: { id: '123' },
          extensions: { persistedQuery: { version: 1, sha256Hash: 'abc123' } },
        }),
      );

      const json = spanToJSON(span);
      expect(json.attributes['graphql.operation.name']).toBe('GetUser');
      expect(json.attributes['graphql.operation.type']).toBeUndefined();
    });

    test('enriches http.client span when only url.full is present', () => {
      const handler = setupHandler([/\/graphql$/]);
      const span = new SentrySpan({
        name: 'POST http://localhost:4000/graphql',
        op: 'http.client',
        attributes: {
          'http.method': 'POST',
          [URL_FULL]: 'http://localhost:4000/graphql',
        },
      });

      handler(span, makeFetchHint('http://localhost:4000/graphql', requestBody));

      const json = spanToJSON(span);
      expect(json.name).toBe('POST http://localhost:4000/graphql (query GetHello)');
      expect(json.attributes['graphql.document']).toBe(requestBody.query);
    });

    test('enriches http.client span for relative URLs', () => {
      const handler = setupHandler([/\/graphql$/]);
      const span = new SentrySpan({
        name: 'POST /graphql',
        op: 'http.client',
        attributes: {
          'http.method': 'POST',
          [URL_FULL]: '/graphql',
        },
      });

      handler(span, makeFetchHint('/graphql', requestBody));

      const json = spanToJSON(span);
      expect(json.name).toBe('POST /graphql (query GetHello)');
      expect(json.attributes['graphql.document']).toBe(requestBody.query);
    });

    test('does nothing when no URL attribute is present', () => {
      const handler = setupHandler([/\/graphql$/]);
      const span = new SentrySpan({
        name: 'POST',
        op: 'http.client',
        attributes: {
          'http.method': 'POST',
        },
      });

      handler(span, makeFetchHint('/graphql', requestBody));

      const json = spanToJSON(span);
      expect(json.name).toBe('POST');
      expect(json.attributes['graphql.document']).toBeUndefined();
    });

    test('does nothing when span op is not http.client', () => {
      const handler = setupHandler([/\/graphql$/]);
      const span = new SentrySpan({
        name: 'custom span',
        op: 'custom',
        attributes: {
          'http.method': 'POST',
          url: '/graphql',
        },
      });

      handler(span, makeFetchHint('/graphql', requestBody));

      const json = spanToJSON(span);
      expect(json.name).toBe('custom span');
      expect(json.attributes['graphql.document']).toBeUndefined();
    });

    test('omits graphql.document when dataCollection.graphQL.document is false', () => {
      const handler = setupHandler([/\/graphql$/], false);
      const span = new SentrySpan({
        name: 'POST http://localhost:4000/graphql',
        op: 'http.client',
        attributes: {
          'http.method': 'POST',
          [URL_FULL]: 'http://localhost:4000/graphql',
          url: 'http://localhost:4000/graphql',
        },
      });

      handler(span, makeFetchHint('http://localhost:4000/graphql', requestBody));

      const json = spanToJSON(span);
      // The span is still renamed with the operation, but the document is not attached.
      expect(json.name).toBe('POST http://localhost:4000/graphql (query GetHello)');
      expect(json.attributes['graphql.document']).toBeUndefined();
    });
  });
});
