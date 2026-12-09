import '../sentry-init.ts';
import { createAgentRouter } from '@flue/runtime/routing';
import { Hono } from 'hono';
import { Hello } from './agents/hello.ts';
import { Reporter } from './agents/reporter.ts';

const app = new Hono();

app.route('/agents/hello', createAgentRouter(Hello));
app.route('/agents/reporter', createAgentRouter(Reporter));

export default app;
