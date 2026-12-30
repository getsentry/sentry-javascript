import { defineHandler } from 'void';

export const prerender = false;

export const loader = defineHandler(c => c.redirect(c.req.query('to') ?? '/unsaved'));
