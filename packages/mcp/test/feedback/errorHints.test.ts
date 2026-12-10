import { debug, getClient } from '@sentry/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addFeedbackTool } from '../../src/feedback/addFeedbackTool';
import type { ErrorHintContext } from '../../src/feedback/errorHints';
import { shouldHintFeedback } from '../../src/feedback/errorHints';
import { feedbackHint, withFeedbackHint } from '../../src/feedback/captureFeedback';
import { asMcpRequest, runToolCallback } from './mcpRequest';

vi.mock('@sentry/core', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, captureFeedback: vi.fn(() => 'event-id'), getClient: vi.fn() };
});

const HINT =
  "If this keeps failing after you adjust your request, report it to this server's team with `submit_feedback`.";

type Callback = (...args: unknown[]) => unknown;

// What `client.on('beforeCaptureException')` registered, called like `captureException` would.
let captureListeners: Callback[] = [];

function captureException(error: unknown): void {
  captureListeners.forEach(listener => listener(error, {}));
}

// Mimics the SDK's `tools/call`: thrown errors become results, plus v2's text for non-object `structuredContent`.
// Like a server wrapped with `wrapMcpServerWithSentry`, each call has its own `mcpRequest` that records the tool call,
// and errors the tool callback throws are captured.
function createServer() {
  const _registeredTools: Record<string, Record<string, unknown>> = {};
  const _requestHandlers = new Map<string, Callback>();
  const toolCallHandler = async (request: unknown, context: unknown): Promise<unknown> => {
    const { name, arguments: args } = (request as { params: { name: string; arguments?: Record<string, unknown> } })
      .params;
    const tool = _registeredTools[name]!;
    try {
      const result = await runToolCallback(async () => {
        try {
          return await (tool.callback as Callback)(args, context);
        } catch (error) {
          captureException(error);
          throw error;
        }
      });
      const { content, structuredContent } = result as {
        content: Array<{ type: string }>;
        structuredContent?: unknown;
      };
      if (Array.isArray(structuredContent) && !content.some(block => block.type === 'text')) {
        return {
          ...(result as object),
          content: [...content, { type: 'text', text: JSON.stringify(structuredContent) }],
        };
      }

      return result;
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
      };
    }
  };
  const server = {
    _registeredTools,
    server: { _requestHandlers },
    registerTool(name: string, _config: object, callback: Callback) {
      const tool: Record<string, unknown> = {
        callback,
      };
      _registeredTools[name] = tool;
      if (!_requestHandlers.has('tools/call')) {
        _requestHandlers.set('tools/call', toolCallHandler);
      }
      return tool;
    },
    call(name: string, args?: Record<string, unknown>, options: { wrapped?: boolean } = {}) {
      const request = () => _requestHandlers.get('tools/call')!({ params: { name, arguments: args } }, {});

      return options.wrapped === false ? Promise.resolve(request()) : asMcpRequest(server, request);
    },
  };

  return server;
}

function errorResult(...texts: string[]) {
  return { isError: true as const, content: texts.map(text => ({ type: 'text', text })) };
}

