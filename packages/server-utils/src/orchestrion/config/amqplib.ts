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
// Older versions assign the methods to the prototype of a constructor function instead. There, `className` would
// match the constructor, so those versions need `expressionName`. The files moved to classes in different releases.
const MODULE_NAME = 'amqplib';

const CHANNEL_METHODS = [
  // Producer span + trace-header injection. `sendToQueue` delegates to `publish`, so it's covered.
  // `ConfirmChannel` has its own `publish` (`confirmPublish`), whose trailing broker-confirm callback ends the span
  // when the broker acks/nacks. It internally calls the base `publish`, so the subscriber skips that nested call.
  'publish',
  // `consume` knows the queue and `noAck`, and `registerConsumer` knows the tag. Together they tell the
  // dispatch hook how to name the consumer span and when to end it. `Sync`, because the callback API
  // returns the channel and only a synchronous throw leaves the channel open.
  'consume',
  // End the consumer span when the user settles the message.
  'ack',
  'nack',
  'reject',
  'ackAll',
  'nackAll',
] as const;

function getChannelClassConfig(filePath: string, versionRange: string): InstrumentationConfig[] {
  const module = { name: MODULE_NAME, versionRange, filePath };
  return [
    ...CHANNEL_METHODS.map((methodName): InstrumentationConfig => ({
      channelName: methodName,
      module,
      functionQuery: { className: 'Channel', methodName, kind: 'Sync' },
    })),
    {
      channelName: 'confirmPublish',
      module,
      functionQuery: { className: 'ConfirmChannel', methodName: 'publish', kind: 'Callback' },
    },
  ];
}

function getChannelPrototypeConfig(filePath: string, versionRange: string): InstrumentationConfig[] {
  const module = { name: MODULE_NAME, versionRange, filePath };
  return [
    ...CHANNEL_METHODS.map((methodName): InstrumentationConfig => ({
      channelName: methodName,
      module,
      functionQuery: { expressionName: methodName, kind: 'Sync' },
    })),
    {
      channelName: 'confirmPublish',
      module,
      // The first `publish` in the file is the one of `Channel`, the second is the one of `ConfirmChannel`.
      functionQuery: { expressionName: 'publish', index: 1, kind: 'Callback' },
    },
  ];
}

export const amqplibConfig = /* @__PURE__ */ (() =>
  [
    ...getChannelPrototypeConfig('lib/channel_model.js', '>=0.5.5 <0.9.0'),
    ...getChannelClassConfig('lib/channel_model.js', '>=0.9.0 <3'),
    ...getChannelPrototypeConfig('lib/callback_model.js', '>=0.5.5 <0.10.4'),
    ...getChannelClassConfig('lib/callback_model.js', '>=0.10.4 <3'),
    {
      channelName: 'registerConsumer',
      module: { name: MODULE_NAME, versionRange: '>=0.5.5 <0.10.4', filePath: 'lib/channel.js' },
      functionQuery: { expressionName: 'registerConsumer', kind: 'Sync' },
    },
    {
      channelName: 'registerConsumer',
      module: { name: MODULE_NAME, versionRange: '>=0.10.4 <3', filePath: 'lib/channel.js' },
      functionQuery: { className: 'BaseChannel', methodName: 'registerConsumer', kind: 'Sync' },
    },
    // Per delivered message: creates the consumer span and runs the user callback under it.
    {
      channelName: 'dispatch',
      module: { name: MODULE_NAME, versionRange: '>=0.5.5 <0.10.4', filePath: 'lib/channel.js' },
      functionQuery: { expressionName: 'dispatchMessage', kind: 'Sync' },
    },
    {
      channelName: 'dispatch',
      module: { name: MODULE_NAME, versionRange: '>=0.10.4 <3', filePath: 'lib/channel.js' },
      functionQuery: { className: 'BaseChannel', methodName: 'dispatchMessage', kind: 'Sync' },
    },
    // Stashes connection attributes (url/host/port/protocol/server product) on the connection object
    // for span-time reads via `channel.connection`.
    {
      channelName: 'connect',
      module: { name: MODULE_NAME, versionRange: '>=0.5.5 <3', filePath: 'lib/connect.js' },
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
