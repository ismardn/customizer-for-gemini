document.addEventListener('DOMContentLoaded', () => {
  const ctx = window.GeminiPopupState.createPopupState();
  const appearance = window.GeminiPopupAppearance.initPopupAppearance(ctx);
  const quota = window.GeminiPopupQuota.initPopupQuota(ctx);
  const models = window.GeminiPopupModels.initPopupModels(ctx);
  const modulesTab = window.GeminiPopupModules.initPopupModules(ctx);
  const devTab = window.GeminiPopupDev ? window.GeminiPopupDev.initPopupDev(ctx) : null;

  const { settingsLib } = ctx;

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;

    if (
      changes[settingsLib.STORAGE_KEY]?.newValue &&
      Date.now() >= ctx.ignorePopupSettingsEchoUntil
    ) {
      const activeTab = ctx.currentSettings.ui?.activePopupTab;
      ctx.currentSettings = settingsLib.mergeSettings(changes[settingsLib.STORAGE_KEY].newValue);
      if (activeTab && ctx.currentSettings.ui) {
        ctx.currentSettings.ui.activePopupTab = activeTab;
      }
      ctx.renderCustomizerUI();
    }

    if (changes.refreshInterval && changes.refreshInterval.newValue !== undefined) {
      quota.intervalSelectElement.value = String(changes.refreshInterval.newValue);
    }

    if (changes.promptRefreshThreshold && changes.promptRefreshThreshold.newValue !== undefined) {
      quota.promptSelectElement.value = String(changes.promptRefreshThreshold.newValue);
      quota.renderQuotaModelOverridesUI();
    }

    if (changes.discoveredGeminiModels) {
      ctx.discoveredCatalog = changes.discoveredGeminiModels.newValue || null;
      models.renderModelsUI();
      quota.renderQuotaModelOverridesUI();
    }

    const hasUsageChange = Object.keys(changes).some(
      (key) => key.startsWith('usage_') || key === 'last_active_account'
    );
    if (hasUsageChange) {
      quota.onUsageStorageChanged();
    }

    if (ctx.isDevMode && (changes.gem_dev_quota_sim || changes.gem_dev_quota_stats)) {
      devTab?.refreshDevState();
    }
  });

  // --- Initial Load ---
  chrome.storage.local.get(
    [settingsLib.STORAGE_KEY, 'discoveredGeminiModels', 'refreshInterval', 'promptRefreshThreshold'],
    (res) => {
      if (chrome.runtime.lastError || !res) return;
      ctx.discoveredCatalog = res.discoveredGeminiModels || null;
      ctx.currentSettings = settingsLib.mergeSettings(res[settingsLib.STORAGE_KEY]);
      models.resetBuilderColor(ctx.currentSettings.modelSwitcher?.quickPills);
      ctx.hasLoadedInitialSettings = true;

      ctx.switchTab(ctx.currentSettings.ui.activePopupTab, false);
      ctx.renderCustomizerUI();

      quota.intervalSelectElement.value =
        res.refreshInterval !== undefined ? String(res.refreshInterval) : '0';
      quota.promptSelectElement.value =
        res.promptRefreshThreshold !== undefined ? String(res.promptRefreshThreshold) : '3';
      quota.renderQuotaModelOverridesUI();

      ctx.checkActiveGeminiTabConnection();
      modulesTab.checkInitialBookmarksPermission();
    }
  );

  devTab?.checkDevMode();
  quota.loadLatestUsageData();

  // Refresh countdown display from memory every 15s (no redundant storage reads)
  setInterval(() => {
    quota.tickCountdown();
  }, 15000);

  void appearance;
});