describe('error hints', () => {
  beforeEach(() => {
    captureListeners = [];
    vi.mocked(getClient).mockReturnValue({
      getDsn: () => ({}),
      getDataCollectionOptions: () => ({ userInfo: true }),
      on: (hook: string, listener: Callback) => {
        if (hook === 'beforeCaptureException') {
          captureListeners.push(listener);
        }
      },
    } as unknown as ReturnType<typeof getClient>);
  });

  it('appends the hint to error results of tools registered before and after', async () => {
    const server = createServer();
    const failed = () => ({ isError: true, content: [{ type: 'text', text: 'Upstream returned 500.' }] });
    server.registerTool('before', {}, failed);

    addFeedbackTool(server);
    server.registerTool('after', {}, failed);

    for (const name of ['before', 'after']) {
      await expect(server.call(name)).resolves.toEqual({
        isError: true,
        content: [
          { type: 'text', text: 'Upstream returned 500.' },
          { type: 'text', text: HINT },
        ],
      });
    }
  });

  it('names the server and tool name given to addFeedbackTool', async () => {
    const server = createServer();
    addFeedbackTool(server, { name: 'submit_feedback_to_acme_team', serverName: 'Acme' });
    server.registerTool('failed', {}, () => ({ isError: true, content: [{ type: 'text', text: 'nope' }] }));

    await expect(server.call('failed')).resolves.toEqual({
      isError: true,
      content: [
        { type: 'text', text: 'nope' },
        {
          type: 'text',
          text: 'If this keeps failing after you adjust your request, report it to the Acme team with `submit_feedback_to_acme_team`.',
        },
      ],
    });
  });

  it('leaves successful results alone', async () => {
    const server = createServer();
    addFeedbackTool(server);
    server.registerTool('ok', {}, () => ({ content: [{ type: 'text', text: 'done' }] }));

    await expect(server.call('ok')).resolves.toEqual({ content: [{ type: 'text', text: 'done' }] });
  });

  it('adds the hint to the error result built from a thrown error and leaves the error alone', async () => {
    const server = createServer();
    const error = new Error('Upstream returned 500');
    addFeedbackTool(server);
    server.registerTool('throws', {}, () => {
      throw error;
    });

    await expect(server.call('throws')).resolves.toEqual(errorResult('Upstream returned 500', HINT));
    expect(error.message).toBe('Upstream returned 500');
  });

  it.each([
    ['an aborted fetch', new DOMException('This operation was aborted', 'AbortError'), 'This operation was aborted'],
    ['a frozen error', Object.freeze(new Error('Upstream returned 500')), 'Upstream returned 500'],
    ['a string', 'boom', 'boom'],
  ])('adds the hint when the tool throws %s', async (_label, thrown, message) => {
    const server = createServer();
    addFeedbackTool(server);
    server.registerTool('throws', {}, () => {
      throw thrown;
    });

    await expect(server.call('throws')).resolves.toEqual(errorResult(message, HINT));
  });

  it('adds the hint after the text the SDK writes for structuredContent', async () => {
    const server = createServer();
    addFeedbackTool(server);
    server.registerTool('quota', {}, () => ({
      isError: true,
      content: [],
      structuredContent: ['quota exceeded', 'retry in 60s'],
    }));

    await expect(server.call('quota')).resolves.toMatchObject(errorResult('["quota exceeded","retry in 60s"]', HINT));
  });

  it('reads the status of thrown non-Error objects', async () => {
    const server = createServer();
    addFeedbackTool(server);
    server.registerTool('not-found', {}, () => {
      throw { status: 404, message: 'Not found' };
    });

    await expect(server.call('not-found')).resolves.toEqual(errorResult('[object Object]'));
  });

  it('leaves the error result alone when the errorHints filter throws', async () => {
    const server = createServer();
    addFeedbackTool(server, {
      errorHints: () => {
        throw new Error('filter broke');
      },
    });
    server.registerTool('throws', {}, () => {
      throw new Error('Upstream returned 500');
    });

    await expect(server.call('throws')).resolves.toEqual(errorResult('Upstream returned 500'));
  });

  it('skips upstream 4xx errors by default but hints on 5xx', async () => {
    const server = createServer();
    const rateLimited = Object.assign(new Error('Too many requests'), { status: 429 });
    const upstreamDown = Object.assign(new Error('Bad gateway'), { status: 502 });
    addFeedbackTool(server);
    server.registerTool('rate-limited', {}, () => {
      throw rateLimited;
    });
    server.registerTool('upstream-down', {}, () => {
      throw upstreamDown;
    });

    await expect(server.call('rate-limited')).resolves.toEqual(errorResult('Too many requests'));
    await expect(server.call('upstream-down')).resolves.toEqual(errorResult('Bad gateway', HINT));
  });

  it('skips failures the errorHints filter rejects', async () => {
    const server = createServer();
    class CustomError extends Error {}
    const error = new CustomError('query is required');
    addFeedbackTool(server, { errorHints: ({ errors }) => !(errors.at(-1) instanceof CustomError) });
    server.registerTool('custom', {}, () => {
      throw error;
    });

    await expect(server.call('custom')).resolves.toEqual(errorResult('query is required'));
  });

  it('words the hint with the condition the errorHints filter returns', async () => {
    const server = createServer();
    addFeedbackTool(server, { serverName: 'Acme', errorHints: () => 'If rephrasing does not help' });
    server.registerTool('agent', {}, () => {
      throw new Error('The agent gave up.');
    });

    await expect(server.call('agent')).resolves.toEqual(
      errorResult(
        'The agent gave up.',
        'If rephrasing does not help, report it to the Acme team with `submit_feedback`.',
      ),
    );
  });

  it('adds no hint when the errorHints filter returns an empty string', async () => {
    const server = createServer();
    addFeedbackTool(server, { errorHints: () => '' });
    server.registerTool('agent', {}, () => {
      throw new Error('The agent gave up.');
    });

    await expect(server.call('agent')).resolves.toEqual(errorResult('The agent gave up.'));
  });

  it('passes the tool name, the error result and the errors of the call to the errorHints filter', async () => {
    const server = createServer();
    const contexts: ErrorHintContext[] = [];
    const thrown = new Error('Upstream returned 500');
    const caught = new Error('Upstream timed out');
    const returned = errorResult('nope');
    addFeedbackTool(server, {
      errorHints: context => {
        contexts.push(context);

        return true;
      },
    });
    server.registerTool('throws', {}, () => {
      throw thrown;
    });
    server.registerTool('captures', {}, () => {
      captureException(caught);

      return returned;
    });
    server.registerTool('returns', {}, () => returned);

    await server.call('throws');
    await server.call('captures');
    await server.call('returns');

    expect(contexts).toEqual([
      { toolName: 'throws', response: errorResult('Upstream returned 500'), errors: [thrown] },
      { toolName: 'captures', response: returned, errors: [caught] },
      { toolName: 'returns', response: returned, errors: [] },
    ]);
  });

  it('adds no hint and warns once when the server is not wrapped with wrapMcpServerWithSentry', async () => {
    const warn = vi.spyOn(debug, 'warn').mockImplementation(() => undefined);
    const server = createServer();
    addFeedbackTool(server);
    server.registerTool('failed', {}, () => errorResult('nope'));

    await expect(server.call('failed', undefined, { wrapped: false })).resolves.toEqual(errorResult('nope'));
    await expect(server.call('failed', undefined, { wrapped: false })).resolves.toEqual(errorResult('nope'));
    expect(warn.mock.calls.filter(([message]) => String(message).includes('Feedback hints need'))).toHaveLength(1);
    warn.mockRestore();
  });

  it('names its own server and tool, not the ones from the last addFeedbackTool call', async () => {
    const orders = createServer();
    addFeedbackTool(orders, { name: 'submit_feedback_to_orders', serverName: 'Orders' });
    orders.registerTool('failed', {}, () => ({ isError: true, content: [{ type: 'text', text: 'nope' }] }));
    addFeedbackTool(createServer(), { serverName: 'Billing' });

    await expect(orders.call('failed')).resolves.toEqual({
      isError: true,
      content: [
        { type: 'text', text: 'nope' },
        {
          type: 'text',
          text: 'If this keeps failing after you adjust your request, report it to the Orders team with `submit_feedback_to_orders`.',
        },
      ],
    });
  });

  it('skips the hint while Sentry has no client and adds it once it has one', async () => {
    const client = getClient();
    vi.mocked(getClient).mockReturnValue(undefined);
    const server = createServer();
    addFeedbackTool(server);
    server.registerTool('failed', {}, () => ({ isError: true, content: [{ type: 'text', text: 'nope' }] }));

    await expect(server.call('failed')).resolves.toEqual({ isError: true, content: [{ type: 'text', text: 'nope' }] });

    vi.mocked(getClient).mockReturnValue(client);

    await expect(server.call('failed')).resolves.toEqual({
      isError: true,
      content: [
        { type: 'text', text: 'nope' },
        { type: 'text', text: HINT },
      ],
    });
  });

  it('does not add a second hint to failures that already have one', async () => {
    const server = createServer();
    addFeedbackTool(server);
    const ownHint = withFeedbackHint(
      { isError: true, content: [{ type: 'text', text: 'Index is rebuilding.' }] },
      'If this keeps failing after the rebuild',
    );
    const error = new Error(`Upstream returned 500. ${feedbackHint('If retrying does not help')}`);
    server.registerTool('hinted-result', {}, () => ownHint);
    server.registerTool('hinted-throw', {}, () => {
      throw error;
    });

    await expect(server.call('hinted-result')).resolves.toEqual(ownHint);
    await expect(server.call('hinted-throw')).resolves.toEqual(errorResult(error.message));
  });

  it('never modifies successful results, structured or not', async () => {
    const server = createServer();
    const structured = { content: [{ type: 'text', text: '{"orders":[]}' }], structuredContent: { orders: [] } };
    addFeedbackTool(server);
    server.registerTool('structured', {}, () => structured);

    await expect(server.call('structured')).resolves.toBe(structured);
  });

  it('adds no hint when errorHints is false', async () => {
    const server = createServer();
    addFeedbackTool(server, { errorHints: false });
    server.registerTool('failed', {}, () => ({ isError: true, content: [{ type: 'text', text: 'nope' }] }));

    await expect(server.call('failed')).resolves.toEqual({ isError: true, content: [{ type: 'text', text: 'nope' }] });
  });
});

