// ==UserScript==
// @name         Bookmark Sync
// @namespace    luqi.bookmark.sync
// @version      0.7.1
// @description  Shared bookmark manager for Edge and Safari; encrypted GitHub sync
// @match        https://luqiray.github.io/UserScripts/Bookmark-Sync/*
// @match        https://example.com/*
// @noframes
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      api.github.com
// @homepageURL  https://github.com/LuQiRay/UserScripts
// @updateURL    https://raw.githubusercontent.com/LuQiRay/UserScripts/main/Bookmark-Sync/Bookmark-Sync.user.js
// @downloadURL  https://raw.githubusercontent.com/LuQiRay/UserScripts/main/Bookmark-Sync/Bookmark-Sync.user.js
// ==/UserScript==

(()=>{
"use strict";

/** UTF-8-safe Base64 helpers for GitHub's Contents API. */

function encodeUtf8Base64(text) {
  if (typeof text !== 'string') throw new TypeError('Expected a string');
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  return btoa(binary);
}

function decodeUtf8Base64(base64) {
  if (typeof base64 !== 'string') throw new TypeError('Expected a Base64 string');
  const normalized = base64.replace(/\s/g, '');
  let binary;
  try {
    binary = atob(normalized);
  } catch {
    throw new TypeError('Invalid Base64 content returned by GitHub');
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/** Browser Web Crypto implementation shared by Edge and Safari. */

const ENVELOPE_FORMAT = 'luqi-bookmark-sync';
const ENVELOPE_VERSION = 1;
const KDF_NAME = 'PBKDF2-SHA-256';
const CIPHER_NAME = 'AES-256-GCM';
const DEFAULT_ITERATIONS = 310_000;
const MIN_PASSPHRASE_LENGTH = 12;
const AAD = 'luqi-bookmark-sync:v1';

function getCrypto(cryptoImpl) {
  const implementation = cryptoImpl ?? globalThis.crypto;
  if (!implementation?.subtle || !implementation?.getRandomValues) {
    throw new Error('Web Crypto API is unavailable in this environment');
  }
  return implementation;
}

function utf8Encode(value) {
  return new TextEncoder().encode(value);
}

function utf8Decode(value) {
  return new TextDecoder('utf-8', { fatal: true }).decode(value);
}

function toBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function fromBase64(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError('Invalid Base64 value');
  }
  let binary;
  try {
    binary = atob(value);
  } catch {
    throw new TypeError('Invalid Base64 value');
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function validatePassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new TypeError(`Passphrase must contain at least ${MIN_PASSPHRASE_LENGTH} characters`);
  }
}

async function deriveAesKey(passphrase, salt, iterations, cryptoImpl) {
  const crypto = getCrypto(cryptoImpl);
  const material = await crypto.subtle.importKey(
    'raw', utf8Encode(passphrase), 'PBKDF2', false, ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Encrypt a snapshot into a versioned JSON envelope suitable for GitHub. */
async function encryptSnapshot(snapshot, passphrase, {
  iterations = DEFAULT_ITERATIONS,
  cryptoImpl,
} = {}) {
  validatePassphrase(passphrase);
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 2_000_000) {
    throw new RangeError('PBKDF2 iterations must be between 100000 and 2000000');
  }

  const crypto = getCrypto(cryptoImpl);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, iterations, crypto);
  const plaintext = utf8Encode(JSON.stringify(snapshot));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8Encode(AAD), tagLength: 128 },
    key,
    plaintext,
  );

  return {
    format: ENVELOPE_FORMAT,
    envelopeVersion: ENVELOPE_VERSION,
    kdf: KDF_NAME,
    iterations,
    cipher: CIPHER_NAME,
    salt: toBase64(salt),
    iv: toBase64(iv),
    aad: AAD,
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };
}

/** Decrypt and parse a vault envelope. Authentication failures are not hidden. */
async function decryptSnapshot(envelope, passphrase, { cryptoImpl } = {}) {
  validatePassphrase(passphrase);
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new TypeError('Encrypted envelope must be an object');
  }
  if (envelope.format !== ENVELOPE_FORMAT || envelope.envelopeVersion !== ENVELOPE_VERSION) {
    throw new TypeError('Unsupported encrypted envelope format or version');
  }
  if (envelope.kdf !== KDF_NAME || envelope.cipher !== CIPHER_NAME || envelope.aad !== AAD) {
    throw new TypeError('Encrypted envelope algorithms do not match this client');
  }
  if (!Number.isInteger(envelope.iterations) || envelope.iterations < 100_000 || envelope.iterations > 2_000_000) {
    throw new TypeError('Encrypted envelope has an unsafe PBKDF2 iteration count');
  }

  const crypto = getCrypto(cryptoImpl);
  const salt = fromBase64(envelope.salt);
  const iv = fromBase64(envelope.iv);
  const ciphertext = fromBase64(envelope.ciphertext);
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) {
    throw new TypeError('Encrypted envelope has invalid cryptographic parameters');
  }

  const key = await deriveAesKey(passphrase, salt, envelope.iterations, crypto);
  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: utf8Encode(AAD), tagLength: 128 },
      key,
      ciphertext,
    );
  } catch {
    throw new Error('Unable to decrypt vault: wrong passphrase or corrupted data');
  }

  try {
    return JSON.parse(utf8Decode(new Uint8Array(plaintext)));
  } catch {
    throw new Error('Decrypted vault is not valid UTF-8 JSON');
  }
}

function serializeEnvelope(envelope) {
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

function parseEnvelope(text) {
  if (typeof text !== 'string') throw new TypeError('Envelope content must be text');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TypeError('GitHub vault file is not valid JSON');
  }
  if (parsed?.format !== ENVELOPE_FORMAT) throw new TypeError('GitHub file is not a Bookmark Sync vault');
  return parsed;
}

/**
 * Canonical bookmark snapshot model shared by the Edge and Safari extensions.
 * The Edge tree is authoritative; node order and Edge IDs are preserved.
 */

const SNAPSHOT_SCHEMA_VERSION = 1;
const SNAPSHOT_SOURCE = 'microsoft-edge';

function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function normalizeNode(node, path = 'root') {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    throw new TypeError(`Invalid bookmark node at ${path}`);
  }

  const id = node.id == null ? '' : String(node.id);
  if (!id) throw new TypeError(`Bookmark node is missing id at ${path}`);

  const title = asString(node.title);
  const hasChildren = Array.isArray(node.children);
  const isFolder = hasChildren || node.type === 'folder';

  if (isFolder) {
    const children = Array.isArray(node.children) ? node.children : [];
    const result = {
      id,
      title,
      type: 'folder',
      children: children.map((child, index) => normalizeNode(child, `${path}.children[${index}]`)),
    };
    if (Number.isFinite(node.dateGroupModified)) result.dateGroupModified = node.dateGroupModified;
    return result;
  }

  if (typeof node.url !== 'string' || node.url.length === 0) {
    throw new TypeError(`Bookmark URL is missing at ${path}`);
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(node.url);
  } catch {
    throw new TypeError(`Bookmark URL is invalid at ${path}`);
  }
  // Preserve all syntactically valid Edge URL schemes. The Safari UI separately
  // decides which schemes are safe to activate.
  const result = { id, title, type: 'bookmark', url: node.url };
  if (Number.isFinite(node.dateAdded)) result.dateAdded = node.dateAdded;
  return result;
}

