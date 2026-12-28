import { defineHandler } from 'void';

export const prerender = false;

export const loader = defineHandler(async () => {
  await new Promise(resolve => setTimeout(resolve, 3000));
  return {};
});