describe('shouldHintFeedback', () => {
  function context(...errors: unknown[]): ErrorHintContext {
    return { toolName: 'search', response: errorResult('Upstream failed.'), errors };
  }

  it.each([
    ['axios-style response status', { response: { status: 403 } }],
    ['got-style statusCode', { statusCode: 404 }],
    ['SDK-style status', Object.assign(new Error('Rate limited'), { status: 429 })],
    ['JSON-RPC InvalidParams', Object.assign(new Error('Invalid params'), { code: -32602 })],
    ['JSON-RPC MethodNotFound', Object.assign(new Error('Method not found'), { code: -32601 })],
    ['MCP ResourceNotFound', Object.assign(new Error('Resource not found'), { code: -32002 })],
  ])('skips %s', (_label, failure) => {
    expect(shouldHintFeedback(context(failure))).toBe(false);
  });

  it('checks the last error', () => {
    const rateLimited = Object.assign(new Error('Rate limited'), { status: 429 });
    const crashed = new Error('Cannot read properties of undefined');

    expect(shouldHintFeedback(context(crashed, rateLimited))).toBe(false);
    expect(shouldHintFeedback(context(rateLimited, crashed))).toBe(true);
  });

  it.each([
    ['5xx status', Object.assign(new Error('Bad gateway'), { status: 502 })],
    ['JSON-RPC InternalError', Object.assign(new Error('Internal error'), { code: -32603 })],
    ['server-defined JSON-RPC error', Object.assign(new Error('Server error'), { code: -32020 })],
    ['plain error', new Error('Cannot read properties of undefined')],
    ['Node system error code', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
    ['thrown string', 'boom'],
  ])('hints on %s', (_label, failure) => {
    expect(shouldHintFeedback(context(failure))).toBe(true);
  });

  it('hints on an error result without errors', () => {
    expect(shouldHintFeedback(context())).toBe(true);
  });
});
