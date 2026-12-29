import { OpenRouter } from '@openrouter/sdk';
import * as Sentry from '@sentry/node';
import express from 'express';
import { startMockServer } from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  // The top-level `decisions` posts to `/decisions`, `alpha.decisions` to `/api/alpha/decisions`.
  app.post(['/decisions', '/api/alpha/decisions', '/systemone'], (req, res) => {
    res.send({
      id: `dec-${req.path.split('/').pop()}`,
      model: req.body.model,
      answers: {
        sunny: {
          type: 'noul',
          noul: 0.92,
          evidence: [
            {
              text: 'clear sky',
              start: 0,
              end: 9,
              score: 0.8,
              sources: [],
              native_sources: [{ message: 0, block: null }],
            },
          ],
        },
        // A score answer's `legend` returns a criterion that is an image as the image part.
        brightness: {
          type: 'score',
          score: 1,
          legend: { 1: { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } } },
        },
        ...(req.path === '/decisions' && {
          highs: {
            type: 'extract_forecast',
            value: [24, 26],
            p_null: 0.05,
            spell_confidence: 0.9,
            steps: [{ value: 24, p_above: 0.3, p_below: 0.6 }],
          },
        }),
      },
      usage: { input_tokens: 40, output_tokens: 2 },
    });
  });

  return startMockServer(app);
}

async function run() {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new OpenRouter({ apiKey: 'mock-api-key', serverURL: server.url });
    // The SDK sends the media parts of `state` and `questions` as written, so they take the API's snake_case keys.
    const request = {
      state: {
        takenAt: new Date('2026-06-21T08:00:00.000Z'),
        photos: [
          { type: 'text', text: 'The sky over Paris this morning:' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
        ],
      },
      questions: {
        sunny: {
          type: 'noul',
          instructions: [
            { type: 'text', text: 'Is it as sunny as here?' },
            { type: 'image_url', image_url: { url: 'https://example.com/sunny.png' } },
          ],
        },
      },
    };

    // Only the top-level `decisions` takes extract questions.
    await client.decisions.create({
      decisionsV1Request: {
        ...request,
        questions: {
          ...request.questions,
          highs: {
            type: 'extract_forecast',
            criteria: { horizon: 2, interval: 'day', min: -20, max: 50, nullThreshold: 0.5 },
          },
        },
        model: 'openai/gpt-decide',
      },
    });
    // `alpha.decisions` has its own server, so it ignores the client's `serverURL`.
    await client.alpha.decisions.create(
      { decisionsRequest: { ...request, model: 'openai/gpt-decide-alpha' } },
      { serverURL: server.url },
    );
    await client.systemOne.create({ decisionsRequest: { ...request, model: 'openai/gpt-system-one' } });
  });

  server.close();
}

run();
