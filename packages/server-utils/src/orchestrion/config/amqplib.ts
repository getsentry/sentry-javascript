import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

// `amqplib` splits its API across these files:
// - `lib/channel_model.js` (promise API) and `lib/callback_model.js` (callback API) each hold a
//   `class Channel` (publish/consume/ack/nack/reject/…) and a `class ConfirmChannel extends Channel`
//   (a `publish` that takes a broker-confirm callback). The method signatures match, so both files
//   publish to the same channels.
// - `lib/channel.js` holds `class BaseChannel` whose `dispatchMessage` invokes the registered
//   consumer callback once per delivered message — the natural per-message hook for consumer spans
//   (`Channel.consume` itself only registers the callback, it isn't called per message).
// - `lib/connect.js` holds the `connect` function whose callback receives the open connection, used
//   to capture connection attributes.
//
// Before 0.10.4, not all of these are classes, and `className` would match the constructor function instead.
const module = { name: 'amqplib', versionRange: '>=0.10.4 <3' } as const;

export const amqplibConfig = /* @__PURE__ */ (() =>
  [
    ...['lib/channel_model.js', 'lib/callback_model.js'].flatMap((filePath): InstrumentationConfig[] => [
      // Producer span + trace-header injection. `sendToQueue` delegates to `publish`, so it's covered.
      {
        channelName: 'publish',
        module: { ...module, filePath },
        functionQuery: { className: 'Channel', methodName: 'publish', kind: 'Sync' },
      },
      // Confirm-channel producer span; the trailing broker-confirm callback ends the span when the
      // broker acks/nacks. It internally calls the base `publish`, so the subscriber skips that nested call.
      {
        channelName: 'confirmPublish',
        module: { ...module, filePath },
        functionQuery: { className: 'ConfirmChannel', methodName: 'publish', kind: 'Callback' },
      },
      // `consume` knows the queue and `noAck`, and `registerConsumer` knows the tag. Together they tell the
      // dispatch hook how to name the consumer span and when to end it. `Sync`, because the callback API
      // returns the channel and only a synchronous throw leaves the channel open.
      {
        channelName: 'consume',
        module: { ...module, filePath },
        functionQuery: { className: 'Channel', methodName: 'consume', kind: 'Sync' },
      },
      // End the consumer span when the user settles the message.
      {
        channelName: 'ack',
        module: { ...module, filePath },
        functionQuery: { className: 'Channel', methodName: 'ack', kind: 'Sync' },
      },
      {
        channelName: 'nack',
        module: { ...module, filePath },
        functionQuery: { className: 'Channel', methodName: 'nack', kind: 'Sync' },
      },
      {
        channelName: 'reject',
        module: { ...module, filePath },
        functionQuery: { className: 'Channel', methodName: 'reject', kind: 'Sync' },
      },
      {
        channelName: 'ackAll',
        module: { ...module, filePath },
        functionQuery: { className: 'Channel', methodName: 'ackAll', kind: 'Sync' },
      },
      {
        channelName: 'nackAll',
        module: { ...module, filePath },
        functionQuery: { className: 'Channel', methodName: 'nackAll', kind: 'Sync' },
      },
    ]),
    {
      channelName: 'registerConsumer',
      module: { ...module, filePath: 'lib/channel.js' },
      functionQuery: { className: 'BaseChannel', methodName: 'registerConsumer', kind: 'Sync' },
    },
    // Per delivered message: creates the consumer span and runs the user callback under it.
    {
      channelName: 'dispatch',
      module: { ...module, filePath: 'lib/channel.js' },
      functionQuery: { className: 'BaseChannel', methodName: 'dispatchMessage', kind: 'Sync' },
    },
    // Stashes connection attributes (url/host/port/protocol/server product) on the connection object
    // for span-time reads via `channel.connection`.
    {
      channelName: 'connect',
      module: { ...module, filePath: 'lib/connect.js' },
      functionQuery: { functionName: 'connect', kind: 'Callback' },
    },
  ] satisfies InstrumentationConfig[])();

export const amqplibModuleNames = /* @__PURE__ */ getModuleNames(amqplibConfig);

export const amqplibChannels = {
  AMQPLIB_PUBLISH: 'orchestrion:amqplib:publish',
  AMQPLIB_CONFIRM_PUBLISH: 'orchestrion:amqplib:confirmPublish',
  AMQPLIB_CONSUME: 'orchestrion:amqplib:consume',
  AMQPLIB_REGISTER_CONSUMER: 'orchestrion:amqplib:registerConsumer',
  AMQPLIB_DISPATCH: 'orchestrion:amqplib:dispatch',
  AMQPLIB_ACK: 'orchestrion:amqplib:ack',
  AMQPLIB_NACK: 'orchestrion:amqplib:nack',
  AMQPLIB_REJECT: 'orchestrion:amqplib:reject',
  AMQPLIB_ACK_ALL: 'orchestrion:amqplib:ackAll',
  AMQPLIB_NACK_ALL: 'orchestrion:amqplib:nackAll',
  AMQPLIB_CONNECT: 'orchestrion:amqplib:connect',
} as const;
