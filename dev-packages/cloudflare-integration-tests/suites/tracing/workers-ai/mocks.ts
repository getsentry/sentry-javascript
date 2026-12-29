import { simulateReadableStream } from 'ai';

function createSseStream(events: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return simulateReadableStream({
    initialDelayInMs: 0,
    chunkDelayInMs: 0,
    chunks: events.map(event => encoder.encode(`data: ${event}\n\n`)),
  });
}

/**
 * Minimal mock of the Cloudflare Workers AI binding (`env.AI`).
 */
export class MockAi {
  public async run(model: string, inputs: Record<string, unknown>): Promise<unknown> {
    // Simulate processing time
    await new Promise(resolve => setTimeout(resolve, 10));

    if (model === 'error-model') {
      const error = new Error('Model not found');
      (error as unknown as { status: number }).status = 404;
      throw error;
    }

    if (model === 'typesafe/jev') {
      return {
        state: 'Completed',
        result: {
          model: 'jev-1.13.0',
          answers: { is_urgent: { type: 'noul', noul: 0.97 } },
          usage: { input_tokens: 426, output_tokens: 73 },
        },
      };
    }

    // Unwrapped, as in the documented Clef output schema, so this covers the path without `{ state, result }`.
    if (model === '@cf/cloudflare/clef') {
      return {
        model: 'clef',
        answers: { urgent: { type: 'noul', noul: 0.98 } },
        usage: { input_tokens: 412, output_tokens: 1 },
      };
    }

    if (model === '@cf/cloudflare/clairic') {
      return {
        model: 'clairic',
        answers: {
          invoice_number: { type: 'text', span: [8, 16], confidence: 1, value: 'INV-2291' },
          total: { type: 'number', confidence: 0.99, value: 1080 },
        },
        truncated: false,
        usage: { state_tokens: 30, schema_tokens: 20, input_tokens: 50, output_tokens: 4, passes: 1 },
      };
    }

    if (model === '@cf/google/gemma-4-26b-a4b-it' && inputs?.stream === true) {
      const encoder = new TextEncoder();
      const events = [
        '{"choices":[{"delta":{"reasoning_content":"The user asks for "},"finish_reason":null}]}',
        '{"choices":[{"delta":{"reasoning_content":"the weather in Busan."},"finish_reason":null}]}',
        // The pause stands in for a long reasoning phase, so time to first chunk must not wait for the tool call.
        'pause',
        '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_weather","arguments":"{\\"city\\":\\"Busan\\"}"}}]},"finish_reason":"tool_calls"}]}',
        '[DONE]',
      ];
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          const event = events.shift();
          if (event === undefined) {
            controller.close();
          } else if (event === 'pause') {
            await new Promise(resolve => setTimeout(resolve, 500));
          } else {
            controller.enqueue(encoder.encode(`data: ${event}\n\n`));
          }
        },
      });
    }

    if (model === '@cf/google/gemma-4-26b-a4b-it') {
      return {
        choices: [
          {
            message: {
              content: null,
              reasoning: 'The user asks for the weather in Busan.',
              tool_calls: [
                { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Busan"}' } },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
      };
    }

    if (inputs?.stream === true) {
      return createSseStream([
        '{"response":"The capital "}',
        '{"response":"of France "}',
        '{"response":"is Paris."}',
        '{"response":"","usage":{"prompt_tokens":12,"completion_tokens":7,"total_tokens":19}}',
        '[DONE]',
      ]);
    }

    return {
      response: 'The capital of France is Paris.',
      usage: {
        prompt_tokens: 12,
        completion_tokens: 7,
        total_tokens: 19,
      },
    };
  }
}
