import { defineHandler } from 'void';

export const prerender = false;

export const loader = defineHandler(c => ({ id: c.req.param('id') }));
