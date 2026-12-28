import { describe, expect, it } from 'vitest';
import { getProxyRuleRoute } from '../../../src/integrations/nitro/utils';

describe('getProxyRuleRoute', () => {
  // The route rules of the app, as Nitro's runtime config has them.
  const ruleTable = {
    '/api/nested/**': { proxy: { to: 'https://backend.example.com/**' } },
    '/api/nested/health': { proxy: { to: 'https://status.example.com/health' } },
    '/api/nested/docs': { headers: { 'cache-control': 'max-age=60' } },
    '/api/nested/old': { redirect: { to: '/new', status: 307 } },
  };
  const apiProxy = { to: 'https://backend.example.com/**', base: '/api/nested' };

  it.each([
    {
      description: 'the rule for the exact URL when the URL has a slash at the end',
      routeRules: { proxy: { to: 'https://status.example.com/health', base: '/api/nested' } },
      path: '/api/nested/health/',
      expected: '/api/nested/health',
    },
    {
      description: 'the `/**` rule when the rule for the exact URL has no proxy',
      routeRules: { proxy: apiProxy, headers: { 'cache-control': 'max-age=60' } },
      path: '/api/nested/docs',
      expected: '/api/nested/**',
    },
    {
      description: 'no route when a redirect rule answers the request',
      routeRules: { proxy: apiProxy, redirect: { to: '/new', status: 307 } },
      path: '/api/nested/old',
      expected: undefined,
    },
  ])('returns $description', ({ routeRules, path, expected }) => {
    expect(getProxyRuleRoute(routeRules, path, ruleTable)).toBe(expected);
  });
});
