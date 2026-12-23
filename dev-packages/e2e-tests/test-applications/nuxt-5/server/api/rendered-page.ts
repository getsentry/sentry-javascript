import { defineHandler } from 'nitro';

export default defineHandler(() => $fetch<string>('/account/settings'));
