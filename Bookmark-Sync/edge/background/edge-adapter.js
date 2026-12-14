import { ROOT_NODE_ID, validateDocument } from '../shared/collaborative-bookmarks.js';

function flattenCurrentTree(tree) {
  const map = new Map();
  function visit(node, depth = 0) {
    map.set(String(node.id), { ...node, depth });
    for (const child of node.children ?? []) visit(child, depth + 1);
  }
  for (const root of tree) visit(root);
  return map;
}

function getDepth(document, node) {
  let depth = 0;
  let current = node;
  const seen = new Set();
  while (current?.parentId && current.parentId !== ROOT_NODE_ID) {
    if (seen.has(current.id)) throw new Error('Bookmark folder cycle detected');
    seen.add(current.id);
    current = document.nodes[current.parentId];
    depth += 1;
  }
  return depth;
}

/** Apply the merged shared document into Edge. Events are suppressed by the caller. */
export async function applyDocumentToEdge(input, chromeApi = globalThis.chrome) {
  const document = validateDocument(structuredClone(input));
  if (!chromeApi?.bookmarks?.getTree) throw new Error('Edge bookmarks API unavailable');
  const [tree] = await chromeApi.bookmarks.getTree();
  const rootId = String(tree.id);
  const current = flattenCurrentTree([tree]);
  const root = document.nodes[ROOT_NODE_ID];
  root.sourceIds = { ...(root.sourceIds ?? {}), edge: rootId };
  const liveNodes = Object.values(document.nodes)
    .filter((node) => node.id !== ROOT_NODE_ID && !node.deleted)
    .sort((a, b) => getDepth(document, a) - getDepth(document, b) || (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
  const edgeIdByNodeId = new Map([[ROOT_NODE_ID, rootId]]);

  for (const node of liveNodes) {
    if (!document.nodes[node.parentId] || document.nodes[node.parentId].deleted) throw new Error(`Parent folder is deleted for ${node.title}`);
    const parentEdgeId = edgeIdByNodeId.get(node.parentId) ?? document.nodes[node.parentId]?.sourceIds?.edge;
    if (!parentEdgeId) throw new Error(`Parent folder is not available for ${node.title}`);
    const existingEdgeId = node.sourceIds?.edge ? String(node.sourceIds.edge) : null;
    const existing = existingEdgeId ? current.get(existingEdgeId) : null;
    let actualId;

    if (existing && ((node.type === 'folder') === Array.isArray(existing.children) || (node.type === 'bookmark') === (typeof existing.url === 'string'))) {
      actualId = existingEdgeId;
      const patch = {};
      if (existing.title !== node.title) patch.title = node.title;
      if (node.type === 'bookmark' && existing.url !== node.url) patch.url = node.url;
      if (Object.keys(patch).length) await chromeApi.bookmarks.update(actualId, patch);
      if (String(existing.parentId ?? rootId) !== String(parentEdgeId) || Number(existing.index ?? -1) !== Number(node.order ?? 0)) {
        await chromeApi.bookmarks.move(actualId, { parentId: String(parentEdgeId), index: Math.max(0, Math.floor(node.order ?? 0)) });
      }
    } else {
      const details = { parentId: String(parentEdgeId), title: node.title };
      if (node.type === 'bookmark') details.url = node.url;
      const created = await chromeApi.bookmarks.create(details);
      actualId = String(created.id);
    }
    node.sourceIds = { ...(node.sourceIds ?? {}), edge: actualId };
    edgeIdByNodeId.set(node.id, actualId);
    current.set(actualId, { id: actualId, parentId: String(parentEdgeId), title: node.title, url: node.type === 'bookmark' ? node.url : undefined, children: node.type === 'folder' ? [] : undefined, index: node.order });
  }

  // Remove only explicit tombstones. Remove a deleted folder once; removeTree handles descendants.
  const deleted = Object.values(document.nodes)
    .filter((node) => node.id !== ROOT_NODE_ID && node.deleted && node.sourceIds?.edge && current.has(String(node.sourceIds.edge)))
    .sort((a, b) => getDepth(document, a) - getDepth(document, b));
  const deletedIds = new Set(deleted.map((node) => node.id));
  for (const node of deleted) {
    let ancestor = document.nodes[node.parentId];
    let coveredByDeletedFolder = false;
    while (ancestor && ancestor.id !== ROOT_NODE_ID) {
      if (deletedIds.has(ancestor.id) && ancestor.type === 'folder') { coveredByDeletedFolder = true; break; }
      ancestor = document.nodes[ancestor.parentId];
    }
    if (coveredByDeletedFolder) continue;
    const edgeId = String(node.sourceIds.edge);
    const existing = current.get(edgeId);
    if (!existing) continue;
    if (Array.isArray(existing.children)) await chromeApi.bookmarks.removeTree(edgeId);
    else await chromeApi.bookmarks.remove(edgeId);
    current.delete(edgeId);
  }
  return document;
}
