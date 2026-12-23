import { isNuxtError } from 'nuxt/app';
import { isExpectedHttpError } from '../utils';

export function isIgnoredNuxtError(error: unknown): boolean {
  return isNuxtError(error) && isExpectedHttpError(error);
}