/** Convert chrome.bookmarks.getTree() output into the canonical snapshot. */
function createSnapshot(edgeTree, { now = new Date() } = {}) {
  if (!Array.isArray(edgeTree) || edgeTree.length === 0) {
    throw new TypeError('Edge bookmark tree must be a non-empty array');
  }
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError('now must be a valid Date');
  }

  // Chromium returns a one-element array containing the root node.
  const rootNode = edgeTree.length === 1 ? edgeTree[0] : {
    id: '0', title: '', children: edgeTree,
  };
  const root = normalizeNode(rootNode);
  if (root.type !== 'folder') throw new TypeError('Bookmark tree root must be a folder');

  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    source: SNAPSHOT_SOURCE,
    createdAt: now.toISOString(),
    root,
  };
}

/** Validate a decrypted snapshot and return it unchanged. */
function validateSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new TypeError('Snapshot must be an object');
  }
  if (snapshot.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
    throw new TypeError(`Unsupported snapshot schema version: ${snapshot.schemaVersion}`);
  }
  if (snapshot.source !== SNAPSHOT_SOURCE) {
    throw new TypeError(`Unsupported snapshot source: ${snapshot.source}`);
  }
  if (typeof snapshot.createdAt !== 'string' || Number.isNaN(Date.parse(snapshot.createdAt))) {
    throw new TypeError('Snapshot createdAt must be a valid ISO date string');
  }
  const normalizedRoot = normalizeNode(snapshot.root);
  if (normalizedRoot.type !== 'folder') throw new TypeError('Snapshot root must be a folder');
  return snapshot;
}

/** Return bookmark-only records with their folder path, useful for search UI. */
function flattenBookmarks(snapshot) {
  validateSnapshot(snapshot);
  const records = [];

  function visit(node, folderPath) {
    if (node.type === 'bookmark') {
      records.push({
        id: node.id,
        title: node.title,
        url: node.url,
        dateAdded: node.dateAdded,
        folderPath,
      });
      return;
    }
    const nextPath = node.id === snapshot.root.id
      ? folderPath
      : [...folderPath, node.title].filter(Boolean);
    for (const child of node.children) visit(child, nextPath);
  }

  visit(snapshot.root, []);
  return records;
}

/** Count folders and bookmarks without flattening the source tree. */
function isSafeToOpenBookmarkUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function countNodes(snapshot) {
  validateSnapshot(snapshot);
  let folders = 0;
  let bookmarks = 0;
  function visit(node) {
    if (node.type === 'folder') {
      folders += 1;
      node.children.forEach(visit);
    } else {
      bookmarks += 1;
    }
  }
  visit(snapshot.root);
  return { folders, bookmarks, total: folders + bookmarks };
}

/**
 * Multi-device bookmark document with stable IDs, field-level clocks and tombstones.
 * The document is provider-agnostic and safe to encrypt with crypto.js.
 */

const COLLABORATIVE_SCHEMA_VERSION = 2;
const ROOT_NODE_ID = 'luqi-root';
const MERGE_CONFLICT_LIMIT = 500;
const FIELDS = ['title', 'url', 'parentId', 'order'];

function clone(value) { return structuredClone(value); }
function validDate(value) { return typeof value === 'string' && !Number.isNaN(Date.parse(value)); }
function maxVector(...vectors) {
  const result = {};
  for (const vector of vectors) {
    for (const [actor, count] of Object.entries(vector ?? {})) {
      result[actor] = Math.max(result[actor] ?? 0, Number(count) || 0);
    }
  }
  return result;
}
function nextClock(document, actorId) {
  if (typeof actorId !== 'string' || !actorId.trim()) throw new TypeError('actorId is required');
  const vector = maxVector(document.vector);
  vector[actorId] = (vector[actorId] ?? 0) + 1;
  return { actorId, counter: vector[actorId], vector };
}
function compareClock(a, b) {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const av = a.vector ?? { [a.actorId]: a.counter };
  const bv = b.vector ?? { [b.actorId]: b.counter };
  const actors = new Set([...Object.keys(av), ...Object.keys(bv)]);
  let aGreater = false;
  let bGreater = false;
  for (const actor of actors) {
    const ac = av[actor] ?? 0;
    const bc = bv[actor] ?? 0;
    if (ac > bc) aGreater = true;
    if (bc > ac) bGreater = true;
  }
  if (aGreater && !bGreater) return 1;
  if (bGreater && !aGreater) return -1;
  if (!aGreater && !bGreater) return 0;
  return 'concurrent';
}
function deterministicWinner(a, b) {
  const comparison = compareClock(a, b);
  if (comparison === 1 || comparison === 0) return 'a';
  if (comparison === -1) return 'b';
  // Stable tie-break: same concurrent history always yields the same winner.
  if (a.actorId !== b.actorId) return a.actorId > b.actorId ? 'a' : 'b';
  return (a.counter ?? 0) >= (b.counter ?? 0) ? 'a' : 'b';
}
function addConflict(document, { nodeId, field, winner, loser, winnerClock, loserClock, detectedAt }) {
  const key = `${nodeId}:${field}:${winnerClock?.actorId ?? 'unknown'}:${winnerClock?.counter ?? 0}:${loserClock?.actorId ?? 'unknown'}:${loserClock?.counter ?? 0}`;
  if (document.conflicts.some((item) => item.key === key)) return;
  document.conflicts.push({
    key, nodeId, field, winner: clone(winner), loser: clone(loser),
    winnerClock: clone(winnerClock), loserClock: clone(loserClock),
    detectedAt, resolved: false,
  });
  if (document.conflicts.length > MERGE_CONFLICT_LIMIT) {
    document.conflicts.splice(0, document.conflicts.length - MERGE_CONFLICT_LIMIT);
  }
}
function createNode({ id, type, title, url, parentId, order, actorId, clock, sourceIds = {} }) {
  const node = {
    id, type, title: title ?? '', parentId, order,
    createdAt: new Date().toISOString(),
    sourceIds: clone(sourceIds),
    fieldClocks: {},
    deleted: false,
    deletedClock: clone(clock),
  };
  for (const field of FIELDS) {
    if (field === 'url' && type !== 'bookmark') continue;
    node.fieldClocks[field] = clone(clock);
  }
  if (type === 'bookmark') node.url = url;
  return node;
}

function createEmptyDocument({ vaultId = crypto.randomUUID(), actorId, now = new Date() } = {}) {
  if (!actorId) throw new TypeError('actorId is required');
  const document = {
    schemaVersion: COLLABORATIVE_SCHEMA_VERSION,
    vaultId,
    revision: 0,
    updatedAt: now.toISOString(),
    actorId,
    vector: {},
    nodes: {},
    conflicts: [],
  };
  const clock = nextClock(document, actorId);
  document.vector = clone(clock.vector);
  document.nodes[ROOT_NODE_ID] = createNode({
    id: ROOT_NODE_ID, type: 'folder', title: '', parentId: null, order: 0, actorId, clock,
  });
  document.nodes[ROOT_NODE_ID].createdAt = now.toISOString();
  return document;
}

function flattenTree(snapshot) {
  const rows = [];
  function visit(node, parentId, order) {
    rows.push({ node, parentId, order });
    if (node.type === 'folder') node.children.forEach((child, index) => visit(child, node.id, index));
  }
  visit(snapshot.root, null, 0);
  return rows;
}

