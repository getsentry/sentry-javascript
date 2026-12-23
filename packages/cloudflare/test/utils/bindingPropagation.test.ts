import { describe, expect, it } from 'vitest';
import { createExportRpcPropagationResolver, createRpcPropagationResolver } from '../../src/utils/bindingPropagation';

describe('createRpcPropagationResolver', () => {
  it('propagates to nothing when no options are available', () => {
    const shouldPropagate = createRpcPropagationResolver(undefined);

    expect(shouldPropagate('MY_DO')).toBe(false);
  });

  it('propagates to nothing when the option is unset', () => {
    const shouldPropagate = createRpcPropagationResolver({ rpcTracePropagationBindings: undefined });

    expect(shouldPropagate('MY_DO')).toBe(false);
    expect(shouldPropagate('EXTERNAL')).toBe(false);
  });

  it('propagates to nothing for an empty target list', () => {
    const shouldPropagate = createRpcPropagationResolver({ rpcTracePropagationBindings: [] });

    expect(shouldPropagate('MY_DO')).toBe(false);
  });

  it('propagates only to the targeted binding names', () => {
    const shouldPropagate = createRpcPropagationResolver({ rpcTracePropagationBindings: ['MY_DO', 'EXTERNAL'] });

    expect(shouldPropagate('MY_DO')).toBe(true);
    expect(shouldPropagate('EXTERNAL')).toBe(true);
    expect(shouldPropagate('OTHER')).toBe(false);
  });

  it('matches binding names exactly, never as a substring', () => {
    const shouldPropagate = createRpcPropagationResolver({ rpcTracePropagationBindings: ['DB'] });

    expect(shouldPropagate('DB')).toBe(true);
    expect(shouldPropagate('MY_DB')).toBe(false);
    expect(shouldPropagate('DB_REPLICA')).toBe(false);
  });

  it('supports regular expressions for pattern matching', () => {
    const shouldPropagate = createRpcPropagationResolver({ rpcTracePropagationBindings: [/^SVC_/] });

    expect(shouldPropagate('SVC_ORDERS')).toBe(true);
    expect(shouldPropagate('SVC_USERS')).toBe(true);
    expect(shouldPropagate('ORDERS')).toBe(false);
    expect(shouldPropagate('PREFIXED_SVC_ORDERS')).toBe(false);
  });

  it('matches binding names case-insensitively', () => {
    const shouldPropagate = createRpcPropagationResolver({ rpcTracePropagationBindings: ['my_do', /^svc_/] });

    expect(shouldPropagate('MY_DO')).toBe(true);
    expect(shouldPropagate('SVC_ORDERS')).toBe(true);
    expect(shouldPropagate('OTHER')).toBe(false);
  });

  it('matches consistently across calls for a regular expression with the `g` flag', () => {
    const shouldPropagate = createRpcPropagationResolver({ rpcTracePropagationBindings: [/^SVC_/g] });

    expect(shouldPropagate('SVC_ORDERS')).toBe(true);
    expect(shouldPropagate('SVC_USERS')).toBe(true);
  });

  it('does not propagate to a binding with the name of an export of the Vite plugin', () => {
    const shouldPropagate = createRpcPropagationResolver({ _rpcTracePropagationExports: ['Counter'] });

    expect(shouldPropagate('COUNTER')).toBe(false);
    expect(shouldPropagate('Counter')).toBe(false);
  });
});

describe('createExportRpcPropagationResolver', () => {
  it('propagates to the export names of the Vite plugin, with an exact match', () => {
    const shouldPropagate = createExportRpcPropagationResolver({ _rpcTracePropagationExports: ['Counter'] });

    expect(shouldPropagate('Counter')).toBe(true);
    expect(shouldPropagate('COUNTER')).toBe(false);
    expect(shouldPropagate('CounterArchive')).toBe(false);
  });

  it('propagates to the export names in rpcTracePropagationBindings too', () => {
    const shouldPropagate = createExportRpcPropagationResolver({
      rpcTracePropagationBindings: ['Orders'],
      _rpcTracePropagationExports: ['Counter'],
    });

    expect(shouldPropagate('Orders')).toBe(true);
    expect(shouldPropagate('Counter')).toBe(true);
    expect(shouldPropagate('Session')).toBe(false);
  });
});
