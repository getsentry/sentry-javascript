import { describe, expect, it } from 'vitest';
import { makeSession } from '../../../src/session';
import type { SessionAggregates } from '../../../src/types/session';
import { addAutoIpAddressToSession } from '../../../src/utils/ipAddress';

describe('addAutoIpAddressToSession', () => {
  describe('session', () => {
    it('sets ipAddress to {{auto}} when it is undefined', () => {
      const session = makeSession();

      addAutoIpAddressToSession(session);

      expect(session.ipAddress).toBe('{{auto}}');
    });

    it.each([
      ['null', null],
      ['an address', '203.0.113.42'],
    ])('keeps ipAddress when it is %s', (_, ipAddress) => {
      const session = makeSession();
      session.ipAddress = ipAddress as string;

      addAutoIpAddressToSession(session);

      expect(session.ipAddress).toBe(ipAddress);
    });
  });

  describe('session aggregates', () => {
    it('adds attrs with ip_address {{auto}} when attrs is missing', () => {
      const aggregates: SessionAggregates = { aggregates: [] };

      addAutoIpAddressToSession(aggregates);

      expect(aggregates.attrs).toEqual({ ip_address: '{{auto}}' });
    });

    it('keeps other attrs when it adds ip_address', () => {
      const aggregates: SessionAggregates = {
        attrs: { environment: 'production', release: 'my-app@2.4.1' },
        aggregates: [],
      };

      addAutoIpAddressToSession(aggregates);

      expect(aggregates.attrs).toEqual({
        environment: 'production',
        release: 'my-app@2.4.1',
        ip_address: '{{auto}}',
      });
    });

    it.each([
      ['null', null],
      ['an address', '203.0.113.42'],
    ])('keeps ip_address when it is %s', (_, ipAddress) => {
      const aggregates: SessionAggregates = {
        attrs: { release: 'my-app@2.4.1', ip_address: ipAddress },
        aggregates: [],
      };

      addAutoIpAddressToSession(aggregates);

      expect(aggregates.attrs).toEqual({ release: 'my-app@2.4.1', ip_address: ipAddress });
    });
  });
});