/**
 * Convert a Chromium snapshot into collaborative operations. Existing Safari-only
 * nodes are retained. Missing Edge-origin nodes become tombstones, not hard deletes.
 */
function documentFromSnapshot(snapshot, { actorId, previousDocument = null, now = new Date(), vaultId } = {}) {
  validateSnapshot(snapshot);
  if (!actorId) throw new TypeError('actorId is required');
  const document = previousDocument ? validateDocument(clone(previousDocument)) : createEmptyDocument({ actorId, now, ...(vaultId ? { vaultId } : {}) });
  const edgeIdsSeen = new Set();
  const rows = flattenTree(snapshot);

  for (const row of rows) {
    const edgeId = String(row.node.id);
    edgeIdsSeen.add(edgeId);
    const id = row.parentId === null ? ROOT_NODE_ID : findByEdgeId(document, edgeId)?.id ?? `edge:${edgeId}`;
    if (row.parentId === null) continue;
    const parentId = row.parentId === snapshot.root.id ? ROOT_NODE_ID : (findByEdgeId(document, String(row.parentId))?.id ?? `edge:${row.parentId}`);
    const existing = document.nodes[id];
    if (!existing) {
      const clock = nextClock(document, actorId);
      document.vector = clone(clock.vector);
      document.nodes[id] = createNode({
        id, type: row.node.type, title: row.node.title, url: row.node.url,
        parentId, order: row.order, actorId, clock, sourceIds: { edge: edgeId },
      });
      document.nodes[id].createdAt = now.toISOString();
      continue;
    }
    existing.sourceIds = { ...(existing.sourceIds ?? {}), edge: edgeId };
    // An unchanged stale Edge copy must never resurrect a tombstoned node.
    if (existing.deleted) continue;
    const values = { title: row.node.title, parentId, order: row.order };
    if (row.node.type === 'bookmark') values.url = row.node.url;
    for (const [field, value] of Object.entries(values)) {
      if (existing[field] !== value) {
        const clock = nextClock(document, actorId);
        document.vector = clone(clock.vector);
        existing[field] = value;
        existing.fieldClocks[field] = clock;
      }
    }
  }

  for (const node of Object.values(document.nodes)) {
    const edgeId = node.sourceIds?.edge;
    if (!edgeId || node.id === ROOT_NODE_ID || node.deleted || edgeIdsSeen.has(String(edgeId))) continue;
    const clock = nextClock(document, actorId);
    document.vector = clone(clock.vector);
    node.deleted = true;
    node.deletedAt = now.toISOString();
    node.deletedClock = clock;
  }
  document.revision += 1;
  document.updatedAt = now.toISOString();
  document.actorId = actorId;
  return validateDocument(document);
}

/**
 * First v0.4 reconciliation when no local baseline exists. Build an independent
 * Edge replica on the same vault ID so differences become concurrent operations
 * instead of being incorrectly treated as causally newer than the cloud copy.
 */
function bootstrapEdgeReplica(snapshot, remoteInput, { actorId, now = new Date() } = {}) {
  const remote = validateDocument(clone(remoteInput));
  const bootstrapActorId = `bootstrap-${actorId}-${crypto.randomUUID()}`;
  const local = documentFromSnapshot(snapshot, { actorId: bootstrapActorId, now, vaultId: remote.vaultId });
  const localEdgeIds = new Set(Object.values(local.nodes).map((node) => String(node.sourceIds?.edge ?? '')).filter(Boolean));
  for (const remoteNode of Object.values(remote.nodes)) {
    const edgeId = remoteNode.sourceIds?.edge;
    if (!edgeId || remoteNode.id === ROOT_NODE_ID || localEdgeIds.has(String(edgeId)) || local.nodes[remoteNode.id]) continue;
    const tombstone = clone(remoteNode);
    const clock = nextClock(local, bootstrapActorId);
    local.vector = clone(clock.vector);
    tombstone.deleted = true;
    tombstone.deletedAt = now.toISOString();
    tombstone.deletedClock = clock;
    local.nodes[tombstone.id] = tombstone;
  }
  local.revision = Math.max(local.revision, remote.revision) + 1;
  local.updatedAt = now.toISOString();
  return validateDocument(local);
}

function findByEdgeId(document, edgeId) {
  return Object.values(document.nodes).find((node) => String(node.sourceIds?.edge ?? '') === String(edgeId));
}

function validateDocument(document) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) throw new TypeError('Document must be an object');
  if (document.schemaVersion !== COLLABORATIVE_SCHEMA_VERSION) throw new TypeError(`Unsupported collaborative schema: ${document.schemaVersion}`);
  if (typeof document.vaultId !== 'string' || !document.vaultId) throw new TypeError('vaultId is required');
  if (!Number.isInteger(document.revision) || document.revision < 0) throw new TypeError('revision must be a non-negative integer');
  if (!validDate(document.updatedAt)) throw new TypeError('updatedAt must be a valid date');
  if (!document.nodes || typeof document.nodes !== 'object' || Array.isArray(document.nodes)) throw new TypeError('nodes must be an object map');
  if (!document.nodes[ROOT_NODE_ID] || document.nodes[ROOT_NODE_ID].type !== 'folder') throw new TypeError('root folder is missing');
  for (const [id, node] of Object.entries(document.nodes)) {
    if (node.id !== id || !['folder', 'bookmark'].includes(node.type)) throw new TypeError(`Invalid node ${id}`);
    if (typeof node.title !== 'string') throw new TypeError(`Invalid title on ${id}`);
    if (node.type === 'bookmark') {
      if (typeof node.url !== 'string') throw new TypeError(`Invalid URL on ${id}`);
      try { new URL(node.url); } catch { throw new TypeError(`Invalid URL on ${id}`); }
    }
    if (id !== ROOT_NODE_ID && (typeof node.parentId !== 'string' || !document.nodes[node.parentId])) {
      // A parent can be deleted, but it must remain as a tombstone until compaction.
      throw new TypeError(`Missing parent for ${id}`);
    }
    if (!node.fieldClocks || typeof node.fieldClocks !== 'object') throw new TypeError(`Missing field clocks on ${id}`);
    if (typeof node.deleted !== 'boolean' || !node.deletedClock) throw new TypeError(`Missing deletion state on ${id}`);
  }
  if (!Array.isArray(document.conflicts)) document.conflicts = [];
  if (!document.vector || typeof document.vector !== 'object') document.vector = {};
  return document;
}

