/**
 * Canonical bookmark snapshot model shared by the Edge and Safari extensions.
 * The Edge tree is authoritative; node order and Edge IDs are preserved.
 */

export const SNAPSHOT_SCHEMA_VERSION = 1;
export const SNAPSHOT_SOURCE = 'microsoft-edge';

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
export function createSnapshot(edgeTree, { now = new Date() } = {}) {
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
export function validateSnapshot(snapshot) {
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
export function flattenBookmarks(snapshot) {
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
export function isSafeToOpenBookmarkUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

export function countNodes(snapshot) {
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
