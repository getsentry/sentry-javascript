import { readVercelCrons, type VercelCron } from '@sentry/bundler-plugins/core';
import type { NitroOptions } from 'nitropack/types';

/** Returns the cron jobs of `vercel.json` and of the Nitro config when the build runs on Vercel. */
export function collectVercelCrons(rootDir: string, nitroOptions: Pick<NitroOptions, 'vercel'>): VercelCron[] {
  if (!process.env.VERCEL) {
    return [];
  }

  return [...readVercelCrons(rootDir), ...getNitroVercelCrons(nitroOptions)];
}

/** The Vercel preset of Nitro writes these cron jobs to `.vercel/output/config.json`, not to `vercel.json`. */
function getNitroVercelCrons(nitroOptions: Pick<NitroOptions, 'vercel'>): VercelCron[] {
  const crons = nitroOptions.vercel?.config?.crons;
  return Array.isArray(crons) ? crons : [];
}
