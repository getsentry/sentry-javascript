import { defineHandler } from 'nitro';

export default defineHandler(() => {
  return { message: 'Cron job executed successfully' };
});
