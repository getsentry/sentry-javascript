import { RunnableLambda } from '@langchain/core/runnables';
import { tool } from '@langchain/core/tools';
import { FakeListChatModel } from '@langchain/core/utils/testing';
import * as Sentry from '@sentry/node';
import { z } from 'zod';

async function run() {
  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const model = new FakeListChatModel({ responses: ['Paris'] });
    const getWeather = tool(async ({ city }) => `Sunny in ${city}`, {
      name: 'get_weather',
      schema: z.object({ city: z.string() }),
    });

    const step = RunnableLambda.from(async (input, config) => {
      const answer = await model.invoke(input, config);
      return getWeather.invoke({ city: answer.content }, config);
    });

    await step.invoke('Which city has the best weather?', { configurable: { thread_id: 'passed_thread' } });
  });
}

run();
