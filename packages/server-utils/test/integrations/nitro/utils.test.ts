import { describe, expect, it } from 'vitest';
import { getProxyRuleRoute } from '../../../src/integrations/nitro/utils';

describe('getProxyRuleRoute', () => {
  const BACKEND = 'https://backend.example.com/**';
  const STATUS = 'https://status.example.com/health';
  const FILES = 'https://files.example.com/list';
  const UPLOAD = 'https://files.example.com/upload';

  // The route rules of the app, as Nitro's runtime config has them. Only `UPLOAD` is the target of just one path.
  const ruleTable = {
    '/api/nested/**': { proxy: { to: BACKEND } },
    '/api/nested/deep/**': { proxy: { to: BACKEND } },
    '/api/alias/**': { proxy: { to: BACKEND } },
    '/api/alias': { proxy: { to: BACKEND } },
    '/api/café/**': { proxy: { to: BACKEND } },
    '/api/health': { proxy: { to: STATUS } },
    '/api/nested/health': { proxy: { to: STATUS } },
    // Nuxt 4 adds a copy of a rule for the payload of its page.
    '/api/:id/files': { proxy: { to: FILES } },
    '/api/:id/files/_payload.json': { proxy: { to: FILES } },
    'POST /api/upload': { proxy: { to: UPLOAD } },
    'PUT /api/upload': { proxy: { to: UPLOAD } },
    '/api/nested/old': { redirect: { to: '/new', status: 307 } },
  };

  it.each([
    {
      description: 'the rule with the proxy target of the request, without the method of its key',
      routeRules: { proxy: { to: UPLOAD } },
      path: '/api/upload',
      expected: '/api/upload',
    },
    {
      description: 'the rule that matches the URL path when the URL has a slash at the end',
      routeRules: { proxy: { to: STATUS } },
      path: '/api/nested/health/',
      expected: '/api/nested/health',
    },
    {
      description: 'the rule that matches the URL path with a parameter',
      routeRules: { proxy: { to: FILES } },
      path: '/api/1234/files',
      expected: '/api/:id/files',
    },
    {
      description: 'the `/**` rule that matches the URL path with a base URL and another letter case',
      routeRules: { proxy: { to: BACKEND } },
      path: '/app/API/Alias/users/1234',
      baseURL: '/app/',
      expected: '/api/alias/**',
    },
    {
      description: 'the rule that matches the decoded URL path',
      routeRules: { proxy: { to: BACKEND } },
      path: '/api/caf%C3%A9/users/1234',
      expected: '/api/café/**',
    },
    {
      description: 'the only rule with the proxy target when the URL path has dot segments',
      routeRules: { proxy: { to: UPLOAD } },
      path: '/api/files/../upload',
      expected: '/api/upload',
    },
    {
      description: 'no route when several rules have the proxy target and the URL path has dot segments',
      routeRules: { proxy: { to: BACKEND } },
      path: '/api/alias/../nested/users/1234',
      expected: undefined,
    },
    {
      description: 'the longest `/**` rule when several rules with the proxy target match the URL path',
      routeRules: { proxy: { to: BACKEND } },
      path: '/api/nested/deep/1234',
      expected: '/api/nested/deep/**',
    },
    {
      description: 'the rule for the exact URL path when a `/**` rule with the proxy target also matches',
      routeRules: { proxy: { to: BACKEND } },
      path: '/api/alias',
      expected: '/api/alias',
    },
    {
      description: 'no route when a redirect rule answers the request',
      routeRules: { proxy: { to: BACKEND }, redirect: { to: '/new', status: 307 } },
      path: '/api/nested/old',
      expected: undefined,
    },
  ])('returns $description', ({ routeRules, path, baseURL, expected }) => {
    const runtimeConfig = { app: { baseURL }, nitro: { routeRules: ruleTable } };

    expect(getProxyRuleRoute(routeRules, path, runtimeConfig)).toBe(expected);
  });
});
