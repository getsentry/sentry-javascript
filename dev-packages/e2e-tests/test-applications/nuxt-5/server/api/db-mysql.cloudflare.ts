import { defineHandler } from 'nitro';
import { HTTPError } from 'nitro/h3';

// Replaces `db-mysql.ts` on Cloudflare, see `MYSQL_UNSUPPORTED` in `tests/runtime.ts`.
export default defineHandler(() => {
  throw new HTTPError({ status: 501 });
});
