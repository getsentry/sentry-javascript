import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callFrameToStackFrame, watchdogTimer } from '../../../src/utils/anr';
import { UNKNOWN_FUNCTION } from '../../../src/utils/stacktrace';

describe('watchdogTimer', () => {
  const pollInterval = 50;
  const anrThreshold = 200;

  let elapsedMs: number;
  const createTimer = () => ({
    getTimeMs: () => elapsedMs,
    reset: () => {
      elapsedMs = 0;
    },
  });

  beforeEach(() => {
    vi.useFakeTimers();
    elapsedMs = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls the callback once the time since the last poll exceeds pollInterval + anrThreshold', () => {
    const callback = vi.fn();
    watchdogTimer(createTimer, pollInterval, anrThreshold, callback);

    elapsedMs = pollInterval + anrThreshold;
    vi.advanceTimersByTime(20);
    expect(callback).not.toHaveBeenCalled();

    elapsedMs = pollInterval + anrThreshold + 1;
    vi.advanceTimersByTime(20);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('does not call the callback again while the same block continues', () => {
    const callback = vi.fn();
    watchdogTimer(createTimer, pollInterval, anrThreshold, callback);

    elapsedMs = 1000;
    vi.advanceTimersByTime(200);

    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('calls the callback again for a new block after a poll', () => {
    const callback = vi.fn();
    const watchdog = watchdogTimer(createTimer, pollInterval, anrThreshold, callback);

    elapsedMs = 1000;
    vi.advanceTimersByTime(20);
    watchdog.poll();
    vi.advanceTimersByTime(20);
    elapsedMs = 1000;
    vi.advanceTimersByTime(20);

    expect(callback).toHaveBeenCalledTimes(2);
  });

  it('does not call the callback while disabled', () => {
    const callback = vi.fn();
    const watchdog = watchdogTimer(createTimer, pollInterval, anrThreshold, callback);

    watchdog.enabled(false);
    elapsedMs = 1000;
    vi.advanceTimersByTime(20);

    expect(callback).not.toHaveBeenCalled();
  });

  it('does not call the callback when re-enabled during a block that began while disabled', () => {
    const callback = vi.fn();
    const watchdog = watchdogTimer(createTimer, pollInterval, anrThreshold, callback);

    watchdog.enabled(false);
    elapsedMs = 1000;
    vi.advanceTimersByTime(20);
    watchdog.enabled(true);
    vi.advanceTimersByTime(20);

    expect(callback).not.toHaveBeenCalled();
  });

  it('calls the callback for a new block after it is re-enabled', () => {
    const callback = vi.fn();
    const watchdog = watchdogTimer(createTimer, pollInterval, anrThreshold, callback);

    watchdog.enabled(false);
    watchdog.enabled(true);
    elapsedMs = 1000;
    vi.advanceTimersByTime(20);

    expect(callback).toHaveBeenCalledTimes(1);
  });
});

describe('callFrameToStackFrame', () => {
  const getModuleFromFilename = (filename: string | undefined) =>
    filename ? filename.replace(/^.*\//, '').replace(/\.js$/, '') : undefined;

  it('converts a call frame to a 1-based stack frame and strips the file:// prefix', () => {
    const frame = {
      functionName: 'handleRequest',
      location: { scriptId: '42', lineNumber: 9, columnNumber: 14 },
      url: 'file:///app/server/routes.js',
    };

    const result = callFrameToStackFrame(frame, frame.url, getModuleFromFilename);

    expect(result).toEqual({
      filename: '/app/server/routes.js',
      module: 'routes',
      function: 'handleRequest',
      lineno: 10,
      colno: 15,
      in_app: true,
    });
  });

  it('uses the url argument rather than frame.url', () => {
    const frame = {
      functionName: 'handleRequest',
      location: { scriptId: '42', lineNumber: 9, columnNumber: 14 },
      url: 'file:///app/server/routes.js',
    };

    const result = callFrameToStackFrame(frame, '/app/build/routes.js', getModuleFromFilename);

    expect(result.filename).toBe('/app/build/routes.js');
  });

  it('marks frames from node_modules as not in_app', () => {
    const frame = {
      functionName: 'Layer.handle',
      location: { scriptId: '7', lineNumber: 94, columnNumber: 4 },
      url: 'file:///app/node_modules/express/lib/router/layer.js',
    };

    const result = callFrameToStackFrame(frame, frame.url, getModuleFromFilename);

    expect(result.in_app).toBe(false);
  });

  it('uses UNKNOWN_FUNCTION for anonymous functions', () => {
    const frame = {
      functionName: '',
      location: { scriptId: '42', lineNumber: 9, columnNumber: 14 },
      url: 'file:///app/server/routes.js',
    };

    const result = callFrameToStackFrame(frame, frame.url, getModuleFromFilename);

    expect(result.function).toBe(UNKNOWN_FUNCTION);
  });

  it('leaves filename, module, colno and in_app undefined when url and column are missing', () => {
    const getModule = vi.fn(getModuleFromFilename);
    const frame = {
      functionName: 'handleRequest',
      location: { scriptId: '42', lineNumber: 9 },
      url: '',
    };

    const result = callFrameToStackFrame(frame, undefined, getModule);

    expect(result).toEqual({
      filename: undefined,
      module: undefined,
      function: 'handleRequest',
      lineno: 10,
      colno: undefined,
      in_app: undefined,
    });
    expect(getModule).toHaveBeenCalledWith(undefined);
  });

  it('converts line 0 and column 0 to line 1 and column 1', () => {
    const frame = {
      functionName: 'handleRequest',
      location: { scriptId: '42', lineNumber: 0, columnNumber: 0 },
      url: 'file:///app/server/routes.js',
    };

    const result = callFrameToStackFrame(frame, frame.url, getModuleFromFilename);

    expect(result.lineno).toBe(1);
    expect(result.colno).toBe(1);
  });
});
