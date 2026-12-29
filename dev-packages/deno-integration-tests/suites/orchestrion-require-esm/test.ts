// <reference lib="deno.ns" />

import { assertEquals } from 'https://deno.land/std@0.212.0/assert/assert_equals.ts';

Deno.test('the runtime hook leaves `require()` of an ES module with imports working', async () => {
  const scenario = new URL('./scenario.mjs', import.meta.url);

  // The package root — where `node_modules` (and thus `@sentry/deno`) resolves
  // for the spawned `deno run`.
  const cwd = new URL('../../', import.meta.url);

  const command = new Deno.Command('deno', {
    args: ['run', '--allow-all', scenario.pathname],
    cwd: cwd.pathname,
    stdout: 'piped',
    stderr: 'piped',
  });

  const { code, stdout, stderr } = await command.output();
  const out = new TextDecoder().decode(stdout);
  const err = new TextDecoder().decode(stderr);

  assertEquals(code, 0, `scenario exited ${code}\nstdout:\n${out}\nstderr:\n${err}`);
  assertEquals(
    out.split('\n').find(line => line.startsWith('SCENARIO')),
    'SCENARIO js=js-loaded mjs=mjs-loaded unmarked=unmarked-loaded',
  );
});
