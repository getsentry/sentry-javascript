import * as SentryCore from '@sentry/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withErrorInstrumentation } from '../../../src/common/utils/wrapperUtils';

describe('withErrorInstrumentation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports the given name, not the name of the function, which a minifier can remove', async () => {
    const captureException = vi.spyOn(SentryCore, 'captureException').mockReturnValue('event-id');
    const error = new Error('failed');
    const wrapped = withErrorInstrumentation(() => {
      throw error;
    }, 'getServerSideProps');

    await expect(wrapped()).rejects.toBe(error);
    expect(captureException).toHaveBeenCalledWith(error, {
      mechanism: { handled: false, type: 'auto.function.nextjs.wrapped', data: { function: 'getServerSideProps' } },
    });
  });

  it('gives the result of the function', async () => {
    const wrapped = withErrorInstrumentation((value: number) => value + 1, 'getStaticProps');

    await expect(wrapped(1)).resolves.toBe(2);
  });
});