function mergeDocuments(leftInput, rightInput, { now = new Date() } = {}) {
  const left = validateDocument(clone(leftInput));
  const right = validateDocument(clone(rightInput));
  if (left.vaultId !== right.vaultId) throw new Error('Cannot merge documents from different vaults');
  const merged = {
    schemaVersion: COLLABORATIVE_SCHEMA_VERSION,
    vaultId: left.vaultId,
    revision: Math.max(left.revision, right.revision) + 1,
    updatedAt: now.toISOString(),
    actorId: 'merge',
    vector: maxVector(left.vector, right.vector),
    nodes: {},
    conflicts: [...left.conflicts, ...right.conflicts],
  };
  const ids = new Set([...Object.keys(left.nodes), ...Object.keys(right.nodes)]);
  for (const id of ids) {
    const a = left.nodes[id];
    const b = right.nodes[id];
    if (!a) { merged.nodes[id] = clone(b); continue; }
    if (!b) { merged.nodes[id] = clone(a); continue; }
    const node = { ...clone(a), sourceIds: { ...(a.sourceIds ?? {}), ...(b.sourceIds ?? {}) }, fieldClocks: {} };
    for (const field of FIELDS) {
      const ac = a.fieldClocks?.[field];
      const bc = b.fieldClocks?.[field];
      if (a[field] === undefined && b[field] === undefined) continue;
      if (a[field] === undefined) { node[field] = clone(b[field]); node.fieldClocks[field] = clone(bc); continue; }
      if (b[field] === undefined) { node[field] = clone(a[field]); node.fieldClocks[field] = clone(ac); continue; }
      const winner = deterministicWinner(ac, bc);
      const selected = winner === 'a' ? a : b;
      const rejected = winner === 'a' ? b : a;
      node[field] = clone(selected[field]);
      node.fieldClocks[field] = clone(selected.fieldClocks[field]);
      if (compareClock(ac, bc) === 'concurrent' && a[field] !== b[field]) {
        addConflict(merged, {
          nodeId: id, field, winner: selected[field], loser: rejected[field],
          winnerClock: selected.fieldClocks[field], loserClock: rejected.fieldClocks[field], detectedAt: now.toISOString(),
        });
      }
    }
    const deletionWinner = deterministicWinner(a.deletedClock, b.deletedClock);
    const deletedSource = deletionWinner === 'a' ? a : b;
    node.deleted = deletedSource.deleted;
    node.deletedClock = clone(deletedSource.deletedClock);
    const otherNode = deletedSource === a ? b : a;
    const deletionIsConcurrentWithEdit = deletedSource.deleted && !otherNode.deleted
      && FIELDS.some((field) => compareClock(deletedSource.deletedClock, otherNode.fieldClocks?.[field]) === 'concurrent');
    if ((a.deleted !== b.deleted && compareClock(a.deletedClock, b.deletedClock) === 'concurrent') || deletionIsConcurrentWithEdit) {
      // Concurrent delete/edit resolves to delete for safety, while preserving an explicit conflict.
      node.deleted = true;
      addConflict(merged, {
        nodeId: id, field: '$deleted', winner: true, loser: false,
        winnerClock: clone(deletedSource.deletedClock),
        loserClock: clone(otherNode.deletedClock),
        detectedAt: now.toISOString(),
      });
    }
    node.createdAt = [a.createdAt, b.createdAt].filter(validDate).sort()[0] ?? now.toISOString();
    if (node.deleted) node.deletedAt = a.deletedAt ?? b.deletedAt ?? now.toISOString();
    else delete node.deletedAt;
    merged.nodes[id] = node;
  }
  merged.conflicts = [...new Map(merged.conflicts.map((item) => [item.key ?? `${item.nodeId}:${item.field}:${item.detectedAt}`, item])).values()]
    .slice(-MERGE_CONFLICT_LIMIT);
  return validateDocument(merged);
}

function updateNodeField(input, nodeId, field, value, { actorId, now = new Date() } = {}) {
  if (!FIELDS.includes(field)) throw new TypeError(`Unsupported field: ${field}`);
  const document = validateDocument(clone(input));
  const node = document.nodes[nodeId];
  if (!node || node.deleted) throw new Error('Bookmark does not exist or has been deleted');
  if (field === 'url') {
    if (node.type !== 'bookmark') throw new TypeError('Only bookmarks have URLs');
    try { new URL(value); } catch { throw new TypeError('Invalid bookmark URL'); }
  }
  if (field === 'parentId' && (!document.nodes[value] || document.nodes[value].type !== 'folder' || document.nodes[value].deleted)) {
    throw new TypeError('Target parent folder does not exist');
  }
  if (field === 'title' && typeof value !== 'string') throw new TypeError('title must be a string');
  if (field === 'order' && (!Number.isFinite(value) || value < 0)) throw new TypeError('order must be a non-negative number');
  const clock = nextClock(document, actorId);
  document.vector = clone(clock.vector);
  node[field] = value;
  node.fieldClocks[field] = clock;
  document.revision += 1;
  document.updatedAt = now.toISOString();
  document.actorId = actorId;
  return document;
}

function addBookmark(input, { id = crypto.randomUUID(), title, url, parentId = ROOT_NODE_ID, order = 0, actorId, now = new Date() } = {}) {
  const document = validateDocument(clone(input));
  if (document.nodes[id]) throw new Error(`Node already exists: ${id}`);
  if (typeof title !== 'string') throw new TypeError('title is required');
  try { new URL(url); } catch { throw new TypeError('A valid bookmark URL is required'); }
  if (!document.nodes[parentId] || document.nodes[parentId].type !== 'folder' || document.nodes[parentId].deleted) throw new TypeError('Parent folder does not exist');
  const clock = nextClock(document, actorId);
  document.vector = clone(clock.vector);
  document.nodes[id] = createNode({ id, type: 'bookmark', title, url, parentId, order, actorId, clock });
  document.nodes[id].createdAt = now.toISOString();
  document.revision += 1;
  document.updatedAt = now.toISOString();
  document.actorId = actorId;
  return document;
}

function addFolder(input, { id = crypto.randomUUID(), title, parentId = ROOT_NODE_ID, order = 0, actorId, now = new Date() } = {}) {
  const document = validateDocument(clone(input));
  if (document.nodes[id]) throw new Error(`Node already exists: ${id}`);
  if (typeof title !== 'string') throw new TypeError('title is required');
  if (!document.nodes[parentId] || document.nodes[parentId].type !== 'folder' || document.nodes[parentId].deleted) throw new TypeError('Parent folder does not exist');
  const clock = nextClock(document, actorId);
  document.vector = clone(clock.vector);
  document.nodes[id] = createNode({ id, type: 'folder', title, parentId, order, actorId, clock });
  document.nodes[id].createdAt = now.toISOString();
  document.revision += 1;
  document.updatedAt = now.toISOString();
  document.actorId = actorId;
  return document;
}

function deleteNode(input, nodeId, { actorId, recursive = true, now = new Date() } = {}) {
  const document = validateDocument(clone(input));
  if (nodeId === ROOT_NODE_ID) throw new Error('Root folder cannot be deleted');
  const target = document.nodes[nodeId];
  if (!target || target.deleted) return document;
  const ids = [nodeId];
  if (recursive && target.type === 'folder') {
    for (let index = 0; index < ids.length; index += 1) {
      for (const node of Object.values(document.nodes)) if (node.parentId === ids[index] && !node.deleted) ids.push(node.id);
    }
  }
  for (const id of ids) {
    const clock = nextClock(document, actorId);
    document.vector = clone(clock.vector);
    document.nodes[id].deleted = true;
    document.nodes[id].deletedAt = now.toISOString();
    document.nodes[id].deletedClock = clock;
  }
  document.revision += 1;
  document.updatedAt = now.toISOString();
  document.actorId = actorId;
  return document;
}

function restoreNode(input, nodeId, { actorId, recursive = true, now = new Date() } = {}) {
  const document = validateDocument(clone(input));
  const target = document.nodes[nodeId];
  if (!target) throw new Error('Deleted bookmark is no longer available');
  const ids = [nodeId];
  if (recursive && target.type === 'folder') {
    for (let index = 0; index < ids.length; index += 1) {
      for (const node of Object.values(document.nodes)) if (node.parentId === ids[index] && node.deleted) ids.push(node.id);
    }
  }
  for (const id of ids) {
    const node = document.nodes[id];
    if (!node.deleted) continue;
    const clock = nextClock(document, actorId);
    document.vector = clone(clock.vector);
    node.deleted = false;
    delete node.deletedAt;
    node.deletedClock = clock;
  }
  document.revision += 1;
  document.updatedAt = now.toISOString();
  document.actorId = actorId;
  return document;
}

