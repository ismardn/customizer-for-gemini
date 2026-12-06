(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiBookmarksTree) return;

  const ROOT_FOLDER_TITLE = 'Customizer for Gemini Sync';
  const LEGACY_ROOT_TITLES = ['•', 'Customizer for Gemini'];
  const SETTINGS_BOOKMARK_TITLE = 'Settings';
  const ROOT_ID_KEY = 'gem_bookmarks_root_id';

  function createBookmarksTree({ common, codec, onMutationStart, onMutationEnd }) {
    const {
      storageGet,
      storageSet,
      normalizeName,
      sanitizeTitle,
      isValidHexColor,
      isValidAccountKey,
      sanitizeAccountKey,
      getBookmarkAccountFolderTitle,
      parseAccountKeyFromBookmarkFolderTitle,
      parseGeminiConversationUrl: parseGeminiUrlBase,
      buildGeminiBookmarkUrl,
      pickDeterministicColor,
      generateFolderId
    } = common;

    const {
      ALL_SETTINGS_PREFIXES,
      isSettingsBookmarkUrl,
      stableStringify,
      buildQuotaPrefsSignature,
      buildSettingsSignature,
      extractFolderColors,
      encodeConfigBookmarkUrl,
      decodeConfigBookmarkUrl,
      isPreferredConfig
    } = codec;

    let cachedRootIds = new Set();
    let cachedManagedIds = new Set();

    function parseGeminiConversationUrl(rawUrl) {
      return parseGeminiUrlBase(rawUrl, ALL_SETTINGS_PREFIXES);
    }

    function indexSubtreeIds(subtree) {
      if (!subtree || !subtree.id) return;
      cachedRootIds.add(subtree.id);
      cachedManagedIds.add(subtree.id);
      const stack = [...(subtree.children || [])];
      while (stack.length > 0) {
        const node = stack.pop();
        if (!node || !node.id) continue;
        if (!node.url) {
          cachedManagedIds.add(node.id);
          if (Array.isArray(node.children)) {
            for (const ch of node.children) stack.push(ch);
          }
        } else if (isSettingsBookmarkUrl(node.url) || parseGeminiConversationUrl(node.url)) {
          cachedManagedIds.add(node.id);
        }
      }
    }

    function clearCachedIds() {
      cachedRootIds.clear();
      cachedManagedIds.clear();
    }

    function clearCachedManagedIds() {
      cachedManagedIds.clear();
    }

    function hasCachedRootId(id) {
      return cachedRootIds.has(id);
    }

    function deleteCachedRootId(id) {
      cachedRootIds.delete(id);
    }

    function deleteCachedManagedId(id) {
      cachedManagedIds.delete(id);
    }

    async function getPreferredRootParentId() {
      const tree = await chrome.bookmarks.getTree();
      const rootChildren = tree?.[0]?.children || [];
      const otherBookmarks =
        rootChildren.find((c) => c.folderType === 'other') ||
        rootChildren.find((c) => c.id === '2') ||
        rootChildren[1] ||
        rootChildren[0];
      return otherBookmarks ? otherBookmarks.id : '2';
    }

    function isStrictlyExtensionOnlySubtree(subtree) {
      if (!subtree || subtree.url) return false;
      for (const child of subtree.children || []) {
        if (child.url) {
          if (!isSettingsBookmarkUrl(child.url) && !parseGeminiConversationUrl(child.url)) {
            return false;
          }
          continue;
        }
        if (!parseAccountKeyFromBookmarkFolderTitle(child.title)) {
          return false;
        }
        for (const fNode of child.children || []) {
          if (fNode.url) {
            if (!parseGeminiConversationUrl(fNode.url)) return false;
            continue;
          }
          for (const leaf of fNode.children || []) {
            if (!leaf.url || !parseGeminiConversationUrl(leaf.url)) {
              return false;
            }
          }
        }
      }
      return true;
    }

    function isSubtreeVerifiedExtensionRoot(subtree, savedRootId) {
      if (!subtree || subtree.url) return false;
      const isExpectedTitle =
        subtree.title === ROOT_FOLDER_TITLE || LEGACY_ROOT_TITLES.includes(subtree.title);
      if (!isExpectedTitle && !(savedRootId && subtree.id === savedRootId)) {
        return false;
      }

      const children = subtree.children || [];
      if (children.length === 0) {
        return Boolean(savedRootId && subtree.id === savedRootId);
      }

      if (children.some((c) => isSettingsBookmarkUrl(c.url))) {
        return true;
      }

      const accSubfolders = children.filter(
        (c) => !c.url && Boolean(parseAccountKeyFromBookmarkFolderTitle(c.title))
      );
      if (accSubfolders.length > 0) {
        const hasAnyGeminiLink = accSubfolders.some((accNode) =>
          (accNode.children || []).some(
            (fNode) =>
              !fNode.url &&
              (fNode.children || []).some((ch) => ch.url && parseGeminiConversationUrl(ch.url))
          )
        );
        if (hasAnyGeminiLink || (savedRootId && subtree.id === savedRootId)) {
          return true;
        }
        const nonExtensionDirectLinks = children.some(
          (c) => c.url && !isSettingsBookmarkUrl(c.url) && !parseGeminiConversationUrl(c.url)
        );
        if (!nonExtensionDirectLinks && isStrictlyExtensionOnlySubtree(subtree)) return true;
      }

      return false;
    }

    async function findSyncRootSubtrees() {
      if (!chrome.bookmarks) return [];
      const localMeta = await storageGet(chrome.storage.local, [ROOT_ID_KEY]);
      const savedRootId = typeof localMeta[ROOT_ID_KEY] === 'string' ? localMeta[ROOT_ID_KEY] : null;

      const candidatesById = new Map();
      const titlesToSearch = [ROOT_FOLDER_TITLE, ...LEGACY_ROOT_TITLES];
      for (const title of titlesToSearch) {
        try {
          const results = await chrome.bookmarks.search({ title });
          for (const n of results || []) {
            if (!n.url && n.title === title) {
              candidatesById.set(n.id, n);
            }
          }
        } catch (_) {}
      }

      if (savedRootId && !candidatesById.has(savedRootId)) {
        try {
          const nodes = await chrome.bookmarks.get(savedRootId);
          if (nodes?.[0] && !nodes[0].url) {
            candidatesById.set(nodes[0].id, nodes[0]);
          }
        } catch (_) {}
      }

      const verifiedSubtrees = [];
      for (const candidate of candidatesById.values()) {
        try {
          const res = await chrome.bookmarks.getSubTree(candidate.id);
          const subtree = res?.[0];
          if (subtree && isSubtreeVerifiedExtensionRoot(subtree, savedRootId)) {
            verifiedSubtrees.push(subtree);
          }
        } catch (_) {}
      }

      verifiedSubtrees.sort((a, b) => {
        const aScore = (a.title === ROOT_FOLDER_TITLE ? 2 : 0) + (a.id === savedRootId ? 1 : 0);
        const bScore = (b.title === ROOT_FOLDER_TITLE ? 2 : 0) + (b.id === savedRootId ? 1 : 0);
        return bScore - aScore;
      });

      cachedRootIds = new Set();
      cachedManagedIds = new Set();
      for (const st of verifiedSubtrees) {
        indexSubtreeIds(st);
      }

      return verifiedSubtrees;
    }

    async function findOrCreatePrimaryRoot(createIfMissing = false) {
      const subtrees = await findSyncRootSubtrees();
      if (subtrees.length > 0) {
        let primary = subtrees[0];
        const duplicates = subtrees.slice(1);

        if (LEGACY_ROOT_TITLES.includes(primary.title)) {
          onMutationStart();
          try {
            const otherId = await getPreferredRootParentId();
            if (primary.parentId !== otherId) {
              await chrome.bookmarks.move(primary.id, { parentId: otherId });
            }
            await chrome.bookmarks.update(primary.id, { title: ROOT_FOLDER_TITLE });
            const refreshed = await chrome.bookmarks.getSubTree(primary.id);
            if (refreshed?.[0]) primary = refreshed[0];
          } catch (_) {
          } finally {
            onMutationEnd(400);
          }
        }

        await storageSet(chrome.storage.local, { [ROOT_ID_KEY]: primary.id });
        cachedRootIds.add(primary.id);
        cachedManagedIds.add(primary.id);
        return { primary, duplicates };
      }

      if (!createIfMissing) {
        return { primary: null, duplicates: [] };
      }

      const parentId = await getPreferredRootParentId();
      onMutationStart();
      try {
        const created = await chrome.bookmarks.create({
          parentId,
          title: ROOT_FOLDER_TITLE
        });
        created.children = [];
        await storageSet(chrome.storage.local, { [ROOT_ID_KEY]: created.id });
        cachedRootIds.add(created.id);
        cachedManagedIds.add(created.id);
        return { primary: created, duplicates: [] };
      } finally {
        onMutationEnd(400);
      }
    }

    function extractAccountsFromSubtrees(subtrees, existingStorageAccounts = {}) {
      const accounts = {};
      let newestConfig = null;

      for (const subtree of subtrees) {
        for (const child of subtree.children || []) {
          if (child.url && isSettingsBookmarkUrl(child.url)) {
            const decoded = decodeConfigBookmarkUrl(child.url);
            if (isPreferredConfig(decoded, newestConfig)) {
              newestConfig = decoded;
            }
          }
        }
      }

      const remoteColors = newestConfig?.folderColors || {};

      for (const subtree of subtrees) {
        for (const accNode of subtree.children || []) {
          if (accNode.url) continue;
          const acc = parseAccountKeyFromBookmarkFolderTitle(accNode.title);
          if (!acc) continue;

          if (!accounts[acc]) {
            accounts[acc] = { folders: [] };
          }

          const existingFolders = existingStorageAccounts[acc]?.folders || [];
          const existingByName = new Map();
          for (const ef of existingFolders) {
            existingByName.set(normalizeName(ef.name), ef);
          }

          const folderNodes = (accNode.children || []).filter((n) => !n.url);
          for (const fNode of folderNodes) {
            const folderName = sanitizeTitle(fNode.title, 60) || 'Folder';
            const normKey = normalizeName(folderName);

            let targetFolder = accounts[acc].folders.find(
              (f) => normalizeName(f.name) === normKey
            );
            if (!targetFolder) {
              const matchedExisting = existingByName.get(normKey);
              const remoteColor = remoteColors[acc]?.[normKey];
              const color = isValidHexColor(remoteColor)
                ? remoteColor
                : matchedExisting && isValidHexColor(matchedExisting.color)
                  ? matchedExisting.color
                  : pickDeterministicColor(folderName, accounts[acc].folders.length);

              targetFolder = {
                id: matchedExisting ? matchedExisting.id : generateFolderId(),
                acc,
                name: folderName,
                color,
                items: []
              };
              accounts[acc].folders.push(targetFolder);
            }

            const seenIds = new Set(targetFolder.items.map((it) => it.id));
            for (const chatNode of fNode.children || []) {
              if (!chatNode.url) continue;
              const parsed = parseGeminiConversationUrl(chatNode.url);
              if (!parsed || seenIds.has(parsed.id)) continue;
              seenIds.add(parsed.id);
              targetFolder.items.push({
                id: parsed.id,
                title: sanitizeTitle(chatNode.title, 90) || 'Untitled chat',
                path: parsed.path
              });
            }
          }
        }
      }

      return { accounts, remoteConfig: newestConfig };
    }

    async function readFromBookmarks(existingStorageAccounts = {}) {
      const { primary, duplicates } = await findOrCreatePrimaryRoot(false);
      if (!primary) {
        return { found: false, accounts: {}, remoteConfig: null, duplicates: [] };
      }
      const allRoots = [primary, ...duplicates];
      const { accounts, remoteConfig } = extractAccountsFromSubtrees(
        allRoots,
        existingStorageAccounts
      );
      return { found: true, accounts, remoteConfig, primary, duplicates };
    }

    function mergeAccountsData(storageAccounts, bookmarkAccounts) {
      const merged = {};
      const allAccs = new Set([
        ...Object.keys(storageAccounts || {}),
        ...Object.keys(bookmarkAccounts || {})
      ]);

      for (const acc of allAccs) {
        const sFolders = storageAccounts?.[acc]?.folders || [];
        const bFolders = bookmarkAccounts?.[acc]?.folders || [];

        const mergedFolders = [];
        const byNormName = new Map();

        for (const sf of sFolders) {
          const clone = {
            ...sf,
            items: sf.items.map((it) => ({ ...it }))
          };
          mergedFolders.push(clone);
          byNormName.set(normalizeName(clone.name), clone);
        }

        for (const bf of bFolders) {
          const key = normalizeName(bf.name);
          const existing = byNormName.get(key);
          if (!existing) {
            const clone = {
              ...bf,
              items: bf.items.map((it) => ({ ...it }))
            };
            mergedFolders.push(clone);
            byNormName.set(key, clone);
          } else {
            const seenIds = new Set(existing.items.map((it) => it.id));
            for (const bit of bf.items) {
              if (!seenIds.has(bit.id)) {
                seenIds.add(bit.id);
                existing.items.push({ ...bit });
              }
            }
          }
        }

        merged[acc] = { folders: mergedFolders };
      }

      return merged;
    }

    function folderContainsPersonalBookmarks(folderNode) {
      if (!folderNode || folderNode.url) return false;
      for (const ch of folderNode.children || []) {
        if (!ch.url) return true;
        if (!parseGeminiConversationUrl(ch.url) && !isSettingsBookmarkUrl(ch.url)) {
          return true;
        }
      }
      return false;
    }

    async function reconcileBookmarks(accounts, settingsToSave, updatedAt, quotaPrefsToSave = null) {
      const { primary, duplicates } = await findOrCreatePrimaryRoot(true);
      if (!primary) return false;

      onMutationStart();
      try {
        for (const dup of duplicates) {
          if (!isStrictlyExtensionOnlySubtree(dup)) continue;
          try {
            await chrome.bookmarks.removeTree(dup.id);
          } catch (_) {}
        }

        const rootSubtree = (await chrome.bookmarks.getSubTree(primary.id))?.[0];
        const rootChildren = rootSubtree?.children || [];
        const existingAccNodes = rootChildren.filter((n) => !n.url);
        const existingConfigNodes = rootChildren.filter((n) => isSettingsBookmarkUrl(n.url));

        const accNodeByKey = new Map();
        const duplicateAccNodes = [];
        for (const node of existingAccNodes) {
          const key = parseAccountKeyFromBookmarkFolderTitle(node.title);
          if (!key) continue;
          const desiredTitle = getBookmarkAccountFolderTitle(key);
          const existing = accNodeByKey.get(key);
          if (!existing) {
            accNodeByKey.set(key, node);
          } else if (node.title === desiredTitle && existing.title !== desiredTitle) {
            duplicateAccNodes.push(existing);
            accNodeByKey.set(key, node);
          } else {
            duplicateAccNodes.push(node);
          }
        }

        for (const dupAcc of duplicateAccNodes) {
          const hasPersonal = (dupAcc.children || []).some((ch) =>
            ch.url ? !parseGeminiConversationUrl(ch.url) : folderContainsPersonalBookmarks(ch)
          );
          if (!hasPersonal) {
            try {
              await chrome.bookmarks.removeTree(dupAcc.id);
            } catch (_) {}
          }
        }

        const targetAccs = Object.keys(accounts)
          .filter((a) => isValidAccountKey(a))
          .map((a) => sanitizeAccountKey(a));
        const targetAccSet = new Set(targetAccs);

        for (const [acc, node] of accNodeByKey.entries()) {
          if (!targetAccSet.has(acc) || (accounts[acc]?.folders || []).length === 0) {
            const hasPersonal = (node.children || []).some((ch) =>
              ch.url ? !parseGeminiConversationUrl(ch.url) : folderContainsPersonalBookmarks(ch)
            );
            if (!hasPersonal) {
              try {
                await chrome.bookmarks.removeTree(node.id);
                accNodeByKey.delete(acc);
              } catch (_) {}
            }
          }
        }

        for (const acc of targetAccs) {
          const targetFolders = accounts[acc]?.folders || [];
          if (targetFolders.length === 0) continue;

          const desiredAccTitle = getBookmarkAccountFolderTitle(acc);
          let accNode = accNodeByKey.get(acc);
          if (!accNode) {
            accNode = await chrome.bookmarks.create({
              parentId: primary.id,
              title: desiredAccTitle
            });
            accNode.children = [];
          } else if (accNode.title !== desiredAccTitle) {
            await chrome.bookmarks.update(accNode.id, { title: desiredAccTitle });
            accNode.title = desiredAccTitle;
          }

          const existingFolderNodes = (accNode.children || []).filter((n) => !n.url);
          const liveFolderOrderIds = existingFolderNodes.map((n) => n.id);
          const usedFolderNodeIds = new Set();

          for (let fIdx = 0; fIdx < targetFolders.length; fIdx++) {
            const folder = targetFolders[fIdx];
            const targetNorm = normalizeName(folder.name);

            let fNode = existingFolderNodes.find(
              (n) => !usedFolderNodeIds.has(n.id) && normalizeName(n.title) === targetNorm
            );

            if (!fNode) {
              fNode = await chrome.bookmarks.create({
                parentId: accNode.id,
                index: fIdx,
                title: folder.name
              });
              fNode.children = [];
              liveFolderOrderIds.splice(fIdx, 0, fNode.id);
            } else {
              if (fNode.title !== folder.name) {
                await chrome.bookmarks.update(fNode.id, { title: folder.name });
              }
              const curLiveIdx = liveFolderOrderIds.indexOf(fNode.id);
              if (curLiveIdx !== fIdx) {
                try {
                  await chrome.bookmarks.move(fNode.id, { parentId: accNode.id, index: fIdx });
                  if (curLiveIdx !== -1) liveFolderOrderIds.splice(curLiveIdx, 1);
                  liveFolderOrderIds.splice(fIdx, 0, fNode.id);
                } catch (_) {}
              }
            }
            usedFolderNodeIds.add(fNode.id);

            const existingChatNodes = (fNode.children || []).filter((n) => Boolean(n.url));
            const existingByConvId = new Map();
            const duplicateGeminiNodes = [];
            const liveChatOrderIds = existingChatNodes.map((n) => n.id);

            for (const cn of existingChatNodes) {
              const parsed = parseGeminiConversationUrl(cn.url);
              if (!parsed) continue;
              if (!existingByConvId.has(parsed.id)) {
                existingByConvId.set(parsed.id, cn);
              } else {
                duplicateGeminiNodes.push(cn);
              }
            }

            const targetConvIds = new Set(folder.items.map((it) => it.id));

            for (const cn of duplicateGeminiNodes) {
              try {
                await chrome.bookmarks.remove(cn.id);
                const idx = liveChatOrderIds.indexOf(cn.id);
                if (idx !== -1) liveChatOrderIds.splice(idx, 1);
              } catch (_) {}
            }
            for (const [cid, cn] of existingByConvId.entries()) {
              if (!targetConvIds.has(cid)) {
                try {
                  await chrome.bookmarks.remove(cn.id);
                  existingByConvId.delete(cid);
                  const idx = liveChatOrderIds.indexOf(cn.id);
                  if (idx !== -1) liveChatOrderIds.splice(idx, 1);
                } catch (_) {}
              }
            }

            for (let cIdx = 0; cIdx < folder.items.length; cIdx++) {
              const item = folder.items[cIdx];
              const desiredUrl = buildGeminiBookmarkUrl(acc, item.path, item.id);
              if (!desiredUrl) continue;
              const desiredTitle = item.title || 'Untitled chat';
              const existingNode = existingByConvId.get(item.id);

              if (!existingNode) {
                const createdChat = await chrome.bookmarks.create({
                  parentId: fNode.id,
                  index: cIdx,
                  title: desiredTitle,
                  url: desiredUrl
                });
                liveChatOrderIds.splice(cIdx, 0, createdChat.id);
              } else {
                if (existingNode.title !== desiredTitle || existingNode.url !== desiredUrl) {
                  await chrome.bookmarks.update(existingNode.id, {
                    title: desiredTitle,
                    url: desiredUrl
                  });
                }
                const curLiveIdx = liveChatOrderIds.indexOf(existingNode.id);
                if (curLiveIdx !== cIdx) {
                  try {
                    await chrome.bookmarks.move(existingNode.id, {
                      parentId: fNode.id,
                      index: cIdx
                    });
                    if (curLiveIdx !== -1) liveChatOrderIds.splice(curLiveIdx, 1);
                    liveChatOrderIds.splice(cIdx, 0, existingNode.id);
                  } catch (_) {}
                }
              }
            }
          }

          for (const oldNode of existingFolderNodes) {
            if (!usedFolderNodeIds.has(oldNode.id) && !folderContainsPersonalBookmarks(oldNode)) {
              try {
                await chrome.bookmarks.removeTree(oldNode.id);
              } catch (_) {}
            }
          }
        }

        if (settingsToSave) {
          const folderColors = extractFolderColors(accounts);
          let primaryConfigNode = null;
          let existingDecoded = null;
          for (const cfgNode of existingConfigNodes) {
            const decoded = decodeConfigBookmarkUrl(cfgNode.url);
            if (!primaryConfigNode || isPreferredConfig(decoded, existingDecoded)) {
              primaryConfigNode = cfgNode;
              existingDecoded = decoded;
            }
          }

          for (const dupCfg of existingConfigNodes) {
            if (primaryConfigNode && dupCfg.id === primaryConfigNode.id) continue;
            try {
              await chrome.bookmarks.remove(dupCfg.id);
            } catch (_) {}
          }

          const desiredSettingsSig = buildSettingsSignature(settingsToSave);
          const existingSettingsSig = existingDecoded?.settings
            ? buildSettingsSignature(existingDecoded.settings)
            : '';
          const desiredQuotaSig = quotaPrefsToSave ? buildQuotaPrefsSignature(quotaPrefsToSave) : '';
          const existingQuotaSig = existingDecoded?.quotaPrefs
            ? buildQuotaPrefsSignature(existingDecoded.quotaPrefs)
            : '';
          const desiredColorsSig = stableStringify(folderColors);
          const existingColorsSig = stableStringify(existingDecoded?.folderColors || {});
          const normalizedUpdatedAt =
            Number.isFinite(updatedAt) && updatedAt >= 0 ? Math.floor(updatedAt) : Date.now();

          const contentChanged =
            !primaryConfigNode ||
            !existingDecoded ||
            Boolean(existingDecoded.isLegacyPrefix) ||
            Boolean(existingDecoded.isLegacyEncoding) ||
            (existingDecoded.updatedAt === 0 && normalizedUpdatedAt > 0) ||
            desiredSettingsSig !== existingSettingsSig ||
            desiredQuotaSig !== existingQuotaSig ||
            desiredColorsSig !== existingColorsSig;

          let activeConfigNode = primaryConfigNode;
          if (contentChanged) {
            const desiredUrl = encodeConfigBookmarkUrl({
              settings: settingsToSave,
              quotaPrefs: quotaPrefsToSave,
              folderColors,
              updatedAt: normalizedUpdatedAt
            });
            if (desiredUrl) {
              if (!activeConfigNode) {
                activeConfigNode = await chrome.bookmarks.create({
                  parentId: primary.id,
                  index: 0,
                  title: SETTINGS_BOOKMARK_TITLE,
                  url: desiredUrl
                });
              } else {
                activeConfigNode = await chrome.bookmarks.update(activeConfigNode.id, {
                  title: SETTINGS_BOOKMARK_TITLE,
                  url: desiredUrl
                });
              }
            }
          } else if (activeConfigNode && activeConfigNode.title !== SETTINGS_BOOKMARK_TITLE) {
            activeConfigNode = await chrome.bookmarks.update(activeConfigNode.id, {
              title: SETTINGS_BOOKMARK_TITLE
            });
          }

          if (activeConfigNode && activeConfigNode.index !== 0) {
            try {
              await chrome.bookmarks.move(activeConfigNode.id, {
                parentId: primary.id,
                index: 0
              });
            } catch (_) {}
          }
        }

        try {
          const refreshed = await chrome.bookmarks.getSubTree(primary.id);
          cachedRootIds = new Set();
          cachedManagedIds = new Set();
          if (refreshed?.[0]) indexSubtreeIds(refreshed[0]);
        } catch (_) {}

        return true;
      } finally {
        onMutationEnd(450);
      }
    }

    async function isAnyBookmarkIdInsideSyncRoot(candidateIds) {
      if (!chrome.bookmarks) return false;
      const validIds = candidateIds.filter((id) => typeof id === 'string' && id.length > 0);
      if (validIds.length === 0) return false;

      for (const id of validIds) {
        if (cachedManagedIds.has(id)) return true;
      }

      if (cachedRootIds.size === 0) {
        await findSyncRootSubtrees();
        for (const id of validIds) {
          if (cachedManagedIds.has(id)) return true;
        }
      }

      if (cachedRootIds.size === 0) return false;

      for (const startId of validIds) {
        let currentId = startId;
        let depth = 0;
        while (currentId && depth < 5) {
          if (cachedRootIds.has(currentId) || cachedManagedIds.has(currentId)) {
            return true;
          }
          try {
            const nodes = await chrome.bookmarks.get(currentId);
            currentId = nodes?.[0]?.parentId || null;
          } catch (_) {
            currentId = null;
          }
          depth++;
        }
      }
      return false;
    }

    return {
      findSyncRootSubtrees,
      findOrCreatePrimaryRoot,
      extractAccountsFromSubtrees,
      readFromBookmarks,
      mergeAccountsData,
      reconcileBookmarks,
      isAnyBookmarkIdInsideSyncRoot,
      clearCachedIds,
      clearCachedManagedIds,
      hasCachedRootId,
      deleteCachedRootId,
      deleteCachedManagedId
    };
  }

  globalRoot.GeminiBookmarksTree = {
    ROOT_FOLDER_TITLE,
    LEGACY_ROOT_TITLES,
    SETTINGS_BOOKMARK_TITLE,
    ROOT_ID_KEY,
    createBookmarksTree
  };
})();
