import { defineHandler } from 'nitro/h3';

// Like the error an API client throws when the upstream API rejects a wrong API key
export default defineHandler(() => {
  throw Object.assign(new Error('Upstream 401 test error'), { status: 401 });
});