function resolveConflict(input, conflictKey, choice, { actorId, now = new Date() } = {}) {
  if (!['winner', 'loser'].includes(choice)) throw new TypeError('choice must be winner or loser');
  const document = validateDocument(clone(input));
  const conflict = document.conflicts.find((item) => item.key === conflictKey && !item.resolved);
  if (!conflict) throw new Error('Unresolved conflict not found');
  const node = document.nodes[conflict.nodeId];
  if (!node) throw new Error('Conflict node no longer exists');
  const clock = nextClock(document, actorId);
  document.vector = clone(clock.vector);
  if (conflict.field === '$deleted') {
    node.deleted = choice === 'winner' ? Boolean(conflict.winner) : Boolean(conflict.loser);
    node.deletedClock = clock;
    if (node.deleted) node.deletedAt = now.toISOString(); else delete node.deletedAt;
  } else {
    node[conflict.field] = clone(choice === 'winner' ? conflict.winner : conflict.loser);
    node.fieldClocks[conflict.field] = clock;
  }
  conflict.resolved = true;
  conflict.resolvedAt = now.toISOString();
  conflict.resolvedBy = actorId;
  document.revision += 1;
  document.updatedAt = now.toISOString();
  document.actorId = actorId;
  return document;
}


/** Restore a historical full document as a new logical revision, not a stale overwrite. */
function restoreDocumentVersion(currentInput, historicalInput, { actorId, now = new Date() } = {}) {
  const current = validateDocument(clone(currentInput));
  const historical = validateDocument(clone(historicalInput));
  if (current.vaultId !== historical.vaultId) throw new Error('Cannot restore a version from another vault');
  const restored = {
    schemaVersion: COLLABORATIVE_SCHEMA_VERSION,
    vaultId: current.vaultId,
    revision: Math.max(current.revision, historical.revision) + 1,
    updatedAt: now.toISOString(),
    actorId,
    vector: maxVector(current.vector, historical.vector),
    nodes: {},
    conflicts: [...current.conflicts, ...historical.conflicts].slice(-MERGE_CONFLICT_LIMIT),
  };
  const ids = new Set([...Object.keys(current.nodes), ...Object.keys(historical.nodes)]);
  for (const id of ids) {
    const currentNode = current.nodes[id];
    const historicalNode = historical.nodes[id];
    if (historicalNode) {
      const node = clone(historicalNode);
      node.sourceIds = { ...(currentNode?.sourceIds ?? {}), ...(historicalNode.sourceIds ?? {}) };
      node.fieldClocks = {};
      for (const field of FIELDS) {
        if (node[field] === undefined) continue;
        const clock = nextClock(restored, actorId);
        restored.vector = clone(clock.vector);
        node.fieldClocks[field] = clock;
      }
      const deleteClock = nextClock(restored, actorId);
      restored.vector = clone(deleteClock.vector);
      node.deletedClock = deleteClock;
      if (node.deleted) node.deletedAt = now.toISOString();
      else delete node.deletedAt;
      restored.nodes[id] = node;
    } else if (currentNode && id !== ROOT_NODE_ID) {
      const node = clone(currentNode);
      const clock = nextClock(restored, actorId);
      restored.vector = clone(clock.vector);
      node.deleted = true;
      node.deletedAt = now.toISOString();
      node.deletedClock = clock;
      restored.nodes[id] = node;
    }
  }
  return validateDocument(restored);
}

function listDeletedNodes(input) {
  const document = validateDocument(clone(input));
  return Object.values(document.nodes).filter((node) => node.id !== ROOT_NODE_ID && node.deleted)
    .sort((a, b) => String(b.deletedAt ?? '').localeCompare(String(a.deletedAt ?? '')));
}

/** Build a nested snapshot-like tree for rendering; tombstones are omitted by default. */
function documentToTree(input, { includeDeleted = false } = {}) {
  const document = validateDocument(clone(input));
  const children = new Map();
  for (const node of Object.values(document.nodes)) {
    if (node.id === ROOT_NODE_ID || (!includeDeleted && node.deleted)) continue;
    const key = node.parentId ?? ROOT_NODE_ID;
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(node);
  }
  for (const items of children.values()) items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
  function build(node) {
    const result = { id: node.id, title: node.title, type: node.type, deleted: node.deleted };
    if (node.type === 'bookmark') result.url = node.url;
    else result.children = (children.get(node.id) ?? []).map(build);
    return result;
  }
  return build(document.nodes[ROOT_NODE_ID]);
}

function migrateLegacySnapshot(snapshot, { actorId, now = new Date() } = {}) {
  return documentFromSnapshot(snapshot, { actorId, now, previousDocument: null, vaultId: 'luqi-legacy-edge-v1' });
}


const API_ROOT = 'https://api.github.com';
const API_VERSION = '2022-11-28';

class GitHubApiError extends Error {
  constructor(message, { status, details, response } = {}) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.details = details;
    this.response = response;
  }
}

class GitHubConflictError extends GitHubApiError {
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'GitHubConflictError';
  }
}

