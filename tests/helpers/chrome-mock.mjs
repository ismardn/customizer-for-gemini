/**
 * Faithful in-memory mock of Chrome Extension APIs used by Customizer for Gemini:
 * - chrome.runtime (lastError)
 * - chrome.permissions (contains, onAdded, onRemoved)
 * - chrome.storage (local, sync, onChanged)
 * - chrome.bookmarks (tree CRUD, search, move, events)
 */

function deepClone(val) {
  if (val === undefined) return undefined;
  return JSON.parse(JSON.stringify(val));
}

function createEventEmitter() {
  const listeners = new Set();
  return {
    addListener(fn) {
      if (typeof fn === 'function') listeners.add(fn);
    },
    removeListener(fn) {
      listeners.delete(fn);
    },
    hasListener(fn) {
      return listeners.has(fn);
    },
    emit(...args) {
      for (const fn of Array.from(listeners)) {
        fn(...args);
      }
    },
    clear() {
      listeners.clear();
    }
  };
}

function createStorageArea(areaName, initialData, onChangedEmitter) {
  const store = new Map();
  if (initialData && typeof initialData === 'object') {
    for (const [k, v] of Object.entries(initialData)) {
      store.set(k, deepClone(v));
    }
  }

  return {
    _store: store,
    dump() {
      const out = {};
      for (const [k, v] of store.entries()) {
        out[k] = deepClone(v);
      }
      return out;
    },
    get(keys, callback) {
      const result = {};
      if (keys === null || keys === undefined) {
        for (const [k, v] of store.entries()) {
          result[k] = deepClone(v);
        }
      } else if (typeof keys === 'string') {
        if (store.has(keys)) result[keys] = deepClone(store.get(keys));
      } else if (Array.isArray(keys)) {
        for (const k of keys) {
          if (store.has(k)) result[k] = deepClone(store.get(k));
        }
      } else if (typeof keys === 'object') {
        for (const [k, defaultVal] of Object.entries(keys)) {
          result[k] = store.has(k) ? deepClone(store.get(k)) : deepClone(defaultVal);
        }
      }
      if (typeof callback === 'function') {
        callback(result);
        return;
      }
      return Promise.resolve(result);
    },
    set(items, callback) {
      const changes = {};
      if (items && typeof items === 'object') {
        for (const [k, nextRaw] of Object.entries(items)) {
          if (nextRaw === undefined) continue;
          const hadOld = store.has(k);
          const oldValue = hadOld ? deepClone(store.get(k)) : undefined;
          const newValue = deepClone(nextRaw);
          store.set(k, newValue);
          changes[k] = hadOld ? { oldValue, newValue: deepClone(newValue) } : { newValue: deepClone(newValue) };
        }
      }
      if (typeof callback === 'function') {
        callback();
      }
      if (Object.keys(changes).length > 0) {
        onChangedEmitter.emit(changes, areaName);
      }
      if (typeof callback !== 'function') {
        return Promise.resolve();
      }
    },
    remove(keys, callback) {
      const keyList = Array.isArray(keys) ? keys : [keys];
      const changes = {};
      for (const k of keyList) {
        if (store.has(k)) {
          const oldValue = deepClone(store.get(k));
          store.delete(k);
          changes[k] = { oldValue };
        }
      }
      if (typeof callback === 'function') {
        callback();
      }
      if (Object.keys(changes).length > 0) {
        onChangedEmitter.emit(changes, areaName);
      }
      if (typeof callback !== 'function') {
        return Promise.resolve();
      }
    },
    clear(callback) {
      const changes = {};
      for (const [k, v] of store.entries()) {
        changes[k] = { oldValue: deepClone(v) };
      }
      store.clear();
      if (typeof callback === 'function') {
        callback();
      }
      if (Object.keys(changes).length > 0) {
        onChangedEmitter.emit(changes, areaName);
      }
      if (typeof callback !== 'function') {
        return Promise.resolve();
      }
    }
  };
}

