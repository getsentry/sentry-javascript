import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createMock = vi.fn();
const uploadSourceMapsMock = vi.fn();
const finalizeMock = vi.fn();
const proposeVersionMock = vi.fn(() => ({ version: '0.1.2.3.4' }));

const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

// The createRelease script requires the Sentry CLI, which we need to mock so we
// hook require to do this
async function mock(mockedUri: string, stub: any) {
  const { Module } = await import('module');
  // @ts-expect-error test
  Module._load_original = Module._load;
  // @ts-expect-error test
  Module._load = (uri, parent) => {
    if (uri === mockedUri) return stub;
    // @ts-expect-error test
    return Module._load_original(uri, parent);
  };
}

await vi.hoisted(async () =>
  mock('sentry', {
    createSentrySDK: vi.fn().mockImplementation(() => {
      return {
        release: {
          create: createMock,
          finalize: finalizeMock,
          'propose-version': proposeVersionMock,
        },
        sourcemap: {
          upload: uploadSourceMapsMock,
        },
      };
    }),
  }),
);

const { createRelease } = require('../../scripts/createRelease');

beforeEach(() => {
  createMock.mockClear();
  uploadSourceMapsMock.mockClear();
  finalizeMock.mockClear();
  proposeVersionMock.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('createRelease', () => {
  it('should use release param when given', async () => {
    await createRelease({ release: '0.1.2.3', project: 'my-project' }, '~/build/', 'public/build');

    expect(proposeVersionMock).not.toHaveBeenCalled();
    expect(createMock).toHaveBeenCalledWith({ orgVersion: '0.1.2.3', project: 'my-project' });
    expect(uploadSourceMapsMock).toHaveBeenCalledWith({
      directory: 'public/build',
      release: '0.1.2.3',
      urlPrefix: '~/build/',
      noRewrite: undefined,
      noWait: true,
    });
    expect(finalizeMock).toHaveBeenCalledWith({ orgVersion: '0.1.2.3' });
  });

  it('should call `proposeVersion` when release param is not given.', async () => {
    await createRelease({ project: 'my-project' }, '~/build/', 'public/build');

    expect(proposeVersionMock).toHaveBeenCalled();
    expect(createMock).toHaveBeenCalledWith({ orgVersion: '0.1.2.3.4', project: 'my-project' });
    expect(uploadSourceMapsMock).toHaveBeenCalledWith({
      directory: 'public/build',
      release: '0.1.2.3.4',
      urlPrefix: '~/build/',
      noRewrite: undefined,
      noWait: true,
    });
    expect(finalizeMock).toHaveBeenCalledWith({ orgVersion: '0.1.2.3.4' });
  });

  it('should use given buildPath and urlPrefix over the defaults when given.', async () => {
    await createRelease(
      {
        project: 'my-project',
        urlPrefix: '~/build/',
        buildPath: 'public/build',
      },
      '~/build/',
      'public/build',
    );

    expect(proposeVersionMock).toHaveBeenCalled();
    expect(createMock).toHaveBeenCalledWith({ orgVersion: '0.1.2.3.4', project: 'my-project' });
    expect(uploadSourceMapsMock).toHaveBeenCalledWith({
      directory: 'public/build',
      release: '0.1.2.3.4',
      urlPrefix: '~/build/',
      noRewrite: undefined,
      noWait: true,
    });
    expect(finalizeMock).toHaveBeenCalledWith({ orgVersion: '0.1.2.3.4' });
  });

  it('logs an error when uploadSourceMaps fails', async () => {
    uploadSourceMapsMock.mockRejectedValue(new Error('Failed to upload sourcemaps'));

    await createRelease({ project: 'my-project' }, '~/build/', 'public/build');

    expect(uploadSourceMapsMock).toHaveBeenCalledWith({
      directory: 'public/build',
      release: '0.1.2.3.4',
      urlPrefix: '~/build/',
      noRewrite: undefined,
      noWait: true,
    });

    expect(consoleWarnSpy).toHaveBeenCalledWith('[sentry] Failed to upload sourcemaps.');

    expect(finalizeMock).toHaveBeenCalledWith({ orgVersion: '0.1.2.3.4' });
  });

  it('logs an error when finalize fails', async () => {
    finalizeMock.mockRejectedValue(new Error('Failed to finalize release'));

    await createRelease({ project: 'my-project' }, '~/build/', 'public/build');

    expect(consoleWarnSpy).toHaveBeenCalledWith('[sentry] Failed to finalize release.');
  });

  it('falls back to SENTRY_PROJECT for the release project', async () => {
    vi.stubEnv('SENTRY_PROJECT', 'env-project');

    await createRelease({ release: '0.1.2.3' }, '~/build/', 'public/build');

    expect(createMock).toHaveBeenCalledWith({ orgVersion: '0.1.2.3', project: 'env-project' });
  });

  it('fails before creating a release when no project is known', async () => {
    vi.stubEnv('SENTRY_PROJECT', '');

    await expect(createRelease({ release: '0.1.2.3' }, '~/build/', 'public/build')).rejects.toThrow('--project');

    expect(createMock).not.toHaveBeenCalled();
  });
});

// To avoid `--isolatedModules` flag as we're not importing
// anything for these tests.
// oxlint-disable-next-line typescript/no-useless-empty-export
export {};