function validateConfig({ owner, repo, token, branch, path }) {
  for (const [name, value] of Object.entries({ owner, repo, token, branch, path })) {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} is required`);
  }
  if (owner.includes('/') || repo.includes('/')) throw new TypeError('owner and repo must be single path segments');
  if (path.startsWith('/') || path.split('/').includes('..')) throw new TypeError('path must be a safe repository-relative path');
}

class GitHubContentsClient {
  constructor({ owner, repo, token, branch = 'main', path = 'bookmarks/edge-v1.enc.json', fetchImpl = globalThis.fetch }) {
    validateConfig({ owner, repo, token, branch, path });
    if (typeof fetchImpl !== 'function') throw new TypeError('fetch implementation is required');
    this.owner = owner;
    this.repo = repo;
    this.token = token;
    this.branch = branch;
    this.path = path;
    this.fetchImpl = fetchImpl;
    this.writeQueue = Promise.resolve();
  }

  get repositoryUrl() {
    return `${API_ROOT}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
  }

  get contentUrl() {
    return `${this.repositoryUrl}/contents/${this.path.split('/').map(encodeURIComponent).join('/')}`;
  }

  async request(url, { method = 'GET', body } = {}) {
    const response = await this.fetchImpl(url, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': API_VERSION,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    const raw = await response.text();
    let data = null;
    if (raw) {
      try { data = JSON.parse(raw); } catch { data = { message: raw }; }
    }
    if (!response.ok) {
      const message = data?.message || `GitHub API request failed (${response.status})`;
      const options = { status: response.status, details: data, response };
      if (response.status === 409 || response.status === 422) {
        throw new GitHubConflictError(message, options);
      }
      throw new GitHubApiError(message, options);
    }
    return data;
  }

  /** Refuse public repositories; the vault is expected to be private. */
  async verifyPrivateRepository({ requireWrite = false } = {}) {
    const repository = await this.request(this.repositoryUrl);
    if (repository?.private !== true) {
      throw new GitHubApiError('安全检查失败：书签 Vault 必须是 Private 私有仓库');
    }
    if (requireWrite && repository?.permissions?.push !== true) {
      throw new GitHubApiError('当前 GitHub Token 没有此仓库的 Contents 写入权限');
    }
    return {
      fullName: repository.full_name,
      defaultBranch: repository.default_branch,
      private: repository.private,
      permissions: repository.permissions ?? null,
    };
  }

  /** Return null only when the file is absent in a repository already verified by caller. */
  async readFile() {
    let data;
    try {
      data = await this.request(`${this.contentUrl}?ref=${encodeURIComponent(this.branch)}`);
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) return null;
      throw error;
    }
    if (data?.type !== 'file' || typeof data.content !== 'string' || typeof data.sha !== 'string') {
      throw new GitHubApiError('GitHub 返回的 Vault 文件结构不完整');
    }
    if (data.size > 0 && data.content.trim() === '') {
      throw new GitHubApiError('Vault 文件超过 GitHub Contents API 的内嵌读取限制；当前版本暂不支持该大小，请先缩减书签数据，后续版本将加入分片存储');
    }
    return {
      text: decodeUtf8Base64(data.content),
      sha: data.sha,
      size: data.size ?? null,
      htmlUrl: data.html_url ?? null,
    };
  }

  /**
   * Serialize writes within this client instance. GitHub's SHA precondition remains
   * the final guard against another device/process writing concurrently.
   */
  writeFile(text, { sha = null, message = 'Sync encrypted Edge bookmarks' } = {}) {
    const operation = this.writeQueue.then(() => this.#writeFileNow(text, { sha, message }));
    this.writeQueue = operation.catch(() => undefined);
    return operation;
  }

  async #writeFileNow(text, { sha, message }) {
    if (typeof text !== 'string' || text.length === 0) throw new TypeError('Vault content cannot be empty');
    const body = {
      message,
      content: encodeUtf8Base64(text),
      branch: this.branch,
      ...(sha ? { sha } : {}),
    };
    const data = await this.request(this.contentUrl, { method: 'PUT', body });
    return {
      commitSha: data?.commit?.sha ?? null,
      contentSha: data?.content?.sha ?? null,
      htmlUrl: data?.content?.html_url ?? null,
    };
  }

  /** Read current SHA and create/update in sequence. A stale SHA raises a conflict. */
  async putVault(text, { message } = {}) {
    await this.verifyPrivateRepository({ requireWrite: true });
    const current = await this.readFile();
    return this.writeFile(text, { sha: current?.sha ?? null, message });
  }
}

// Shared schema v2, compatible with Edge 0.4.x. No external runtime dependencies.
function gmFetch(url, options={}) {
  if (new URL(url).origin !== 'https://api.github.com') throw new Error('禁止非 GitHub API 请求');
  if (location.protocol==='chrome-extension:' && typeof chrome!=='undefined' && chrome.runtime?.id) return fetch(url,{...options,redirect:'error',credentials:'omit'});
  return new Promise((resolve,reject)=>{
    GM_xmlhttpRequest({url,method:options.method||'GET',headers:options.headers,data:options.body,timeout:25000,anonymous:true,
      onload:r=>{if(r.finalUrl&&new URL(r.finalUrl).origin!=='https://api.github.com'){reject(new Error('GitHub API 重定向异常'));return;}resolve({ok:r.status>=200&&r.status<300,status:r.status,text:async()=>r.responseText});},
      onerror:()=>reject(new Error('GitHub 网络请求失败')),ontimeout:()=>reject(new Error('GitHub 请求超时')),onabort:()=>reject(new Error('请求取消'))});
  });
}
const isExtensionPage = () => typeof location!=='undefined' && location.protocol==='chrome-extension:' && typeof chrome!=='undefined' && !!chrome.runtime?.id;
const readGM = async (key, fallback=null) => { if(!isExtensionPage()) return GM_getValue(key,fallback); const k='unified:'+key; const data=await chrome.storage.local.get(k); if(data[k]!==undefined)return data[k]; if(key==='config') { const n=(await chrome.storage.local.get('luqiBookmarkSyncConfig')).luqiBookmarkSyncConfig; if(n?.githubEnabled)return n; } return fallback; };
const writeGM = async (key,value) => isExtensionPage()?chrome.storage.local.set({['unified:'+key]:value}):GM_setValue(key,value);
const liteStorage = {get:async key=>({[key]:await readGM(key)}),set:async values=>{for(const [k,v] of Object.entries(values)) await writeGM(k,v);}};
class LiteVault {
  constructor(config,pass,actor,storage=liteStorage,fetchImpl=gmFetch){
    this.pass=pass; this.actor=actor; this.storage=storage;
    this.client=new GitHubContentsClient({...config,fetchImpl});
    this.key='vault:'+JSON.stringify([config.owner.toLowerCase(),config.repo.toLowerCase(),config.branch,config.path]);
  }
  async get(){return (await this.storage.get(this.key))[this.key]||{history:[],pending:false};}
  async decode(text){return validateDocument(await decryptSnapshot(parseEnvelope(text),this.pass));}
  async encode(doc){return serializeEnvelope(await encryptSnapshot(doc,this.pass));}
  async local(){const state=await this.get();return state.envelope?this.decode(state.envelope):null;}
  async remote(){await this.client.verifyPrivateRepository();const file=await this.client.readFile();if(!file)return null;return {file,doc:await this.decode(file.text)};}
  async save(doc,pending,backup=null){const state=await this.get();const history=state.history||[];if(backup)history.push({id:crypto.randomUUID(),time:new Date().toISOString(),revision:backup.revision,envelope:await this.encode(backup)});await this.storage.set({[this.key]:{history:history.slice(-30),pending,envelope:await this.encode(doc)}});return doc;}
  async sync(){let local=await this.local();let state=await this.get();for(let i=0;i<3;i++){
    const remote=await this.remote();if(!remote)throw new Error('云端尚无 v2 数据，请先在 Edge 首次同步；不会创建或覆盖空库');
    if(local&&local.vaultId!==remote.doc.vaultId)throw new Error('云端书签库 ID 已改变，停止同步以保护本地数据');
    if(!local||!state.pending)return this.save(remote.doc,false,local&&JSON.stringify(local)!==JSON.stringify(remote.doc)?local:null);
    const merged=mergeDocuments(local,remote.doc);const text=await this.encode(merged);
    if(new TextEncoder().encode(text).length>1000000)throw new Error('同步文件超过 1 MB，已保留本地修改');
    try{await this.client.writeFile(text,{sha:remote.file.sha,message:'Bookmark Sync'});}catch(e){if(e instanceof GitHubConflictError&&i<2)continue;throw e;}
    return this.save(merged,false);
  }}
  async edit(fn){const before=await this.local();if(!before)throw new Error('请先同步书签');const next=fn(before,this.actor);return this.save(next,true,before);}
  async importEncrypted(text){const incoming=await this.decode(text);const local=await this.local();if(local&&local.vaultId!==incoming.vaultId)throw new Error('不同书签库，拒绝合并');return this.save(local?mergeDocuments(local,incoming):incoming,true,local);}
  async exportEncrypted(){const state=await this.get();if(!state.envelope)throw new Error('没有可导出的书签');return state.envelope;}
  async restore(id){const state=await this.get();const item=state.history.find(x=>x.id===id);if(!item)throw new Error('恢复点不存在');const old=await this.decode(item.envelope);return this.edit((doc,actorId)=>restoreDocumentVersion(doc,old,{actorId}));}
}