function createBookmarksApi() {
  let nextId = 10;
  const nodes = new Map();

  const onCreated = createEventEmitter();
  const onChanged = createEventEmitter();
  const onMoved = createEventEmitter();
  const onRemoved = createEventEmitter();

  function addRawNode({ id, parentId, title = '', url, folderType, index }) {
    const node = {
      id: String(id),
      title: String(title)
    };
    if (parentId !== undefined) node.parentId = String(parentId);
    if (url !== undefined) {
      node.url = String(url);
    } else {
      node.children = [];
    }
    if (folderType) node.folderType = folderType;
    nodes.set(node.id, node);

    if (parentId !== undefined) {
      const parent = nodes.get(String(parentId));
      if (!parent || !Array.isArray(parent.children)) {
        throw new Error(`Parent folder ${parentId} not found`);
      }
      const insertAt =
        typeof index === 'number' && index >= 0 && index <= parent.children.length
          ? index
          : parent.children.length;
      parent.children.splice(insertAt, 0, node);
      reindexChildren(parent);
    }
    return node;
  }

  function reindexChildren(parent) {
    if (!parent || !Array.isArray(parent.children)) return;
    parent.children.forEach((child, idx) => {
      child.index = idx;
      child.parentId = parent.id;
    });
  }

  function toShallowNode(node) {
    const out = {
      id: node.id,
      title: node.title
    };
    if (node.parentId !== undefined) out.parentId = node.parentId;
    if (node.index !== undefined) out.index = node.index;
    if (node.url !== undefined) out.url = node.url;
    if (node.folderType !== undefined) out.folderType = node.folderType;
    return out;
  }

  function toSubtree(node) {
    const out = toShallowNode(node);
    if (Array.isArray(node.children)) {
      out.children = node.children.map((c) => toSubtree(c));
    }
    return out;
  }

  function deleteNodeRecursive(node) {
    if (Array.isArray(node.children)) {
      for (const child of [...node.children]) {
        deleteNodeRecursive(child);
      }
    }
    nodes.delete(node.id);
  }

  // Standard Chrome root structure: 0 -> [1 (Bookmarks Bar), 2 (Other Bookmarks)]
  addRawNode({ id: '0', title: '' });
  addRawNode({ id: '1', parentId: '0', title: 'Bookmarks Bar', folderType: 'bookmarks-bar' });
  addRawNode({ id: '2', parentId: '0', title: 'Other Bookmarks', folderType: 'other' });

  return {
    onCreated,
    onChanged,
    onMoved,
    onRemoved,

    async getTree() {
      return [toSubtree(nodes.get('0'))];
    },

    async get(idOrIds) {
      const ids = Array.isArray(idOrIds) ? idOrIds : [idOrIds];
      const results = [];
      for (const id of ids) {
        const node = nodes.get(String(id));
        if (!node) throw new Error(`Bookmark ${id} not found`);
        results.push(toShallowNode(node));
      }
      return results;
    },

    async getSubTree(id) {
      const node = nodes.get(String(id));
      if (!node) throw new Error(`Bookmark ${id} not found`);
      return [toSubtree(node)];
    },

    async search(query) {
      const results = [];
      for (const node of nodes.values()) {
        if (node.id === '0') continue;
        if (typeof query === 'string') {
          const q = query.toLowerCase();
          if (
            node.title.toLowerCase().includes(q) ||
            (node.url && node.url.toLowerCase().includes(q))
          ) {
            results.push(toShallowNode(node));
          }
        } else if (query && typeof query === 'object') {
          if (query.title !== undefined && node.title !== query.title) continue;
          if (query.url !== undefined && node.url !== query.url) continue;
          results.push(toShallowNode(node));
        }
      }
      return results;
    },

    async create({ parentId = '1', index, title = '', url } = {}) {
      const id = String(nextId++);
      const node = addRawNode({ id, parentId, index, title, url });
      const snapshot = toShallowNode(node);
      onCreated.emit(snapshot.id, snapshot);
      return snapshot;
    },

    async update(id, changes = {}) {
      const node = nodes.get(String(id));
      if (!node) throw new Error(`Bookmark ${id} not found`);
      if (changes.title !== undefined) node.title = String(changes.title);
      if (changes.url !== undefined && node.url !== undefined) {
        node.url = String(changes.url);
      }
      const snapshot = toShallowNode(node);
      onChanged.emit(snapshot.id, { title: snapshot.title, url: snapshot.url });
      return snapshot;
    },

    async move(id, { parentId, index } = {}) {
      const node = nodes.get(String(id));
      if (!node) throw new Error(`Bookmark ${id} not found`);
      const oldParentId = node.parentId;
      const oldIndex = node.index;
      const oldParent = nodes.get(oldParentId);
      const targetParentId = parentId !== undefined ? String(parentId) : oldParentId;
      const targetParent = nodes.get(targetParentId);
      if (!targetParent || !Array.isArray(targetParent.children)) {
        throw new Error(`Target parent ${targetParentId} not found`);
      }

      if (oldParent && Array.isArray(oldParent.children)) {
        const curIdx = oldParent.children.indexOf(node);
        if (curIdx !== -1) oldParent.children.splice(curIdx, 1);
        reindexChildren(oldParent);
      }

      const insertAt =
        typeof index === 'number' && index >= 0 && index <= targetParent.children.length
          ? index
          : targetParent.children.length;
      targetParent.children.splice(insertAt, 0, node);
      reindexChildren(targetParent);

      onMoved.emit(node.id, {
        parentId: targetParent.id,
        index: node.index,
        oldParentId,
        oldIndex
      });
      return toShallowNode(node);
    },

    async remove(id) {
      const node = nodes.get(String(id));
      if (!node) throw new Error(`Bookmark ${id} not found`);
      if (Array.isArray(node.children) && node.children.length > 0) {
        throw new Error('Cannot remove non-empty folder with remove(); use removeTree()');
      }
      const parentId = node.parentId;
      const index = node.index;
      const parent = nodes.get(parentId);
      const snapshot = toSubtree(node);
      if (parent && Array.isArray(parent.children)) {
        const idx = parent.children.indexOf(node);
        if (idx !== -1) parent.children.splice(idx, 1);
        reindexChildren(parent);
      }
      nodes.delete(node.id);
      onRemoved.emit(snapshot.id, { parentId, index, node: snapshot });
    },

    async removeTree(id) {
      const node = nodes.get(String(id));
      if (!node) throw new Error(`Bookmark ${id} not found`);
      const parentId = node.parentId;
      const index = node.index;
      const parent = nodes.get(parentId);
      const snapshot = toSubtree(node);
      if (parent && Array.isArray(parent.children)) {
        const idx = parent.children.indexOf(node);
        if (idx !== -1) parent.children.splice(idx, 1);
        reindexChildren(parent);
      }
      deleteNodeRecursive(node);
      onRemoved.emit(snapshot.id, { parentId, index, node: snapshot });
    }
  };
}

