import { GoogleGenAI } from '@google/genai';
import * as Sentry from '@sentry/node';
import express from 'express';
import { googleGenAiStreamChunks, startMockServer, streamSseEvents } from '@sentry-internal/node-integration-tests';

// With `streamFunctionCallArguments` (Vertex only), one call arrives as fragments across several chunks.
// The client cannot ask for this outside Vertex, so the mock server always streams the call this way.
function startMockGoogleGenAIServer() {
  const app = express();
  app.use(express.json());

  app.post('/v1beta/models/:model\\:streamGenerateContent', (_req, res) => {
    const chunks = googleGenAiStreamChunks({
      parts: [
        {
          functionCall: {
            name: 'controlLight',
            partialArgs: [{ jsonPath: '$.brightness', numberValue: 50 }],
            willContinue: true,
          },
        },
        {
          functionCall: {
            partialArgs: [{ jsonPath: '$.colorTemperature', stringValue: 'wa', willContinue: true }],
            willContinue: true,
          },
        },
        {
          functionCall: {
            partialArgs: [{ jsonPath: '$.colorTemperature', stringValue: 'rm', willContinue: true }],
            willContinue: true,
          },
        },
        { functionCall: { partialArgs: [{ jsonPath: '$.colorTemperature' }], willContinue: true } },
        { functionCall: {} },
      ],
      responseId: 'mock-response-streamed-arguments-id',
      modelVersion: 'gemini-3-pro-preview',
    });
    streamSseEvents(res, chunks);
  });

  return startMockServer(app);
}

async function run() {
  const server = await startMockGoogleGenAIServer();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new GoogleGenAI({
      apiKey: 'mock-api-key',
      httpOptions: { baseUrl: server.url },
    });

    const stream = await client.models.generateContentStream({
      model: 'gemini-3-pro-preview',
      contents: 'Make the lights warm and half as bright.',
      config: {
        tools: [
          {
            functionDeclarations: [
              {
                name: 'controlLight',
                parametersJsonSchema: {
                  type: 'object',
                  properties: { brightness: { type: 'number' }, colorTemperature: { type: 'string' } },
                  required: ['brightness', 'colorTemperature'],
                },
              },
            ],
          },
        ],
      },
    });

    for await (const _ of stream) {
      void _;
    }
  });

  server.close();
}

run();