async function startLite(){
 const nativePage = location.protocol==='chrome-extension:' && location.pathname==='/manager/index.html' && typeof chrome!=='undefined' && !!chrome.runtime?.id;
 const dedicatedPage = location.origin==='https://luqiray.github.io' && ['/UserScripts/Bookmark-Sync/','/UserScripts/Bookmark-Sync/index.html'].includes(location.pathname);
 const legacyPage = location.origin==='https://example.com' && location.pathname==='/' && ['#bookmarks','#luqi-bookmarks'].includes(location.hash);
 if(!nativePage && ((!dedicatedPage&&!legacyPage)||window.top!==window.self))return;
 const host=document.createElement('div');host.style.cssText='position:fixed;inset:0;z-index:2147483647';document.documentElement.append(host);const root=host.attachShadow({mode:'closed'});
 const el=(tag,text,parent)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(parent)parent.append(n);return n;};
 const style=el('style',`*{box-sizing:border-box} [hidden]{display:none!important} :host{color-scheme:light dark} main{--bg:#f4f6fa;--card:#fff;--ink:#172033;--muted:#66758a;--line:#e4e9f1;--accent:#3467ec;--soft:#edf2ff;height:100%;overflow:auto;overscroll-behavior:contain;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:max(20px,env(safe-area-inset-top)) 16px max(32px,env(safe-area-inset-bottom));} section{max-width:640px;margin:auto} h1{font-size:32px;font-weight:750;letter-spacing:-1.4px;margin:8px 0 4px} h2{font-size:17px;margin:0 0 12px} p{margin:8px 0;line-height:1.5} .eyebrow{font-size:11px;font-weight:750;letter-spacing:2px;color:var(--accent)} .status{color:var(--muted);font-size:13px;margin:0 0 22px} .panel{background:var(--card);border:1px solid var(--line);border-radius:22px;padding:18px;margin:12px 0;box-shadow:0 5px 24px #18274b08} label{display:block;color:var(--muted);font-size:12px;font-weight:650;margin-top:12px} input,button,select{font:inherit;border:1px solid var(--line);border-radius:12px;padding:11px 13px;margin:4px 0;color:var(--ink);background:var(--card);min-height:44px} input,select{width:100%;font-size:16px} input:focus{outline:2px solid var(--accent);outline-offset:1px} button{cursor:pointer;font-weight:600;touch-action:manipulation} button:active{opacity:.65} .bar{display:flex;flex-wrap:wrap;gap:6px;margin:12px 0} .tabs{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));background:var(--card);border:1px solid var(--line);border-radius:16px;padding:4px;gap:3px;margin:14px 0} .tabs button{font-size:13px;padding:8px 2px;border:0;margin:0;background:transparent;color:var(--muted)} .tabs button[aria-pressed=true]{background:var(--soft);color:var(--accent)} .item{background:var(--card);border:1px solid var(--line);padding:14px 16px;border-radius:16px;margin:8px 0;overflow-wrap:anywhere} .item strong{font-size:16px;font-weight:650} .item button{font-size:13px;min-height:40px;padding:7px 12px;margin-right:6px} small{display:block;color:var(--muted);font-size:12px;margin:6px 0;overflow:hidden;text-overflow:ellipsis} a{color:var(--accent);text-decoration:none;font-weight:600;margin-right:12px} .primary{background:var(--accent);color:#fff;border-color:transparent} .panel>.primary{width:100%;margin-top:14px} .provider{padding:12px 0;border-top:1px solid var(--line)} .provider strong{font-size:15px} .provider p{font-size:13px;color:var(--muted)} .search{background:var(--card);border-radius:16px;padding:12px 16px} .empty{color:var(--muted);text-align:center;padding:30px 10px} @media(prefers-color-scheme:dark){main{--bg:#10141d;--card:#1b2230;--ink:#edf1f8;--muted:#a1aec2;--line:#303b4d;--accent:#83a5ff;--soft:#263552}.primary{background:#416de2;color:#fff}}`,root);
 const main=el('main',undefined,root),section=el('section',undefined,main);const eyebrow=el('div','BOOKMARK SYNC',section);eyebrow.className='eyebrow';el('h1','我的书签',section);const status=el('p','连接私有书签库，随时访问收藏。',section);status.className='status';status.setAttribute('role','status');
 const configBox=el('div',undefined,section), fields={};configBox.className='panel';el('h2','连接 GitHub',configBox);const existing=await readGM('config',{});
 for(const [k,label,def] of [['owner','GitHub 用户名',''],['repo','私有仓库','luqi-bookmark-vault'],['branch','分支','main'],['path','文件路径','bookmarks/shared-v2.enc.json'],['token','读写 Token',''],['pass','同步密码（至少 12 字符）','']]){el('label',label,configBox);const inp=el('input',undefined,configBox);inp.type=['token','pass'].includes(k)?'password':'text';inp.autocomplete='off';inp.autocapitalize='off';inp.spellcheck=false;inp.value=['pass','token'].includes(k)?'':existing[k]||def;if(k==='token'&&existing.token)inp.placeholder='已保存，留空沿用';fields[k]=inp;}
 let vault=null,doc=null,folder=ROOT_NODE_ID,view='bookmarks',busy=false;
 const bar=el('div',undefined,section);bar.className='bar';const tabs=el('div',undefined,section);tabs.className='tabs';const search=el('input',undefined,section);search.className='search';search.placeholder='搜索书签或网址';const list=el('div',undefined,section);const cloud=el('div',undefined,section);cloud.className='panel';cloud.hidden=true;el('h2','云端与备份',cloud);const gh=el('div',undefined,cloud);gh.className='provider';el('strong','GitHub · 自动双向同步',gh);el('p','使用私有仓库，修改后自动合并。',gh);const bd=el('div',undefined,cloud);bd.className='provider';el('strong','百度网盘 · 加密文件手动同步',bd);el('p','导出密文后保存到百度网盘；另一端下载同一文件再合并导入。尚未接入官方自动同步 API。',bd);const ic=el('div',undefined,cloud);ic.className='provider';el('strong','iCloud Drive · 加密文件手动同步',ic);el('p','通过系统文件选择器导入，或将导出的文件保存到 iCloud Drive。',ic);const cloudActions=el('div',undefined,cloud);cloudActions.className='bar';const controls=()=>{bar.hidden=!vault;tabs.hidden=!vault;search.hidden=!vault||view!=='bookmarks';cloud.hidden=!vault||view!=='cloud';list.hidden=!vault||view==='cloud';};
 function button(parent,label,fn,primary=false){const b=el('button',label,parent);if(primary)b.className='primary';b.addEventListener('click',e=>{if(!e.isTrusted||busy)return;busy=true;Promise.resolve().then(fn).catch(err=>{status.textContent=err.message;}).finally(()=>{busy=false;});});return b;}
 const show=async(msg)=>{doc=await vault.local();const state=await vault.get();status.textContent=(msg?msg+' · ':'')+`版本 ${doc?.revision??'—'} · ${state.pending?'待上传':'无待上传修改'}`;render();};
 async function sync(){try{await vault.sync();await show('同步完成');}catch(e){await show('同步失败：'+e.message);}}
 async function mutate(fn){await vault.edit(fn);await show('已保存到本机');await sync();}
 button(configBox,'连接 / 解锁',async()=>{const cfg={};for(const k of ['owner','repo','branch','path','token'])cfg[k]=fields[k].value.trim();cfg.token=cfg.token||existing.token||'';const pass=fields.pass.value;if(pass.length<12)throw new Error('密码至少 12 字符');if(!cfg.owner||!cfg.repo||!cfg.token)throw new Error('请填写仓库和 Token');let actor=await readGM('actor');if(!actor){actor='userscript-'+crypto.randomUUID();await writeGM('actor',actor);}const next=new LiteVault(cfg,pass,actor);await next.local();vault=next;fields.pass.value='';await writeGM('config',cfg);Object.assign(existing,cfg);fields.token.value='';configBox.hidden=true;controls();await show();await sync();},true);
 button(bar,'设置 / 锁定',async()=>{vault=null;doc=null;list.replaceChildren();configBox.hidden=false;fields.pass.value='';status.textContent='已锁定';controls();});
 button(cloudActions,'导入加密文件',async()=>{if(!vault)throw new Error('请先解锁');file.click();});
 const file=el('input',undefined,section);file.type='file';file.accept='.json,application/json';file.hidden=true;file.addEventListener('change',async()=>{if(!vault||busy||!file.files[0])return;busy=true;try{if(file.files[0].size>1000000)throw new Error('文件超过 1 MB');await vault.importEncrypted(await file.files[0].text());await show('已合并导入文件');await sync();}catch(e){status.textContent=e.message;}finally{file.value='';busy=false;}});
 button(cloudActions,'导出加密文件',async()=>{if(!vault)throw new Error('请先解锁');const blob=new Blob([await vault.exportEncrypted()],{type:'application/json'});const url=URL.createObjectURL(blob);const a=el('a','下载加密书签',cloudActions);a.href=url;a.download='shared-v2.enc.json';a.click();setTimeout(()=>{URL.revokeObjectURL(url);a.remove();},30000);});
 button(bar,'同步',async()=>{if(!vault)throw new Error('请先解锁');await sync();},true);
 for(const [v,t] of [['bookmarks','书签'],['trash','回收站'],['conflicts','冲突'],['history','历史'],['cloud','云端']]){const tab=button(tabs,t,async()=>{if(!vault)throw new Error('请先解锁');view=v;render();});tab.dataset.view=v;} const baiduLink=el('a','打开百度网盘',bd);baiduLink.href='https://pan.baidu.com/';baiduLink.target='_blank';baiduLink.rel='noopener noreferrer';
 button(bar,'＋ 添加书签',async()=>{if(!doc)throw new Error('请先同步');const url=prompt('网址（https://）');if(url===null)return;if(!isSafeToOpenBookmarkUrl(url))throw new Error('仅允许 HTTP(S) 网址');const title=prompt('标题',url);if(title===null)return;await mutate((d,actorId)=>addBookmark(d,{title,url,parentId:folder,order:nextOrder(d,folder),actorId}));});
 button(bar,'＋ 文件夹',async()=>{if(!doc)throw new Error('请先同步');const title=prompt('文件夹名称');if(!title)return;await mutate((d,actorId)=>addFolder(d,{title,parentId:folder,order:nextOrder(d,folder),actorId}));});
 function nextOrder(d,id){return Math.max(-1,...Object.values(d.nodes).filter(n=>n.parentId===id).map(n=>n.order||0))+1;}
 function visible(n){const seen=new Set();while(n){if(n.deleted||seen.has(n.id))return false;if(n.id===ROOT_NODE_ID)return true;seen.add(n.id);n=doc.nodes[n.parentId];}return false;}
 function render(){controls();for(const tab of tabs.children)tab.setAttribute('aria-pressed',String(tab.dataset.view===view));list.replaceChildren();if(view==='cloud')return;if(!doc||!vault)return;const nodes=Object.values(doc.nodes);if(!doc.nodes[folder]||!visible(doc.nodes[folder]))folder=ROOT_NODE_ID;
 if(view==='history'){const active=vault;active.get().then(s=>{if(view!=='history'||vault!==active)return;for(const h of [...s.history].reverse()){const r=el('div',undefined,list);r.className='item';el('p',`${h.time} · r${h.revision}`,r);button(r,'恢复此版本',async()=>{if(!confirm('恢复将生成新版本，并可能删除之后新增的书签。继续？'))return;await vault.sync();await vault.restore(h.id);await show('已建立恢复版本');await sync();});}if(!s.history.length)el('p','暂无恢复点',list);});return;}
 if(view==='conflicts'){for(const c of doc.conflicts.filter(c=>!c.resolved)){const r=el('div',undefined,list);r.className='item';el('strong',`${doc.nodes[c.nodeId]?.title||c.nodeId} · ${c.field}`,r);el('p',`当前：${JSON.stringify(c.winner)}\n另一版本：${JSON.stringify(c.loser)}`,r);for(const [choice,label] of [['winner','保留当前'],['loser','采用另一版本']])button(r,label,()=>mutate((d,actorId)=>resolveConflict(d,c.key,choice,{actorId})));}if(!list.children.length)el('p','暂无冲突',list);return;}
 if(view==='bookmarks'){const nav=el('div',undefined,list);el('strong',doc.nodes[folder]?.title||'根目录',nav);if(folder!==ROOT_NODE_ID)button(nav,'返回上一级',async()=>{folder=doc.nodes[folder].parentId;search.value='';render();});}
 const q=search.value.trim().toLowerCase();const rows=(view==='trash'?listDeletedNodes(doc):nodes.filter(n=>n.id!==ROOT_NODE_ID&&visible(n)&&(q?`${n.title} ${n.url||''}`.toLowerCase().includes(q):n.parentId===folder))).sort((a,b)=>(a.order||0)-(b.order||0));
 for(const n of rows){const r=el('div',undefined,list);r.className='item';el('strong',(n.type==='folder'?'📁 ':'')+(n.title||n.url),r);if(n.url)el('small',n.url,r);if(view==='trash'){button(r,'恢复',()=>mutate((d,actorId)=>restoreNode(d,n.id,{actorId})));continue;}
 if(n.type==='folder')button(r,'进入',async()=>{folder=n.id;search.value='';render();});else if(isSafeToOpenBookmarkUrl(n.url)){const a=el('a','打开',r);a.href=n.url;a.target='_blank';a.rel='noopener noreferrer';}
 button(r,'编辑',async()=>{const title=prompt('标题',n.title);if(title===null)return;const url=n.type==='bookmark'?prompt('网址',n.url):null;if(n.type==='bookmark'&&(url===null||!isSafeToOpenBookmarkUrl(url)))return;await mutate((d,actorId)=>{let next=updateNodeField(d,n.id,'title',title,{actorId});if(url!==null&&url!==n.url)next=updateNodeField(next,n.id,'url',url,{actorId});return next;});});
 button(r,'删除',async()=>{if(confirm('移入回收站？文件夹会包含子项。'))await mutate((d,actorId)=>deleteNode(d,n.id,{actorId}));});}
 if(!rows.length)el('p','没有书签',list);
 }
 controls();search.addEventListener('input',render);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&vault&&!busy){busy=true;sync().finally(()=>busy=false);}});
}

startLite().catch(e=>console.error("Bookmark Sync:",e.message));
})();
