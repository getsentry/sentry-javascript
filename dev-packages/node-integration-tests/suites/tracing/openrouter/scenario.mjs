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

const responsesTool = {
  type: 'function',
  name: 'get_weather',
  description: 'Get the current weather for a city',
  parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
};

const responsesOutput = [
  {
    type: 'message',
    id: 'msg_1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: 'Let me check the weather.', annotations: [] }],
  },
  {
    type: 'function_call',
    id: 'fc_1',
    call_id: 'call_1',
    name: 'get_weather',
    arguments: '{"city":"Paris"}',
    status: 'completed',
  },
];

function responsesResult(model, fields) {
  return {
    id: `resp-${model.replace('/', '-')}`,
    object: 'response',
    created_at: 1677652288,
    completed_at: 1677652290,
    model,
    status: 'completed',
    output: responsesOutput,
    usage: {
      input_tokens: 12,
      output_tokens: 8,
      total_tokens: 20,
      input_tokens_details: { cached_tokens: 2 },
      output_tokens_details: { reasoning_tokens: 3 },
      cost: 0.2,
    },
    error: null,
    incomplete_details: null,
    instructions: null,
    metadata: {},
    parallel_tool_calls: true,
    frequency_penalty: null,
    presence_penalty: null,
    temperature: null,
    top_p: null,
    tool_choice: 'auto',
    tools: [],
    ...fields,
  };
}

// The text and the tool call stream as deltas; the last event carries the whole response.
function responsesStream(model) {
  const pending = { status: 'in_progress', output: [], usage: null, completed_at: null };
  const event = (type, fields) => ({ type, ...fields });
  return [
    event('response.created', { response: responsesResult(model, pending) }),
    event('response.output_item.added', {
      output_index: 0,
      item: { ...responsesOutput[0], status: 'in_progress', content: [] },
    }),
    event('response.output_text.delta', {
      item_id: 'msg_1',
      output_index: 0,
      content_index: 0,
      delta: 'Let me check the weather.',
      logprobs: [],
    }),
    event('response.output_item.added', {
      output_index: 1,
      item: { ...responsesOutput[1], status: 'in_progress', arguments: '' },
    }),
    event('response.function_call_arguments.delta', { item_id: 'fc_1', output_index: 1, delta: '{"city":"Paris"}' }),
    event('response.completed', { response: responsesResult(model) }),
  ].map((e, index) => ({ ...e, sequence_number: index }));
}

// A provider failure after the stream started ends it with `response.failed`, not with an HTTP error.
function failedResponsesStream(model) {
  const failed = {
    status: 'failed',
    output: [],
    completed_at: null,
    error: { code: 'server_error', message: 'Provider disconnected' },
  };
  return [
    {
      type: 'response.created',
      sequence_number: 0,
      response: responsesResult(model, { status: 'in_progress', output: [], usage: null, completed_at: null }),
    },
    { type: 'response.failed', sequence_number: 1, response: responsesResult(model, failed) },
  ];
}

// An `error` event can end the stream before the last event, after some output arrived.
function erroringResponsesStream(model) {
  return [
    {
      type: 'response.created',
      response: responsesResult(model, { status: 'in_progress', output: [], usage: null, completed_at: null }),
    },
    {
      type: 'response.output_text.delta',
      item_id: 'msg_1',
      output_index: 0,
      content_index: 0,
      delta: 'Let me check',
      logprobs: [],
    },
    {
      type: 'response.reasoning_summary_text.delta',
      item_id: 'rs_1',
      output_index: 3,
      summary_index: 0,
      delta: 'Look it up.',
    },
    { type: 'response.refusal.delta', item_id: 'msg_1', output_index: 0, content_index: 1, delta: ', but I cannot.' },
    // Items may come without an `id`.
    {
      type: 'response.output_item.added',
      output_index: 1,
      item: { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '' },
    },
    { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 1, delta: '{"city":"Paris"}' },
    {
      type: 'response.output_item.added',
      output_index: 2,
      item: { type: 'custom_tool_call', call_id: 'call_2', name: 'run_query', input: '' },
    },
    { type: 'response.custom_tool_call_input.delta', item_id: 'ctc_1', output_index: 2, delta: 'weather Paris' },
    { type: 'error', code: 'server_error', message: 'Provider disconnected', param: null },
  ].map((event, index) => ({ ...event, sequence_number: index }));
}

