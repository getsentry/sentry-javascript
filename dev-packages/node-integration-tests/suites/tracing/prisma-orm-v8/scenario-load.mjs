import { strict as assert } from 'node:assert';
import '@prisma/orm-postgres/runtime';

assert.equal(
  globalThis.__SENTRY_ORCHESTRION__.runtime.includes('@prisma/orm-family-sql'),
  Boolean(process.env.ADD_PRISMA_AFTER_INIT),
);
