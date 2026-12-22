import { OpenRouter } from '@openrouter/sdk';
import * as Sentry from '@sentry/node';
import express from 'express';
import { startMockServer, streamSseEvents } from '@sentry-internal/node-integration-tests';

const weatherTool = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'Get the current weather for a city',
    parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
  },
};

function chatCompletion(model, message, finishReason, usage) {
  return {
    id: `gen-${model.replace('/', '-')}`,
    object: 'chat.completion',
    created: 1677652288,
    model,
    system_fingerprint: null,
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finishReason }],
    usage: {
      prompt_tokens: 20,
      completion_tokens: 10,
      total_tokens: 30,
      prompt_tokens_details: { cached_tokens: 5, cache_write_tokens: 3 },
      completion_tokens_details: { reasoning_tokens: 4 },
      ...usage,
    },
  };
}

function streamChunk(model, choice, extra = {}) {
  return {
    id: `gen-${model.replace('/', '-')}`,
    object: 'chat.completion.chunk',
    created: 1677652300,
    model,
    choices: [{ index: 0, finish_reason: null, ...choice }],
    ...extra,
  };
}

// The tool call arguments arrive in two fragments, as providers stream them.
function toolCallStream(model) {
  return [
    streamChunk(model, { delta: { role: 'assistant', content: 'Let me check ' } }),
    streamChunk(model, { delta: { content: 'the weather.' } }),
    streamChunk(model, {
      delta: {
        tool_calls: [
          { index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":' } },
        ],
      },
    }),
    streamChunk(model, { delta: { tool_calls: [{ index: 0, function: { arguments: '"Paris"}' } }] } }),
    streamChunk(
      model,
      { delta: {}, finish_reason: 'tool_calls' },
      { usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30, cost: 0.5 } },
    ),
  ];
}

// Audio output streams its transcript next to the audio data, with no `content`.
function audioStream(model) {
  return [
    streamChunk(model, {
      delta: { role: 'assistant', audio: { id: 'audio_1', data: 'UklGRg==', transcript: 'It is ' } },
    }),
    streamChunk(model, { delta: { audio: { data: 'AAAA', transcript: 'sunny in Paris.' } } }),
    streamChunk(model, { delta: {}, finish_reason: 'stop' }),
  ];
}

// With hidden reasoning, a reasoning signature can arrive without any output.
function signatureOnlyStream(model) {
  return [
    streamChunk(model, {
      delta: {
        role: 'assistant',
        reasoning_details: [{ type: 'reasoning.text', text: '', signature: 'c2lnbmF0dXJl' }],
      },
    }),
    streamChunk(model, { delta: {}, finish_reason: 'stop' }),
  ];
}

// OpenRouter reports an error after the stream started as a chunk, not as an HTTP error.
function failingStream(model) {
  return [
    streamChunk(model, { delta: { role: 'assistant', reasoning: 'The user asks about the weather.' } }),
    streamChunk(
      model,
      { delta: {}, finish_reason: 'error' },
      { error: { code: 502, message: 'Provider disconnected' } },
    ),
  ];
}

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/chat/completions', (req, res) => {
    const { model, stream } = req.body;

    if (model === 'error/model') {
      // 404 is not retried by the SDK.
      res.status(404).json({ error: { code: 404, message: 'Model not found' } });
      return;
    }

    if (stream) {
      const events =
        model === 'openai/gpt-stream-error'
          ? failingStream(model)
          : model === 'openai/gpt-audio'
            ? audioStream(model)
            : model === 'openai/gpt-signature'
              ? signatureOnlyStream(model)
              : toolCallStream(model);
      streamSseEvents(res, events, { done: true });
      return;
    }

    if (model === 'openai/gpt-byok') {
      res.send(
        chatCompletion(model, { content: 'Hello with your own key!' }, 'stop', {
          cost: 0.25,
          is_byok: true,
          cost_details: {
            upstream_inference_cost: 0.5,
            upstream_inference_prompt_cost: 0.2,
            upstream_inference_completions_cost: 0.3,
          },
        }),
      );
      return;
    }

    res.send(
      chatCompletion(
        model,
        {
          content: 'Let me check the weather.',
          tool_calls: [
            { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } },
          ],
        },
        'tool_calls',
        { cost: 0.5 },
      ),
    );
  });

  return startMockServer(app);
}

async function run() {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new OpenRouter({ apiKey: 'mock-api-key', serverURL: server.url });

    await client.chat.send({
      chatRequest: {
        model: 'openai/gpt-4o-mini',
        messages: [
          { role: 'system', content: 'You are a helpful assistant.' },
          { role: 'user', content: 'What is the weather in Paris?' },
        ],
        tools: [weatherTool],
        temperature: 0.7,
        maxCompletionTokens: 100,
      },
    });

    await client.chat.send({
      chatRequest: { model: 'openai/gpt-byok', messages: [{ role: 'user', content: 'Hi' }] },
    });

    try {
      await client.chat.send({ chatRequest: { model: 'error/model', messages: [{ role: 'user', content: 'Hi' }] } });
    } catch {
      // expected
    }

    for (const model of ['openai/gpt-stream', 'openai/gpt-stream-error', 'openai/gpt-audio', 'openai/gpt-signature']) {
      const stream = await client.chat.send({
        chatRequest: {
          model,
          messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
          tools: [weatherTool],
          stream: true,
        },
      });
      for await (const _chunk of stream) {
        // drain the stream
      }
    }
  });

  server.close();
}

run();