// A refusal and a call of a tool with `type: 'custom'`, which takes free-form input.
// Reasoning, server tools and generated images are output too, and a tool call can come before the text.
const refusalOutput = [
  { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'The user wants the weather.' }] },
  { type: 'custom_tool_call', id: 'ctc_1', call_id: 'call_2', name: 'run_query', input: 'weather Paris' },
  { type: 'web_search_call', id: 'ws_1', status: 'completed' },
  {
    type: 'openrouter:browser_use',
    id: 'bu_1',
    status: 'completed',
    action: 'screenshot',
    screenshotB64: 'iVBORw0KGgo=',
  },
  { type: 'image_generation_call', id: 'ig_1', status: 'completed', result: 'iVBORw0KGgo=' },
  { type: 'openrouter:image_generation', id: 'ig_2', status: 'failed', error: 'Blocked by the content policy' },
  // An item type the SDK doesn't know yet.
  {
    type: 'future_tool_call',
    id: 'ft_1',
    details: { encrypted_content: 'c2VjcmV0', preview: 'data:image/png;base64,iVBORw0KGgo=', label: 'Paris' },
  },
  { type: 'openrouter:image_generation', id: 'ig_3', status: 'completed', result: 'https://example.com/sunny.png' },
  {
    type: 'message',
    id: 'msg_1',
    role: 'assistant',
    status: 'incomplete',
    content: [{ type: 'refusal', refusal: 'I cannot share the weather.' }],
  },
];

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

  app.post('/responses', (req, res) => {
    const { model, stream } = req.body;
    if (stream) {
      const events =
        model === 'openai/gpt-responses-failed'
          ? failedResponsesStream(model)
          : model === 'openai/gpt-responses-error'
            ? erroringResponsesStream(model)
            : responsesStream(model);
      streamSseEvents(res, events);
      return;
    }
    const truncated = {
      output: refusalOutput,
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
    };
    res.send(responsesResult(model, model === 'openai/gpt-beta-responses' ? truncated : {}));
  });

  app.post('/embeddings', (req, res) => {
    res.send({
      id: 'emb-1',
      object: 'list',
      model: req.body.model,
      data: req.body.input.map((_text, index) => ({ object: 'embedding', index, embedding: [0.1, 0.2, 0.3] })),
      usage: { prompt_tokens: 9, total_tokens: 9, cost: 0.01 },
    });
  });

  app.post('/api/alpha/decisions', (req, res) => {
    res.send({
      id: 'dec-1',
      model: req.body.model,
      answers: {
        sunny: { type: 'noul', noul: 0.92, confidence: 0.9 },
        season: { type: 'choice', choice: 'summer', probabilities: { summer: 0.8, winter: 0.2 } },
      },
      usage: { input_tokens: 40, output_tokens: 2, cost: 0.03 },
    });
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

    const responsesRequest = {
      model: 'openai/gpt-responses',
      instructions: 'You are a helpful assistant.',
      input: 'What is the weather in Paris?',
      tools: [responsesTool],
      maxOutputTokens: 100,
    };
    await client.responses.send({ responsesRequest });
    // A system message in `input` stays in the input messages, next to `instructions`.
    await client.beta.responses.send({
      responsesRequest: {
        ...responsesRequest,
        model: 'openai/gpt-beta-responses',
        input: [
          { role: 'system', content: 'Answer in one sentence.' },
          { role: 'user', content: 'What is the weather in Paris?' },
          { type: 'function_call', callId: 'call_1', name: 'get_weather', arguments: '{"city":"Paris"}' },
          {
            type: 'function_call_output',
            callId: 'call_1',
            output: [
              { type: 'input_text', text: 'Sunny, 25°C' },
              { type: 'input_image', imageUrl: 'data:image/png;base64,iVBORw0KGgo=', detail: 'auto' },
            ],
          },
          {
            type: 'agent_message',
            author: 'planner',
            recipient: 'assistant',
            content: [
              { type: 'input_text', text: 'Check the photo.' },
              { type: 'encrypted_content', encryptedContent: 'c2VjcmV0' },
            ],
          },
          {
            role: 'user',
            content: [
              { type: 'input_text', text: 'And in this photo?' },
              { type: 'input_image', imageUrl: 'data:image/png;base64,iVBORw0KGgo=', detail: 'auto' },
            ],
          },
        ],
      },
    });

    await client.embeddings.generate({
      requestBody: {
        model: 'openai/text-embedding-3-small',
        input: ['Paris is sunny.', 'Berlin is rainy.'],
        dimensions: 3,
        encodingFormat: 'float',
      },
    });
    await client.embeddings.generate({
      requestBody: {
        model: 'openai/multimodal-embedding',
        input: [
          {
            content: [
              { type: 'text', text: 'A sunny day in Paris' },
              { type: 'image_url', imageUrl: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
            ],
          },
        ],
      },
    });

    // `alpha.decisions` has its own server, so it ignores the client's `serverURL`.
    await client.alpha.decisions.create(
      {
        decisionsRequest: {
          model: 'openai/gpt-decide',
          state: 'The forecast for Paris says 25°C and clear skies all week.',
          questions: {
            sunny: { type: 'noul', instructions: 'Will it be sunny in Paris?' },
            season: { type: 'choice', criteria: { summer: 'June to August', winter: 'December to February' } },
          },
        },
      },
      { serverURL: server.url },
    );

    for (const model of ['openai/gpt-responses-stream', 'openai/gpt-responses-failed', 'openai/gpt-responses-error']) {
      const stream = await client.responses.send({ responsesRequest: { ...responsesRequest, model, stream: true } });
      for await (const _event of stream) {
        // drain the stream
      }
    }
  });

  server.close();
}

run();
