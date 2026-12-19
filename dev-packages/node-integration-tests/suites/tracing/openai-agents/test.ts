import { GEN_AI_CONVERSATION_ID, GEN_AI_RESPONSE_ID } from '@sentry/conventions/attributes';
import { afterAll, describe, expect } from 'vitest';
import { supports } from '../../../utils';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

// The OpenAI v7 client requires Node 22.
describe.runIf(supports({ min: 22 })).each(['0.14.3', '~0.23.2'])('OpenAI Agents %s', version => {
  afterAll(() => {
    cleanupChildProcesses();
  });
  const additionalDependencies = { '@openai/agents': version, openai: '7.74.1', zod: '4.6.7' };
  createEsmAndCjsTests(
    __dirname,
    'scenario.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      for (const stream of [false, true]) {
        test(`marks the workflow and agent as failed when the provider rejects the request (stream=${stream})`, async () => {
          const runner = createRunner().withEnv({ AGENT_STREAM: String(stream), PROVIDER_ERROR: 'true' });
          const capture = runner.collectStreamedSpansUntilSegment('main');
          await runner.start().completed();
          const spans = await capture;
          for (const name of ['invoke_workflow Customer service', 'invoke_agent Support']) {
            expect(spans.find(span => span.name === name)?.status).toBe('error');
          }
        });

        test(`traces handoff and handled tool failure (stream=${stream})`, async () => {
          const runner = createRunner().withEnv({ AGENT_STREAM: String(stream) });
          const capture = runner.collectStreamedSpansUntilSegment('main');
          await runner.start().completed();
          const spans = await capture;
          const byName = (name: string) => spans.find(span => span.name === name)!;
          const workflow = byName('invoke_workflow Customer service');
          const support = byName('invoke_agent Support');
          const returns = byName('invoke_agent Returns');
          const check = byName('execute_tool check_order');
          const nested = byName('invoke_workflow Order lookup');
          const orders = byName('invoke_agent Orders');
          const lookup = byName('execute_tool lookup_order');
          const stock = byName('execute_tool lookup_stock');
          const price = byName('execute_tool lookup_price');
          const refund = byName('execute_tool refund_order');
          const chats = spans.filter(span => span.name === 'chat gpt-4.1-mini');
          expect(workflow.parent_span_id).toBe(byName('main').span_id);
          expect(support.parent_span_id).toBe(workflow.span_id);
          expect(returns.parent_span_id).toBe(workflow.span_id);
          const handoff = byName('handoff Support → Returns');
          expect(handoff.parent_span_id).toBe(support.span_id);
          expect(check.parent_span_id).toBe(returns.span_id);
          expect(nested.parent_span_id).toBe(check.span_id);
          expect(orders.parent_span_id).toBe(nested.span_id);
          for (const tool of [lookup, stock, price]) {
            expect(tool.parent_span_id).toBe(orders.span_id);
            expect(tool.attributes[GEN_AI_CONVERSATION_ID]?.value).toBe('refund-1');
          }
          for (const span of [workflow, support, handoff, returns, check, nested, orders, refund, ...chats]) {
            expect(span.attributes[GEN_AI_CONVERSATION_ID]?.value).toBe('refund-1');
          }
          expect(chats).toHaveLength(6);
          expect(chats.filter(span => span.parent_span_id === support.span_id)).toHaveLength(1);
          expect(chats.filter(span => span.parent_span_id === returns.span_id)).toHaveLength(3);
          expect(chats.filter(span => span.parent_span_id === orders.span_id)).toHaveLength(2);
          expect(lookup.status).toBe('error');
          expect(stock.status).toBe('error');
          expect(price.status).toBe('ok');
          expect(refund.parent_span_id).toBe(returns.span_id);
          expect(refund.status).toBe('error');
          expect(byName('INSERT INTO refunds').parent_span_id).toBe(refund.span_id);
        });
      }
    },
    { additionalDependencies },
  );

  createEsmAndCjsTests(
    __dirname,
    'scenario-conversations.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('keeps concurrent conversations separate and respects an explicit Sentry id', async () => {
        const runner = createRunner();
        const capture = runner.collectStreamedSpansUntilSegment('main');
        await runner.start().completed();
        const spans = await capture;
        for (const [name, id] of [
          ['Hosted', 'conv_first'],
          ['Session', 'conv_created'],
          ['Override', 'custom-id'],
          ['Unlinked', undefined],
        ]) {
          const agent = spans.find(span => span.name === `invoke_agent ${name}`)!;
          const workflow = spans.find(span => span.span_id === agent.parent_span_id)!;
          const chats = spans.filter(span => span.parent_span_id === agent.span_id && span.name.startsWith('chat'));
          expect(chats.map(span => span.name)).toContain('chat gpt-4.1-mini');
          if (name === 'Session' || name === 'Override') {
            expect(chats.map(span => span.attributes[GEN_AI_RESPONSE_ID]?.value)).toContain('conv_created');
          }
          for (const span of [workflow, agent, ...chats]) {
            expect(span.attributes[GEN_AI_CONVERSATION_ID]?.value).toBe(id);
          }
        }
      });
    },
    { additionalDependencies },
  );
});
