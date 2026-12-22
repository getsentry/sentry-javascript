import { defineEventHandler } from '#imports';

export default defineEventHandler(() => $fetch<string>('/account/settings'));
