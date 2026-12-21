import * as fs from 'fs';
import * as path from 'path';

/** A cron job, in the shape of the `crons` array of `vercel.json`. */
export type VercelCron = { path: string; schedule: string };

/**
 * Reads the cron jobs of `vercel.json` when the build runs on Vercel.
 */
export function readVercelCrons(rootDir: string): VercelCron[] {
  if (!process.env.VERCEL) {
    return [];
  }

  try {
    const vercelJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8')) as { crons?: unknown };
    return Array.isArray(vercelJson.crons) ? vercelJson.crons : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      // oxlint-disable-next-line sdk/no-unsandboxed-console -- build-time plugin output
      console.warn('[Sentry] Could not read the cron jobs of vercel.json. Vercel Cron Jobs are not monitored.', error);
    }
    return [];
  }
}

/**
 * Same as `readVercelCrons`, as JSON. The SDKs inject the result into the server bundle as
 * `globalThis._sentryVercelCronsConfig`, where `vercelCronsIntegration` reads it.
 *
 * @returns the JSON of the `crons` array, or `undefined` when there are no cron jobs to monitor.
 */
export function readVercelCronsJson(rootDir: string): string | undefined {
  const crons = readVercelCrons(rootDir);
  return crons.length ? JSON.stringify(crons) : undefined;
}
