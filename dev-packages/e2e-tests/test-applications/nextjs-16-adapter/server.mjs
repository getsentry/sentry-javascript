import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';

const RENDER_SERVER_PORT = 3032;
const UNTRACED_RENDER_SERVER_PORT = 3033;

// Plays the platform: runs the proxy and the render in processes of their own, like functions of their own on
// Vercel, and forwards a request to the render once the proxy lets it continue. This process has no Sentry SDK, so
// only what the proxy hands over reaches the render.
const { appRoutes } = JSON.parse(readFileSync(join(process.cwd(), '.next', 'e2e-adapter-outputs.json'), 'utf8'));

const proxyRunner = fork(join(import.meta.dirname, 'proxy-runner.mjs'));
const renderServer = fork(join(import.meta.dirname, 'render-server.mjs'), [String(RENDER_SERVER_PORT)]);
// Acts like an app that uses Sentry only for errors. `Sentry.init()` runs inside the first request to a render server,
// and only `untraced-isolation.test.ts` uses this one, so that its first request is the cold start.
const untracedRenderServer = fork(
  join(import.meta.dirname, 'render-server.mjs'),
  [String(UNTRACED_RENDER_SERVER_PORT)],
  {
    env: { ...process.env, E2E_TRACING_DISABLED: '1' },
  },
);
const children = [proxyRunner, renderServer, untracedRenderServer];
process.on('exit', () => children.forEach(child => child.kill()));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => process.exit());
}

// Listening only once all children can take requests, as Playwright starts the tests once port 3030 is open.
const childrenReady = Promise.all(children.map(child => new Promise(resolve => child.once('message', resolve))));

let nextId = 0;
const pendingProxyResponses = new Map();

function handleProxyMessage(message) {
  if (message === 'ready') {
    return;
  }
  pendingProxyResponses.get(message.id)?.(message);
  pendingProxyResponses.delete(message.id);
}
proxyRunner.on('message', handleProxyMessage);

function runProxy(method, url, headers, runner = proxyRunner) {
  const id = nextId++;
  return new Promise(resolve => {
    pendingProxyResponses.set(id, resolve);
    runner.send({ id, method, url, headers });
  });
}

// A new process, like a new function instance, so its first request registers `instrumentation.ts`. It keeps running
// until this process exits, so it can still send its spans.
async function startColdProxyRunner() {
  const runner = fork(join(import.meta.dirname, 'proxy-runner.mjs'), { env: { ...process.env, VERCEL: '1' } });
  process.on('exit', () => runner.kill());
  await new Promise(resolve => runner.once('message', resolve));
  runner.on('message', handleProxyMessage);
  return runner;
}
let coldProxyRunner;

const server = createServer(async (req, res) => {
  try {
    if (req.url === '/api/proxy-cold-start') {
      coldProxyRunner = await startColdProxyRunner();
    }
    const runner = req.url.startsWith('/api/proxy-cold-start') ? coldProxyRunner : proxyRunner;
    const proxyResponse = await runProxy(req.method, req.url, req.headers, runner);
    const middlewareNext = proxyResponse.headers['x-middleware-next'] ?? '';
    const { pathname } = new URL(req.url, 'http://localhost');

    if (!middlewareNext || !appRoutes[pathname]) {
      res.writeHead(proxyResponse.status, { 'x-middleware-next': middlewareNext });
      res.end(proxyResponse.body);
      return;
    }

    const renderRequest = httpRequest(
      {
        port: pathname === '/api/untraced-isolation' ? UNTRACED_RENDER_SERVER_PORT : RENDER_SERVER_PORT,
        path: req.url,
        method: req.method,
        headers: getRenderRequestHeaders(req.headers, proxyResponse.headers),
      },
      renderResponse => {
        res.writeHead(renderResponse.statusCode ?? 500, {
          'content-type': renderResponse.headers['content-type'] ?? '',
          'x-middleware-next': middlewareNext,
        });
        renderResponse.pipe(res);
      },
    );
    renderRequest.on('error', error => {
      console.error(error);
      res.writeHead(500);
      res.end();
    });
    renderRequest.end();
  } catch (error) {
    console.error(error);
    res.writeHead(500);
    res.end();
  }
});
childrenReady.then(() => server.listen(3030));

// Applies the request header overrides of the proxy to the request of the render, as the platform does:
// `x-middleware-override-headers` lists every header of the new request, with its value in `x-middleware-request-*`.
function getRenderRequestHeaders(incomingHeaders, proxyResponseHeaders) {
  const overrides = proxyResponseHeaders['x-middleware-override-headers'];
  if (!overrides) {
    return incomingHeaders;
  }
  const headers = {};
  for (const key of overrides.split(',').map(key => key.trim())) {
    const value = proxyResponseHeaders[`x-middleware-request-${key}`];
    if (value !== undefined) {
      headers[key] = value;
    }
  }
  return headers;
}
