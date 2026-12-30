import { useDatabase } from 'nitro/database';
import { defineHandler } from 'nitro/h3';

export default defineHandler(() => useDatabase().prepare('SELECT 1 AS value').get());
