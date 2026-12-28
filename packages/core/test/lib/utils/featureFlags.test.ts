import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCurrentScope } from '../../../src/currentScopes';
import { debug } from '../../../src/utils/debug-logger';
import {
  copyFlagsFromScopeToEvent,
  insertFlagToScope,
  insertToFlagBuffer,
  type FeatureFlag,
} from '../../../src/utils/featureFlags';

import * as currentScopeModule from '../../../src/currentScopes';
import type { Event } from '../../../src/types/event';

describe('flags', () => {
  describe('insertFlagToScope()', () => {
    it('adds flags to the current scope context', () => {
      const maxSize = 3;
      insertFlagToScope('feat1', true, maxSize);
      insertFlagToScope('feat2', true, maxSize);
      insertFlagToScope('feat3', true, maxSize);
      insertFlagToScope('feat4', true, maxSize);

      const scope = getCurrentScope();
      expect(scope.getScopeData().contexts.flags?.values).toEqual([
        { flag: 'feat2', result: true },
        { flag: 'feat3', result: true },
        { flag: 'feat4', result: true },
      ]);
    });
  });

  describe('insertToFlagBuffer()', () => {
    const loggerSpy = vi.spyOn(debug, 'error');

    afterEach(() => {
      loggerSpy.mockClear();
    });

    it('maintains ordering and evicts the oldest entry', () => {
      const buffer: FeatureFlag[] = [];
      const maxSize = 3;
      insertToFlagBuffer(buffer, 'feat1', true, maxSize);
      insertToFlagBuffer(buffer, 'feat2', true, maxSize);
      insertToFlagBuffer(buffer, 'feat3', true, maxSize);
      insertToFlagBuffer(buffer, 'feat4', true, maxSize);

      expect(buffer).toEqual([
        { flag: 'feat2', result: true },
        { flag: 'feat3', result: true },
        { flag: 'feat4', result: true },
      ]);
    });

    it('does not duplicate same-name flags and updates order and values', () => {
      const buffer: FeatureFlag[] = [];
      const maxSize = 3;
      insertToFlagBuffer(buffer, 'feat1', true, maxSize);
      insertToFlagBuffer(buffer, 'feat2', true, maxSize);
      insertToFlagBuffer(buffer, 'feat3', true, maxSize);
      insertToFlagBuffer(buffer, 'feat3', false, maxSize);
      insertToFlagBuffer(buffer, 'feat1', false, maxSize);

      expect(buffer).toEqual([
        { flag: 'feat2', result: true },
        { flag: 'feat3', result: false },
        { flag: 'feat1', result: false },
      ]);
    });

    it('does not allocate unnecessary space', () => {
      const buffer: FeatureFlag[] = [];
      const maxSize = 1000;
      insertToFlagBuffer(buffer, 'feat1', true, maxSize);
      insertToFlagBuffer(buffer, 'feat2', true, maxSize);

      expect(buffer).toEqual([
        { flag: 'feat1', result: true },
        { flag: 'feat2', result: true },
      ]);
    });

    it('does not accept non-boolean values', () => {
      const buffer: FeatureFlag[] = [];
      const maxSize = 1000;
      insertToFlagBuffer(buffer, 'feat1', 1, maxSize);
      insertToFlagBuffer(buffer, 'feat2', 'string', maxSize);

      expect(buffer).toEqual([]);
    });

    it('logs error and is a no-op when buffer is larger than maxSize', () => {
      const buffer: FeatureFlag[] = [
        { flag: 'feat1', result: true },
        { flag: 'feat2', result: true },
      ];

      insertToFlagBuffer(buffer, 'feat1', true, 1);
      expect(loggerSpy).toHaveBeenCalledWith(
        expect.stringContaining('[Feature Flags] insertToFlagBuffer called on a buffer larger than maxSize'),
      );
      expect(buffer).toEqual([
        { flag: 'feat1', result: true },
        { flag: 'feat2', result: true },
      ]);

      insertToFlagBuffer(buffer, 'feat1', true, -2);
      expect(loggerSpy).toHaveBeenCalledWith(
        expect.stringContaining('[Feature Flags] insertToFlagBuffer called on a buffer larger than maxSize'),
      );
      expect(buffer).toEqual([
        { flag: 'feat1', result: true },
        { flag: 'feat2', result: true },
      ]);
    });
  });

  describe('copyFlagsFromScopeToEvent()', () => {
    it.each(['transaction', 'replay_event', 'feedback', 'profile'])('does not add flags context to %s events', type => {
      vi.spyOn(currentScopeModule, 'getCurrentScope').mockReturnValue({
        // @ts-expect-error - only returning partial scope data
        getScopeData: () => ({
          contexts: {
            flags: { values: [{ flag: 'feat1', result: true }] },
          },
        }),
      });

      const event = {
        type: type,
        spans: [],
      } as Event;

      const result = copyFlagsFromScopeToEvent(event);

      expect(result).toEqual(event);
      expect(getCurrentScope).not.toHaveBeenCalled();
    });

    it('adds add flags context to error events', () => {
      vi.spyOn(currentScopeModule, 'getCurrentScope').mockReturnValue({
        // @ts-expect-error - only returning partial scope data
        getScopeData: () => ({
          contexts: {
            flags: {
              values: [
                { flag: 'feat1', result: true },
                { flag: 'feat2', result: false },
              ],
            },
          },
        }),
      });

      const event: Event = {
        exception: {
          values: [
            {
              type: 'Error',
              value: 'error message',
            },
          ],
        },
      };

      const result = copyFlagsFromScopeToEvent(event);

      expect(result).toEqual({
        contexts: {
          flags: {
            values: [
              {
                flag: 'feat1',
                result: true,
              },
              {
                flag: 'feat2',
                result: false,
              },
            ],
          },
        },
        exception: {
          values: [
            {
              type: 'Error',
              value: 'error message',
            },
          ],
        },
      });
      expect(getCurrentScope).toHaveBeenCalled();
    });
  });
});
