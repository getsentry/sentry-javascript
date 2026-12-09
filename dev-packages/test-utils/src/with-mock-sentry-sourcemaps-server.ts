#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { startMockSentryServer } from './mock-sentry-server';

// `assertSourceMapUpload` reads the build output from these files.
const STDOUT_FILE = '.tmp_build_stdout';
const STDERR_FILE = '.tmp_build_stderr';

const [command = '', ...args] = process.argv.slice(2);

startMockSentryServer();

const build = spawn(command, args, {
  stdio: ['inherit', fs.openSync(STDOUT_FILE, 'w'), fs.openSync(STDERR_FILE, 'w')],
});

build.on('close', code => {
  if (code !== 0) {
    process.stdout.write(fs.readFileSync(STDOUT_FILE));
    process.stderr.write(fs.readFileSync(STDERR_FILE));
  }

  process.exit(code ?? 1);
});