export function createChromeMock({
  localStorage = {},
  syncStorage = {},
  bookmarksPermissionGranted = true,
  includeBookmarksApi = true
} = {}) {
  const storageOnChanged = createEventEmitter();
  const permissionsOnAdded = createEventEmitter();
  const permissionsOnRemoved = createEventEmitter();

  const grantedPermissions = new Set(bookmarksPermissionGranted ? ['bookmarks'] : []);

  const chrome = {
    runtime: {
      lastError: null
    },
    storage: {
      local: createStorageArea('local', localStorage, storageOnChanged),
      sync: createStorageArea('sync', syncStorage, storageOnChanged),
      onChanged: storageOnChanged
    },
    permissions: {
      contains(query, callback) {
        const requested = query?.permissions || [];
        const ok = requested.every((p) => grantedPermissions.has(p));
        if (typeof callback === 'function') {
          callback(ok);
          return;
        }
        return Promise.resolve(ok);
      },
      onAdded: permissionsOnAdded,
      onRemoved: permissionsOnRemoved,
      _grant(perm) {
        grantedPermissions.add(perm);
        permissionsOnAdded.emit({ permissions: [perm] });
      },
      _revoke(perm) {
        grantedPermissions.delete(perm);
        permissionsOnRemoved.emit({ permissions: [perm] });
      }
    }
  };

  if (includeBookmarksApi) {
    chrome.bookmarks = createBookmarksApi();
  }

  return chrome;
}
