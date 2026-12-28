import type { InstrumentationConfig } from '../apmTypes';

import { getModuleNames } from './module-names';

// firebase 9+ ships firestore as `@firebase/firestore` (matches the OTel integration's range). Only the
// `lite` SDK exposes the free `addDoc`/`getDocs`/`setDoc`/`deleteDoc` functions we trace, and only the
// `node` entry points (CJS `require`, ESM `import`) are reachable from `@sentry/node`; the
// browser/react-native builds are irrelevant here. `addDoc` & co. are top-level `function <name>`
// declarations, so `functionName` matches; they return promises, so `Auto` settles the span on
// `asyncEnd`. firebase <12.8 declares them in `index.node.{cjs.js,mjs}`; firebase >=12.8 (firestore
// >=4.10) moved them into a hash-named shared chunk `common-<hash>.node.{cjs.js,mjs}` — the RegExp
// matches both, so injection keeps working across the version range without pinning a build hash.
const FIRESTORE_VERSION_RANGE = '>=3.0.0 <5';
const FIRESTORE_FILE = /dist\/lite\/(index|common-[^/]+)\.node\.(cjs\.js|mjs)$/;
const FIRESTORE_OPERATIONS = [
  { functionName: 'addDoc', channelName: 'add-doc' },
  { functionName: 'getDocs', channelName: 'get-docs' },
  { functionName: 'setDoc', channelName: 'set-doc' },
  { functionName: 'deleteDoc', channelName: 'delete-doc' },
] as const;

// The v2 functions of firebase-functions, which ships an ESM build next to the CJS one from 7.0.0. The `onX`
// provider functions *register* a handler and return a synchronous cloud function, so `Sync` is required — the
// span itself is opened later, when the handler runs, by rewrapping the handler argument in the channel's
// `start` (see `./firebase/functions`). One channel per faas trigger so the subscriber knows the trigger type
// without inspecting arguments.
const FUNCTIONS_VERSION_RANGE = '>=6.0.0 <8';
const FUNCTIONS_FILES = {
  https: /^lib\/(?:esm\/)?v2\/providers\/https\.m?js$/,
  firestore: /^lib\/(?:esm\/)?v2\/providers\/firestore\.m?js$/,
  scheduler: /^lib\/(?:esm\/)?v2\/providers\/scheduler\.m?js$/,
  storage: /^lib\/(?:esm\/)?v2\/providers\/storage\.m?js$/,
};
const FUNCTIONS_TRIGGERS = [
  { file: FUNCTIONS_FILES.https, functionName: 'onRequest', channelName: 'http-request' },
  { file: FUNCTIONS_FILES.https, functionName: 'onCall', channelName: 'http-call' },
  { file: FUNCTIONS_FILES.firestore, functionName: 'onDocumentCreated', channelName: 'firestore-created' },
  {
    file: FUNCTIONS_FILES.firestore,
    functionName: 'onDocumentCreatedWithAuthContext',
    channelName: 'firestore-created',
  },
  { file: FUNCTIONS_FILES.firestore, functionName: 'onDocumentUpdated', channelName: 'firestore-updated' },
  {
    file: FUNCTIONS_FILES.firestore,
    functionName: 'onDocumentUpdatedWithAuthContext',
    channelName: 'firestore-updated',
  },
  { file: FUNCTIONS_FILES.firestore, functionName: 'onDocumentDeleted', channelName: 'firestore-deleted' },
  {
    file: FUNCTIONS_FILES.firestore,
    functionName: 'onDocumentDeletedWithAuthContext',
    channelName: 'firestore-deleted',
  },
  { file: FUNCTIONS_FILES.firestore, functionName: 'onDocumentWritten', channelName: 'firestore-written' },
  {
    file: FUNCTIONS_FILES.firestore,
    functionName: 'onDocumentWrittenWithAuthContext',
    channelName: 'firestore-written',
  },
  { file: FUNCTIONS_FILES.scheduler, functionName: 'onSchedule', channelName: 'scheduler' },
  { file: FUNCTIONS_FILES.storage, functionName: 'onObjectFinalized', channelName: 'storage-finalized' },
  { file: FUNCTIONS_FILES.storage, functionName: 'onObjectArchived', channelName: 'storage-archived' },
  { file: FUNCTIONS_FILES.storage, functionName: 'onObjectDeleted', channelName: 'storage-deleted' },
  {
    file: FUNCTIONS_FILES.storage,
    functionName: 'onObjectMetadataUpdated',
    channelName: 'storage-metadata-updated',
  },
] as const;

export const firebaseConfig = /* @__PURE__ */ (() =>
  [
    ...FIRESTORE_OPERATIONS.map(({ functionName, channelName }) => ({
      channelName,
      module: { name: '@firebase/firestore', versionRange: FIRESTORE_VERSION_RANGE, filePath: FIRESTORE_FILE },
      functionQuery: { functionName, kind: 'Auto' as const },
    })),
    ...FUNCTIONS_TRIGGERS.map(({ file, functionName, channelName }) => ({
      channelName,
      module: { name: 'firebase-functions', versionRange: FUNCTIONS_VERSION_RANGE, filePath: file },
      functionQuery: { functionName, kind: 'Sync' as const },
    })),
  ] satisfies InstrumentationConfig[])();

export const firebaseModuleNames = /* @__PURE__ */ getModuleNames(firebaseConfig);

export const firebaseChannels = {
  FIREBASE_FIRESTORE_ADD_DOC: 'orchestrion:@firebase/firestore:add-doc',
  FIREBASE_FIRESTORE_GET_DOCS: 'orchestrion:@firebase/firestore:get-docs',
  FIREBASE_FIRESTORE_SET_DOC: 'orchestrion:@firebase/firestore:set-doc',
  FIREBASE_FIRESTORE_DELETE_DOC: 'orchestrion:@firebase/firestore:delete-doc',
  FIREBASE_FUNCTIONS_HTTP_REQUEST: 'orchestrion:firebase-functions:http-request',
  FIREBASE_FUNCTIONS_HTTP_CALL: 'orchestrion:firebase-functions:http-call',
  FIREBASE_FUNCTIONS_FIRESTORE_CREATED: 'orchestrion:firebase-functions:firestore-created',
  FIREBASE_FUNCTIONS_FIRESTORE_UPDATED: 'orchestrion:firebase-functions:firestore-updated',
  FIREBASE_FUNCTIONS_FIRESTORE_DELETED: 'orchestrion:firebase-functions:firestore-deleted',
  FIREBASE_FUNCTIONS_FIRESTORE_WRITTEN: 'orchestrion:firebase-functions:firestore-written',
  FIREBASE_FUNCTIONS_SCHEDULER: 'orchestrion:firebase-functions:scheduler',
  FIREBASE_FUNCTIONS_STORAGE_FINALIZED: 'orchestrion:firebase-functions:storage-finalized',
  FIREBASE_FUNCTIONS_STORAGE_ARCHIVED: 'orchestrion:firebase-functions:storage-archived',
  FIREBASE_FUNCTIONS_STORAGE_DELETED: 'orchestrion:firebase-functions:storage-deleted',
  FIREBASE_FUNCTIONS_STORAGE_METADATA_UPDATED: 'orchestrion:firebase-functions:storage-metadata-updated',
} as const;
