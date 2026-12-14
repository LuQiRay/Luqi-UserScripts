/**
 * Multi-device bookmark document with stable IDs, field-level clocks and tombstones.
 * The document is provider-agnostic and safe to encrypt with crypto.js.
 */
import { validateSnapshot } from './bookmark-model.js';

export const COLLABORATIVE_SCHEMA_VERSION = 2;
export const ROOT_NODE_ID = 'luqi-root';
export const MERGE_CONFLICT_LIMIT = 500;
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

export function createEmptyDocument({ vaultId = crypto.randomUUID(), actorId, now = new Date() } = {}) {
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
export function documentFromSnapshot(snapshot, { actorId, previousDocument = null, now = new Date(), vaultId } = {}) {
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
export function bootstrapEdgeReplica(snapshot, remoteInput, { actorId, now = new Date() } = {}) {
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

export function validateDocument(document) {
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

export function mergeDocuments(leftInput, rightInput, { now = new Date() } = {}) {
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

export function updateNodeField(input, nodeId, field, value, { actorId, now = new Date() } = {}) {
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

export function addBookmark(input, { id = crypto.randomUUID(), title, url, parentId = ROOT_NODE_ID, order = 0, actorId, now = new Date() } = {}) {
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

export function addFolder(input, { id = crypto.randomUUID(), title, parentId = ROOT_NODE_ID, order = 0, actorId, now = new Date() } = {}) {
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

export function deleteNode(input, nodeId, { actorId, recursive = true, now = new Date() } = {}) {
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

export function restoreNode(input, nodeId, { actorId, recursive = true, now = new Date() } = {}) {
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

export function resolveConflict(input, conflictKey, choice, { actorId, now = new Date() } = {}) {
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
export function restoreDocumentVersion(currentInput, historicalInput, { actorId, now = new Date() } = {}) {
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

export function listDeletedNodes(input) {
  const document = validateDocument(clone(input));
  return Object.values(document.nodes).filter((node) => node.id !== ROOT_NODE_ID && node.deleted)
    .sort((a, b) => String(b.deletedAt ?? '').localeCompare(String(a.deletedAt ?? '')));
}

/** Build a nested snapshot-like tree for rendering; tombstones are omitted by default. */
export function documentToTree(input, { includeDeleted = false } = {}) {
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

export function migrateLegacySnapshot(snapshot, { actorId, now = new Date() } = {}) {
  return documentFromSnapshot(snapshot, { actorId, now, previousDocument: null, vaultId: 'luqi-legacy-edge-v1' });
}
