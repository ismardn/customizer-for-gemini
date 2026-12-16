(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiPopupModules) return;

  function initPopupModules(ctx) {
    const {
      settingsLib,
      foldersCommon,
      ensureFoldersSettings,
      ensureSidebarCleanup,
      saveSettings,
      switchTab,
      renderCustomizerUI
    } = ctx;

    const bubblesDisabledBanner = document.getElementById('bubbles-disabled-banner');
    const usageDisabledBanner = document.getElementById('usage-disabled-banner');
    const modelsDisabledBanner = document.getElementById('models-disabled-banner');
    const enableBubblesModuleBtn = document.getElementById('enable-bubbles-module-btn');
    const enableUsageModuleBtn = document.getElementById('enable-usage-module-btn');
    const enableModelsModuleBtn = document.getElementById('enable-models-module-btn');

    const modBubblesEnabledInput = document.getElementById('mod-bubbles-enabled');
    const modUsageEnabledInput = document.getElementById('mod-usage-enabled');
    const modModelsEnabledInput = document.getElementById('mod-models-enabled');
    const modForkEnabledInput = document.getElementById('mod-fork-enabled');
    const modForkAutoRenameInput = document.getElementById('mod-fork-auto-rename');
    const modForkNestedModeSelect = document.getElementById('mod-fork-nested-mode');
    const modHideResponseActionsInput = document.getElementById('mod-hide-response-actions');
    const forkOptionsRow = document.getElementById('fork-options-row');
    const forkNestedModeRow = document.getElementById('fork-nested-mode-row');
    const hideActionsOptionsRow = document.getElementById('hide-actions-options-row');
    const modFoldersEnabledInput = document.getElementById('mod-folders-enabled');
    const foldersOptionsRow = document.getElementById('folders-options-row');
    const foldersHideFiledInput = document.getElementById('folders-hide-filed');
    const foldersBookmarksPermRow = document.getElementById('folders-bookmarks-perm-row');
    const foldersGrantBookmarksBtn = document.getElementById('folders-grant-bookmarks-btn');
    const foldersBookmarksSyncRow = document.getElementById('folders-bookmarks-sync-row');
    const foldersBookmarksSyncInput = document.getElementById('folders-bookmarks-sync');
    const foldersSyncNowBtn = document.getElementById('folders-sync-now-btn');

    let hasBookmarksPermission = false;
    const foldersExportBtn = document.getElementById('folders-export-btn');
    const foldersImportBtn = document.getElementById('folders-import-btn');
    const foldersImportFile = document.getElementById('folders-import-file');
    const foldersBackupMeta = document.getElementById('folders-backup-meta');
    const modSidebarCleanupInput = document.getElementById('mod-sidebar-cleanup-enabled');
    const sidebarCleanupOptionsEl = document.getElementById('sidebar-cleanup-options');
    const sbHideNotebooksInput = document.getElementById('sb-hide-notebooks');
    const sbHideExtraNavInput = document.getElementById('sb-hide-extra-nav');
    const sbHideActivityInput = document.getElementById('sb-hide-activity');
    const sbHideLocationInput = document.getElementById('sb-hide-location');
    const modHideDisclaimerInput = document.getElementById('mod-hide-disclaimer-enabled');
    const gotoAppearanceBtn = document.getElementById('goto-appearance-btn');
    const gotoQuotaBtn = document.getElementById('goto-quota-btn');
    const gotoModelsBtn = document.getElementById('goto-models-btn');
    const resetAllBtn = document.getElementById('reset-all-btn');

    function getFolderSyncStorage() {
      if (ctx.foldersCommon && typeof ctx.foldersCommon.getFolderStorage === 'function') {
        return ctx.foldersCommon.getFolderStorage();
      }
      return chrome.storage && chrome.storage.sync ? chrome.storage.sync : chrome.storage.local;
    }

    function renderModuleStates() {
      const s = ctx.currentSettings;
      const bubblesEnabled = s.modules.bubbleStylingEnabled;
      const usageEnabled = s.modules.usageTrackerEnabled;
      const modelsEnabled = s.modules.modelSwitcherEnabled !== false;
      const forkEnabled = s.modules.quickForkEnabled !== false;
      const autoRenameModal = s.fork?.autoRenameModal !== false;
      const nestedTitleMode = s.fork?.nestedTitleMode === 'replace' ? 'replace' : 'chain';
      const hideResponseActions = Boolean(s.fork?.hideResponseActions);
      const foldersEnabled = s.modules.foldersEnabled !== false;
      const hideFiledInRecents = Boolean(s.folders?.hideFiledInRecents);
      const bookmarksSyncEnabled = Boolean(s.folders?.bookmarksSyncEnabled);
      const sidebarCleanupEnabled = Boolean(s.modules.sidebarCleanupEnabled);
      const sbCfg = s.sidebarCleanup || {
        hideNotebooks: true,
        hideExtraNav: true,
        hideActivity: false,
        hideLocation: false
      };

      modBubblesEnabledInput.checked = bubblesEnabled;
      modUsageEnabledInput.checked = usageEnabled;
      if (modModelsEnabledInput) modModelsEnabledInput.checked = modelsEnabled;
      if (modForkEnabledInput) modForkEnabledInput.checked = forkEnabled;
      if (modForkAutoRenameInput) {
        modForkAutoRenameInput.checked = autoRenameModal;
        modForkAutoRenameInput.disabled = !forkEnabled;
      }
      const nestedModeActive = forkEnabled && autoRenameModal;
      if (modForkNestedModeSelect) {
        modForkNestedModeSelect.value = nestedTitleMode;
        modForkNestedModeSelect.disabled = !nestedModeActive;
      }
      if (modHideResponseActionsInput) {
        modHideResponseActionsInput.checked = forkEnabled && hideResponseActions;
        modHideResponseActionsInput.disabled = !forkEnabled;
      }
      if (forkOptionsRow) {
        forkOptionsRow.style.opacity = forkEnabled ? '1' : '0.48';
        forkOptionsRow.style.pointerEvents = forkEnabled ? '' : 'none';
      }
      if (forkNestedModeRow) {
        forkNestedModeRow.style.opacity = nestedModeActive ? '1' : '0.48';
        forkNestedModeRow.style.pointerEvents = nestedModeActive ? '' : 'none';
      }
      if (hideActionsOptionsRow) {
        hideActionsOptionsRow.style.opacity = forkEnabled ? '1' : '0.48';
        hideActionsOptionsRow.style.pointerEvents = forkEnabled ? '' : 'none';
      }

      if (modFoldersEnabledInput) modFoldersEnabledInput.checked = foldersEnabled;
      if (foldersHideFiledInput) {
        foldersHideFiledInput.checked = hideFiledInRecents;
        foldersHideFiledInput.disabled = !foldersEnabled;
      }
      if (foldersBookmarksPermRow) {
        foldersBookmarksPermRow.style.display = hasBookmarksPermission ? 'none' : 'flex';
      }
      if (foldersGrantBookmarksBtn) {
        foldersGrantBookmarksBtn.disabled = !foldersEnabled;
      }
      if (foldersBookmarksSyncRow) {
        foldersBookmarksSyncRow.style.display = hasBookmarksPermission ? 'flex' : 'none';
      }
      if (foldersBookmarksSyncInput) {
        foldersBookmarksSyncInput.checked = hasBookmarksPermission && bookmarksSyncEnabled;
        foldersBookmarksSyncInput.disabled = !foldersEnabled || !hasBookmarksPermission;
      }
      if (foldersSyncNowBtn) {
        foldersSyncNowBtn.style.display =
          foldersEnabled && hasBookmarksPermission && bookmarksSyncEnabled ? 'inline-flex' : 'none';
      }
      if (foldersOptionsRow) {
        foldersOptionsRow.style.opacity = foldersEnabled ? '1' : '0.48';
      }

      if (modSidebarCleanupInput) modSidebarCleanupInput.checked = sidebarCleanupEnabled;
      if (sbHideNotebooksInput) sbHideNotebooksInput.checked = sbCfg.hideNotebooks !== false;
      if (sbHideExtraNavInput) sbHideExtraNavInput.checked = sbCfg.hideExtraNav !== false;
      if (sbHideActivityInput) sbHideActivityInput.checked = Boolean(sbCfg.hideActivity);
      if (sbHideLocationInput) sbHideLocationInput.checked = Boolean(sbCfg.hideLocation);
      if (sidebarCleanupOptionsEl) {
        sidebarCleanupOptionsEl.style.opacity = sidebarCleanupEnabled ? '1' : '0.48';
      }
      if (modHideDisclaimerInput) {
        modHideDisclaimerInput.checked = Boolean(s.modules.hideDisclaimerEnabled);
      }

      bubblesDisabledBanner.classList.toggle('visible', !bubblesEnabled);
      usageDisabledBanner.classList.toggle('visible', !usageEnabled);
      if (modelsDisabledBanner) {
        modelsDisabledBanner.classList.toggle('visible', !modelsEnabled);
      }
    }

    function refreshFoldersBackupSummary() {
      if (!foldersBackupMeta) return;
      getFolderSyncStorage().get(null, (all) => {
        if (chrome.runtime.lastError || !all) return;
        const folderKeys = Object.keys(all).filter((k) => k.startsWith('gem_f_item_'));
        let totalChats = 0;
        for (const k of folderKeys) {
          if (Array.isArray(all[k]?.items)) totalChats += all[k].items.length;
        }
        if (folderKeys.length > 0) {
          const syncSuffix = ctx.currentSettings.folders?.bookmarksSyncEnabled
            ? ' • Bookmarks sync ON'
            : '';
          foldersBackupMeta.textContent = `${folderKeys.length} folder${folderKeys.length > 1 ? 's' : ''}, ${totalChats} filed chat${totalChats > 1 ? 's' : ''} saved${syncSuffix}.`;
        } else {
          foldersBackupMeta.textContent = ctx.currentSettings.folders?.bookmarksSyncEnabled
            ? 'Bookmarks sync ON — click + in Gemini’s sidebar or Sync.'
            : 'No folders yet — click + in Gemini’s sidebar to create one.';
        }
      });
    }

    function triggerBookmarksSync(mode = 'merge', { silent = false } = {}) {
      if (!silent && foldersBackupMeta) {
        foldersBackupMeta.textContent = 'Syncing with Bookmarks…';
      }
      chrome.runtime.sendMessage({ action: 'SYNC_FOLDERS_BOOKMARKS', mode }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          if (!silent && foldersBackupMeta) {
            foldersBackupMeta.textContent = resp?.error
              ? `Sync error: ${resp.error}`
              : 'Could not sync with Bookmarks.';
          }
          return;
        }
        if (resp.settingsUpdated) {
          chrome.storage.local.get(
            [settingsLib.STORAGE_KEY, 'refreshInterval', 'promptRefreshThreshold'],
            (res) => {
              if (chrome.runtime.lastError || !res) return;
              if (res[settingsLib.STORAGE_KEY]) {
                const activeTab = ctx.currentSettings.ui?.activePopupTab;
                ctx.currentSettings = settingsLib.mergeSettings(res[settingsLib.STORAGE_KEY]);
                if (activeTab && ctx.currentSettings.ui) {
                  ctx.currentSettings.ui.activePopupTab = activeTab;
                }
                renderCustomizerUI();
              }
              if (res.refreshInterval !== undefined && ctx.modules.quota?.intervalSelectElement) {
                ctx.modules.quota.intervalSelectElement.value = String(res.refreshInterval);
              }
              if (
                res.promptRefreshThreshold !== undefined &&
                ctx.modules.quota?.promptSelectElement
              ) {
                ctx.modules.quota.promptSelectElement.value = String(res.promptRefreshThreshold);
              }
            }
          );
        }
        if (silent) {
          refreshFoldersBackupSummary();
          return;
        }
        if (foldersBackupMeta) {
          const fc = typeof resp.folderCount === 'number' ? resp.folderCount : null;
          const cc = typeof resp.chatCount === 'number' ? resp.chatCount : null;
          const cfgNote = resp.settingsUpdated ? ' + settings' : '';
          foldersBackupMeta.textContent =
            fc !== null
              ? `Synced with Bookmarks (${fc} folder${fc === 1 ? '' : 's'}, ${cc} chat${cc === 1 ? '' : 's'}${cfgNote})!`
              : 'Synced with Bookmarks!';
          setTimeout(refreshFoldersBackupSummary, 2400);
        }
      });
    }

    function checkInitialBookmarksPermission() {
      if (!chrome.permissions?.contains) {
        hasBookmarksPermission = Boolean(chrome.bookmarks);
        renderModuleStates();
        refreshFoldersBackupSummary();
        return;
      }
      chrome.permissions.contains({ permissions: ['bookmarks'] }, (granted) => {
        const isGranted = Boolean(!chrome.runtime.lastError && granted);
        hasBookmarksPermission = isGranted;
        if (!isGranted && ctx.currentSettings.folders?.bookmarksSyncEnabled) {
          ctx.currentSettings.folders.bookmarksSyncEnabled = false;
          renderModuleStates();
          saveSettings(true, { isDeviceLocalOnly: true });
          refreshFoldersBackupSummary();
          return;
        }
        renderModuleStates();
        refreshFoldersBackupSummary();
        if (isGranted && ctx.currentSettings.folders?.bookmarksSyncEnabled) {
          triggerBookmarksSync('pull', { silent: true });
        }
      });
    }

    if (chrome.permissions?.onAdded) {
      chrome.permissions.onAdded.addListener((permissions) => {
        if (permissions?.permissions?.includes('bookmarks')) {
          hasBookmarksPermission = true;
          renderModuleStates();
        }
      });
    }

    if (chrome.permissions?.onRemoved) {
      chrome.permissions.onRemoved.addListener((permissions) => {
        if (permissions?.permissions?.includes('bookmarks')) {
          hasBookmarksPermission = false;
          if (ctx.currentSettings.folders?.bookmarksSyncEnabled) {
            ctx.currentSettings.folders.bookmarksSyncEnabled = false;
            saveSettings(true, { isDeviceLocalOnly: true });
          }
          renderModuleStates();
          refreshFoldersBackupSummary();
        }
      });
    }

    // --- Event Listeners ---
    enableBubblesModuleBtn?.addEventListener('click', () => {
      ctx.currentSettings.modules.bubbleStylingEnabled = true;
      renderCustomizerUI();
      saveSettings(true);
    });

    enableUsageModuleBtn?.addEventListener('click', () => {
      ctx.currentSettings.modules.usageTrackerEnabled = true;
      renderCustomizerUI();
      saveSettings(true);
    });

    enableModelsModuleBtn?.addEventListener('click', () => {
      ctx.currentSettings.modules.modelSwitcherEnabled = true;
      renderCustomizerUI();
      saveSettings(true);
    });

    modBubblesEnabledInput?.addEventListener('change', () => {
      ctx.currentSettings.modules.bubbleStylingEnabled = modBubblesEnabledInput.checked;
      renderCustomizerUI();
      saveSettings(true);
    });

    modUsageEnabledInput?.addEventListener('change', () => {
      ctx.currentSettings.modules.usageTrackerEnabled = modUsageEnabledInput.checked;
      renderCustomizerUI();
      saveSettings(true);
    });

    modModelsEnabledInput?.addEventListener('change', () => {
      ctx.currentSettings.modules.modelSwitcherEnabled = modModelsEnabledInput.checked;
      renderCustomizerUI();
      saveSettings(true);
    });

    modForkEnabledInput?.addEventListener('change', () => {
      ctx.currentSettings.modules.quickForkEnabled = modForkEnabledInput.checked;
      renderCustomizerUI();
      saveSettings(true);
    });

    function ensureForkSettings() {
      if (!ctx.currentSettings.fork) {
        ctx.currentSettings.fork = {
          autoRenameModal: true,
          nestedTitleMode: 'chain',
          hideResponseActions: false
        };
      }
      return ctx.currentSettings.fork;
    }

    modForkAutoRenameInput?.addEventListener('change', () => {
      ensureForkSettings().autoRenameModal = modForkAutoRenameInput.checked;
      renderCustomizerUI();
      saveSettings(true);
    });

    modForkNestedModeSelect?.addEventListener('change', () => {
      ensureForkSettings().nestedTitleMode =
        modForkNestedModeSelect.value === 'replace' ? 'replace' : 'chain';
      renderCustomizerUI();
      saveSettings(true);
    });

    modHideResponseActionsInput?.addEventListener('change', () => {
      ensureForkSettings().hideResponseActions = modHideResponseActionsInput.checked;
      renderCustomizerUI();
      saveSettings(true);
    });

    modFoldersEnabledInput?.addEventListener('change', () => {
      ctx.currentSettings.modules.foldersEnabled = modFoldersEnabledInput.checked;
      renderModuleStates();
      saveSettings(true);
    });

    foldersHideFiledInput?.addEventListener('change', () => {
      ensureFoldersSettings().hideFiledInRecents = foldersHideFiledInput.checked;
      renderModuleStates();
      saveSettings(true);
    });

    foldersGrantBookmarksBtn?.addEventListener('click', () => {
      if (!chrome.permissions || !chrome.permissions.request) {
        if (foldersBackupMeta) foldersBackupMeta.textContent = 'Bookmarks API unavailable.';
        return;
      }

      chrome.permissions.request({ permissions: ['bookmarks'] }, (granted) => {
        if (chrome.runtime.lastError || !granted) {
          hasBookmarksPermission = false;
          renderModuleStates();
          if (foldersBackupMeta) {
            foldersBackupMeta.textContent = 'Bookmarks permission not granted.';
          }
          return;
        }

        hasBookmarksPermission = true;
        renderModuleStates();
        if (foldersBackupMeta) {
          foldersBackupMeta.textContent = 'Bookmarks access granted — you can now enable sync.';
          setTimeout(refreshFoldersBackupSummary, 2400);
        }
      });
    });

    foldersBookmarksSyncInput?.addEventListener('change', () => {
      const wantsEnable = foldersBookmarksSyncInput.checked;
      if (!wantsEnable) {
        ensureFoldersSettings().bookmarksSyncEnabled = false;
        renderModuleStates();
        saveSettings(true, { isDeviceLocalOnly: true });
        refreshFoldersBackupSummary();
        return;
      }

      const enableSyncNow = () => {
        hasBookmarksPermission = true;
        ensureFoldersSettings().bookmarksSyncEnabled = true;
        renderModuleStates();
        ctx.currentSettings.schemaVersion = settingsLib.version;
        ctx.ignorePopupSettingsEchoUntil = Date.now() + 500;
        chrome.storage.local.set({ [settingsLib.STORAGE_KEY]: ctx.currentSettings }, () => {
          void chrome.runtime.lastError;
          triggerBookmarksSync('merge');
        });
      };

      if (hasBookmarksPermission) {
        if (chrome.permissions?.contains) {
          chrome.permissions.contains({ permissions: ['bookmarks'] }, (granted) => {
            if (!chrome.runtime.lastError && granted) {
              enableSyncNow();
              return;
            }
            hasBookmarksPermission = false;
            foldersBookmarksSyncInput.checked = false;
            ensureFoldersSettings().bookmarksSyncEnabled = false;
            renderModuleStates();
            saveSettings(true, { isDeviceLocalOnly: true });
            if (foldersBackupMeta) {
              foldersBackupMeta.textContent = 'Bookmarks permission required — click Grant access.';
            }
          });
        } else {
          enableSyncNow();
        }
        return;
      }

      foldersBookmarksSyncInput.checked = false;
      renderModuleStates();
    });

    foldersSyncNowBtn?.addEventListener('click', () => {
      triggerBookmarksSync('merge');
    });

    foldersExportBtn?.addEventListener('click', () => {
      getFolderSyncStorage().get(null, (all) => {
        if (chrome.runtime.lastError || !all) return;
        const backup = {
          version: 1,
          exportedAt: new Date().toISOString(),
          data: {}
        };
        for (const [k, v] of Object.entries(all)) {
          const isMeta = foldersCommon
            ? foldersCommon.isMetaKey(k)
            : k.startsWith('gem_f_meta_u') ||
              k.startsWith('gem_f_meta_a_') ||
              k.startsWith('gem_f_meta_e_');
          if (isMeta && v && Array.isArray(v.order)) {
            const safeAcc = foldersCommon ? foldersCommon.parseAccountKeyFromMetaKey(k) : null;
            const exportKey =
              safeAcc && foldersCommon ? foldersCommon.getMetaKeyForAccount(safeAcc) : k;
            const prevOrder = Array.isArray(backup.data[exportKey]?.order)
              ? backup.data[exportKey].order
              : [];
            backup.data[exportKey] = {
              v: 1,
              order: [...new Set([...prevOrder, ...v.order])]
            };
          } else if (k.startsWith('gem_f_item_') && v && typeof v === 'object') {
            backup.data[k] = foldersCommon
              ? { ...v, acc: foldersCommon.sanitizeAccountKey(v.acc) }
              : v;
          }
        }
        const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'customizer-for-gemini-folders.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (foldersBackupMeta) {
          foldersBackupMeta.textContent = 'Folders backup exported!';
          setTimeout(refreshFoldersBackupSummary, 2000);
        }
      });
    });

    if (foldersImportBtn && foldersImportFile) {
      foldersImportBtn.addEventListener('click', () => {
        foldersImportFile.value = '';
        foldersImportFile.click();
      });

      foldersImportFile.addEventListener('change', () => {
        const file = foldersImportFile.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const parsed = JSON.parse(String(reader.result || '{}'));
            if (!foldersCommon || typeof foldersCommon.mergeImportedFoldersPayload !== 'function') {
              if (foldersBackupMeta) foldersBackupMeta.textContent = 'Import helper unavailable.';
              return;
            }

            const syncArea = getFolderSyncStorage();
            syncArea.get(null, (existingAll) => {
              if (chrome.runtime.lastError) {
                if (foldersBackupMeta) {
                  foldersBackupMeta.textContent = 'Could not read existing folders.';
                }
                return;
              }

              const { payload, importedFolders, importedChats, skippedOversizedChats } =
                foldersCommon.mergeImportedFoldersPayload(existingAll || {}, parsed);

              if (importedFolders === 0) {
                if (foldersBackupMeta) {
                  foldersBackupMeta.textContent = 'Invalid or empty folders JSON file.';
                }
                return;
              }

              if (Object.keys(payload).length === 0) {
                if (foldersBackupMeta) {
                  foldersBackupMeta.textContent =
                    skippedOversizedChats > 0
                      ? `No new chats imported (${skippedOversizedChats} skipped: 8 KB folder limit).`
                      : 'All imported folders and chats are already present.';
                  setTimeout(refreshFoldersBackupSummary, 2400);
                }
                return;
              }

              syncArea.set(payload, () => {
                if (chrome.runtime.lastError) {
                  if (foldersBackupMeta) {
                    foldersBackupMeta.textContent = 'Import failed (storage quota exceeded).';
                  }
                  return;
                }
                if (foldersBackupMeta) {
                  const folderPart = `${importedFolders} folder${importedFolders === 1 ? '' : 's'}`;
                  const chatPart = `${importedChats} chat${importedChats === 1 ? '' : 's'}`;
                  const skipPart =
                    skippedOversizedChats > 0
                      ? ` (${skippedOversizedChats} skipped: 8 KB limit)`
                      : '';
                  foldersBackupMeta.textContent = `Merged ${folderPart}, ${chatPart}${skipPart}!`;
                  setTimeout(refreshFoldersBackupSummary, 2600);
                }
              });
            });
          } catch (_) {
            if (foldersBackupMeta) foldersBackupMeta.textContent = 'Could not parse JSON file.';
          }
        };
        reader.readAsText(file);
      });
    }

    modSidebarCleanupInput?.addEventListener('change', () => {
      ctx.currentSettings.modules.sidebarCleanupEnabled = modSidebarCleanupInput.checked;
      renderModuleStates();
      saveSettings(true);
    });

    modHideDisclaimerInput?.addEventListener('change', () => {
      ctx.currentSettings.modules.hideDisclaimerEnabled = modHideDisclaimerInput.checked;
      renderModuleStates();
      saveSettings(true);
    });

    for (const [el, key] of [
      [sbHideNotebooksInput, 'hideNotebooks'],
      [sbHideExtraNavInput, 'hideExtraNav'],
      [sbHideActivityInput, 'hideActivity'],
      [sbHideLocationInput, 'hideLocation']
    ]) {
      if (!el) continue;
      el.addEventListener('change', () => {
        const cfg = ensureSidebarCleanup();
        cfg[key] = el.checked;
        if (el.checked) {
          ctx.currentSettings.modules.sidebarCleanupEnabled = true;
        }
        renderModuleStates();
        saveSettings(true);
      });
    }

    gotoAppearanceBtn?.addEventListener('click', () => switchTab('appearance', true));
    gotoQuotaBtn?.addEventListener('click', () => switchTab('quota', true));
    gotoModelsBtn?.addEventListener('click', () => switchTab('models', true));

    let resetBtnTimer = null;
    if (resetAllBtn) {
      const defaultResetBtnLabel = resetAllBtn.textContent || 'Reset all customizations';
      resetAllBtn.addEventListener('click', () => {
        const activeTab = ctx.currentSettings.ui.activePopupTab;
        ctx.isCustomModelMode = false;
        ctx.currentSettings = settingsLib.cloneDefaults();
        ctx.currentSettings.ui.activePopupTab = activeTab;
        renderCustomizerUI();
        saveSettings(true);

        if (resetBtnTimer) clearTimeout(resetBtnTimer);
        resetAllBtn.textContent = 'Reset complete!';
        resetBtnTimer = setTimeout(() => {
          resetBtnTimer = null;
          resetAllBtn.textContent = defaultResetBtnLabel;
        }, 1500);
      });
    }

    const api = {
      renderModuleStates,
      refreshFoldersBackupSummary,
      triggerBookmarksSync,
      checkInitialBookmarksPermission
    };
    ctx.modules.modulesTab = api;
    return api;
  }

  globalRoot.GeminiPopupModules = {
    initPopupModules
  };
})();
