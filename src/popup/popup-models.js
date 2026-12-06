(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiPopupModels) return;

  function initPopupModels(ctx) {
    const {
      settingsLib,
      tabInjector,
      ensureModelSwitcherSettings,
      saveSettings,
      sendToActiveGeminiTab
    } = ctx;

    const defaultModelSelect = document.getElementById('default-model-select');
    const defaultModelCustomInput = document.getElementById('default-model-custom-input');
    const defaultLevelSelect = document.getElementById('default-level-select');
    const modelsScanBtn = document.getElementById('models-scan-btn');
    const modelsScanMeta = document.getElementById('models-scan-meta');
    const modelsApplyNowBtn = document.getElementById('models-apply-now-btn');
    const modelsUrlPreview = document.getElementById('models-url-preview');
    const modelsCopyUrlBtn = document.getElementById('models-copy-url-btn');
    const modelsShowToastInput = document.getElementById('models-show-toast');
    const modelsDisableLongPressInput = document.getElementById('models-disable-long-press');
    const quickPillsEnabledInput = document.getElementById('quick-pills-enabled');
    const quickPillsControlsEl = document.getElementById('quick-pills-controls');
    const quickPillsListEl = document.getElementById('quick-pills-list');
    const quickPillBuilderEl = document.getElementById('quick-pill-builder');
    const quickPillModelSelect = document.getElementById('quick-pill-model-select');
    const quickPillLevelSelect = document.getElementById('quick-pill-level-select');
    const quickPillCustomModelInput = document.getElementById('quick-pill-custom-model-input');
    const quickPillLabelInput = document.getElementById('quick-pill-label-input');
    const quickPillAddBtn = document.getElementById('quick-pill-add-btn');
    const quickPillColorSwatchesEl = document.getElementById('quick-pill-color-swatches');
    const quickPillColorInput = document.getElementById('quick-pill-color-input');

    const MAX_QUICK_PILLS = settingsLib?.MAX_QUICK_PILLS || 6;
    const QUICK_PILL_COLORS = Array.isArray(settingsLib?.QUICK_PILL_COLORS)
      ? settingsLib.QUICK_PILL_COLORS
      : ['#3b82f6', '#10b981', '#8b5cf6', '#f59e0b', '#ef4444', '#ec4899', '#06b6d4', '#94a3b8'];

    let builderPillColor = QUICK_PILL_COLORS[0];
    let editingColorPillId = null;

    function pickNextUnusedPillColor(pills) {
      const used = new Set((pills || []).map((p) => (p.color || QUICK_PILL_COLORS[0]).toLowerCase()));
      const unused = QUICK_PILL_COLORS.find((c) => !used.has(c.toLowerCase()));
      return unused || QUICK_PILL_COLORS[(pills || []).length % QUICK_PILL_COLORS.length];
    }

    function resetBuilderColor(pills) {
      builderPillColor = pickNextUnusedPillColor(pills);
    }

    function buildExampleModelUrl() {
      const cfg = ctx.currentSettings.modelSwitcher || {};
      const acc = ctx.discoveredCatalog?.accountIndex || ctx.activeAccountForUrl || '0';
      const base = `https://gemini.google.com/u/${acc}/app`;
      const modelPart = (cfg.defaultModel || '').trim().replace(/\s+/g, '_');
      const levelPart = (cfg.defaultThinkingLevel || '').trim().replace(/\s+/g, '_');

      let paramValue = '';
      if (modelPart && levelPart) {
        paramValue = `${modelPart}_${levelPart}`;
      } else if (modelPart) {
        paramValue = modelPart;
      } else if (levelPart) {
        paramValue = levelPart;
      } else {
        const firstNonAuto = (ctx.discoveredCatalog?.models || []).find(
          (m) => m.slug && m.slug !== 'auto'
        );
        paramValue = firstNonAuto ? `${firstNonAuto.slug}_high` : 'pro_high';
      }

      return `${base}?model=${encodeURIComponent(paramValue)}`;
    }

    function updateUrlPreview() {
      if (modelsUrlPreview) {
        modelsUrlPreview.textContent = buildExampleModelUrl();
      }
    }

    function getShortModelDisplayName(modelValue) {
      const models = Array.isArray(ctx.discoveredCatalog?.models) ? ctx.discoveredCatalog.models : [];
      const match = models.find(
        (m) =>
          (m.slug && m.slug.toLowerCase() === String(modelValue || '').toLowerCase()) ||
          (m.modeId && m.modeId.toLowerCase() === String(modelValue || '').toLowerCase())
      );
      if (match) {
        const candidate =
          match.sublabel && match.label?.toLowerCase() !== 'auto'
            ? match.sublabel
            : match.label || match.displayName || modelValue;
        return String(candidate || modelValue)
          .replace(/^gemini\s+/i, '')
          .trim();
      }
      return String(modelValue || '')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .trim();
    }

    function getShortLevelTag(levelValue) {
      if (!levelValue) return '';
      const norm = String(levelValue).trim().toLowerCase();
      if (norm === 'medium') return 'Med';
      if (norm === 'low') return 'Low';
      if (norm === 'high') return 'High';
      if (norm === 'max') return 'Max';
      const levels = Array.isArray(ctx.discoveredCatalog?.thinkingLevels)
        ? ctx.discoveredCatalog.thinkingLevels
        : [];
      const match = levels.find(
        (l) =>
          (l.slug && l.slug.toLowerCase() === norm) ||
          (l.canonical && l.canonical.toLowerCase() === norm)
      );
      if (match && match.label) return match.label;
      return norm.charAt(0).toUpperCase() + norm.slice(1);
    }

    function suggestQuickPillLabel(modelValue, levelValue) {
      const base = getShortModelDisplayName(modelValue);
      if (!base) return 'Pill label (auto)';
      const lvl = getShortLevelTag(levelValue);
      return (lvl ? `${base} ${lvl}` : base).slice(0, 24);
    }

    function getSelectedBuilderModelValue() {
      if (!quickPillModelSelect) return '';
      if (quickPillModelSelect.value === '__custom__') {
        return (quickPillCustomModelInput?.value || '').trim();
      }
      return quickPillModelSelect.value.trim();
    }

    function renderQuickPillColorSwatches(container, activeColor, onSelect) {
      if (!container) return;
      container.textContent = '';
      const normActive = (activeColor || QUICK_PILL_COLORS[0]).toLowerCase();
      QUICK_PILL_COLORS.forEach((hex) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = `swatch-dot${hex.toLowerCase() === normActive ? ' active' : ''}`;
        dot.style.backgroundColor = hex;
        dot.title = hex.toUpperCase();
        dot.setAttribute('aria-label', `Color ${hex}`);
        dot.addEventListener('click', () => onSelect(hex.toLowerCase()));
        container.appendChild(dot);
      });
    }

    function renderBuilderColorControls() {
      renderQuickPillColorSwatches(quickPillColorSwatchesEl, builderPillColor, (hex) => {
        builderPillColor = hex;
        renderBuilderColorControls();
      });
      if (quickPillColorInput && quickPillColorInput.value.toLowerCase() !== builderPillColor) {
        quickPillColorInput.value = builderPillColor;
      }
    }

    function updateQuickPillBuilderPreview() {
      if (!quickPillModelSelect || !quickPillLabelInput || !quickPillAddBtn) return;
      const isCustom = quickPillModelSelect.value === '__custom__';
      if (quickPillCustomModelInput) {
        quickPillCustomModelInput.style.display = isCustom ? 'block' : 'none';
      }
      const modelVal = getSelectedBuilderModelValue();
      const levelVal = quickPillLevelSelect ? quickPillLevelSelect.value : '';
      quickPillLabelInput.placeholder = modelVal
        ? `Label (auto: ${suggestQuickPillLabel(modelVal, levelVal)})`
        : 'Pill label (auto)';
      const pills = ctx.currentSettings.modelSwitcher?.quickPills || [];
      quickPillAddBtn.disabled = !modelVal || pills.length >= MAX_QUICK_PILLS;
    }

    function renderQuickPillsUI() {
      if (!quickPillsEnabledInput || !quickPillsListEl) return;
      const cfg = ensureModelSwitcherSettings();
      const pills = Array.isArray(cfg.quickPills) ? cfg.quickPills : [];

      quickPillsEnabledInput.checked = Boolean(cfg.quickPillsEnabled);
      if (quickPillsControlsEl) {
        quickPillsControlsEl.classList.toggle('is-disabled', !cfg.quickPillsEnabled);
      }

      quickPillsListEl.textContent = '';
      if (pills.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'quick-pills-empty';
        empty.textContent = 'No quick pills yet — pick a model below and click + Add.';
        quickPillsListEl.appendChild(empty);
      } else {
        pills.forEach((pill, index) => {
          const pillColor =
            pill.color && /^#[0-9a-f]{6}$/i.test(pill.color)
              ? pill.color.toLowerCase()
              : QUICK_PILL_COLORS[0];
          const row = document.createElement('div');
          row.className = 'quick-pill-item';

          const mainRow = document.createElement('div');
          mainRow.className = 'quick-pill-item-main';

          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'quick-pill-chip';
          chip.style.setProperty('--pill-accent', pillColor);
          chip.title = 'Click to change pill color';
          chip.addEventListener('click', () => {
            editingColorPillId = editingColorPillId === pill.id ? null : pill.id;
            renderQuickPillsUI();
          });

          const chipDot = document.createElement('span');
          chipDot.className = 'quick-pill-chip-dot';
          chipDot.setAttribute('aria-hidden', 'true');
          chip.appendChild(chipDot);

          const chipText = document.createElement('span');
          chipText.className = 'quick-pill-chip-text';
          chipText.textContent = pill.label;
          chip.appendChild(chipText);
          mainRow.appendChild(chip);

          const meta = document.createElement('span');
          meta.className = 'quick-pill-meta';
          const modelName = getShortModelDisplayName(pill.model);
          const levelTag = pill.thinkingLevel ? ` · ${getShortLevelTag(pill.thinkingLevel)}` : '';
          meta.textContent = `${modelName}${levelTag}`;
          meta.title = `${pill.model}${pill.thinkingLevel ? ` (${pill.thinkingLevel})` : ''}`;
          mainRow.appendChild(meta);

          const actions = document.createElement('div');
          actions.className = 'quick-pill-actions';

          const upBtn = document.createElement('button');
          upBtn.type = 'button';
          upBtn.className = 'quick-pill-icon-btn';
          upBtn.textContent = '↑';
          upBtn.title = 'Move up';
          upBtn.disabled = index === 0;
          upBtn.addEventListener('click', () => {
            if (index <= 0) return;
            const list = ensureModelSwitcherSettings().quickPills;
            [list[index - 1], list[index]] = [list[index], list[index - 1]];
            renderQuickPillsUI();
            saveSettings(true);
          });
          actions.appendChild(upBtn);

          const downBtn = document.createElement('button');
          downBtn.type = 'button';
          downBtn.className = 'quick-pill-icon-btn';
          downBtn.textContent = '↓';
          downBtn.title = 'Move down';
          downBtn.disabled = index === pills.length - 1;
          downBtn.addEventListener('click', () => {
            const list = ensureModelSwitcherSettings().quickPills;
            if (index >= list.length - 1) return;
            [list[index], list[index + 1]] = [list[index + 1], list[index]];
            renderQuickPillsUI();
            saveSettings(true);
          });
          actions.appendChild(downBtn);

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'quick-pill-icon-btn is-delete';
          delBtn.textContent = '×';
          delBtn.title = 'Remove pill';
          delBtn.addEventListener('click', () => {
            const list = ensureModelSwitcherSettings().quickPills;
            if (editingColorPillId === pill.id) editingColorPillId = null;
            list.splice(index, 1);
            renderQuickPillsUI();
            saveSettings(true);
          });
          actions.appendChild(delBtn);

          mainRow.appendChild(actions);
          row.appendChild(mainRow);

          if (editingColorPillId === pill.id) {
            const colorBar = document.createElement('div');
            colorBar.className = 'quick-pill-edit-colors';

            const swatchesWrap = document.createElement('div');
            swatchesWrap.className = 'swatches';
            renderQuickPillColorSwatches(swatchesWrap, pillColor, (hex) => {
              pill.color = hex;
              renderQuickPillsUI();
              saveSettings(true);
            });
            colorBar.appendChild(swatchesWrap);

            const customPicker = document.createElement('input');
            customPicker.type = 'color';
            customPicker.value = pillColor;
            customPicker.title = 'Custom pill color';
            customPicker.setAttribute('aria-label', `Custom color for ${pill.label}`);
            customPicker.addEventListener('input', () => {
              pill.color = customPicker.value.toLowerCase();
              chip.style.setProperty('--pill-accent', pill.color);
              saveSettings(false);
            });
            customPicker.addEventListener('change', () => {
              pill.color = customPicker.value.toLowerCase();
              renderQuickPillsUI();
              saveSettings(true);
            });
            colorBar.appendChild(customPicker);

            row.appendChild(colorBar);
          }

          quickPillsListEl.appendChild(row);
        });
      }

      if (quickPillModelSelect && quickPillLevelSelect) {
        const prevModelVal = quickPillModelSelect.value;
        const prevLevelVal = quickPillLevelSelect.value;
        const models = Array.isArray(ctx.discoveredCatalog?.models) ? ctx.discoveredCatalog.models : [];
        const levels = Array.isArray(ctx.discoveredCatalog?.thinkingLevels)
          ? ctx.discoveredCatalog.thinkingLevels
          : [];

        quickPillModelSelect.textContent = '';
        if (models.length === 0) {
          const placeholderOpt = document.createElement('option');
          placeholderOpt.value = '';
          placeholderOpt.textContent = 'Scan models or choose Custom…';
          quickPillModelSelect.appendChild(placeholderOpt);
        }
        models.forEach((m) => {
          const opt = document.createElement('option');
          opt.value = m.slug || m.modeId;
          opt.textContent = m.displayName || m.label;
          quickPillModelSelect.appendChild(opt);
        });
        const customOpt = document.createElement('option');
        customOpt.value = '__custom__';
        customOpt.textContent = 'Custom query…';
        quickPillModelSelect.appendChild(customOpt);

        if (
          prevModelVal &&
          Array.from(quickPillModelSelect.options).some((o) => o.value === prevModelVal)
        ) {
          quickPillModelSelect.value = prevModelVal;
        } else if (models.length > 0) {
          quickPillModelSelect.value = models[0].slug || models[0].modeId;
        } else {
          quickPillModelSelect.value = '';
        }

        quickPillLevelSelect.textContent = '';
        const defLvl = document.createElement('option');
        defLvl.value = '';
        defLvl.textContent = 'Level: Default';
        quickPillLevelSelect.appendChild(defLvl);

        const levelEntries =
          levels.length > 0
            ? levels.map((l) => ({
                value: l.slug || l.label.toLowerCase(),
                text: l.label
              }))
            : [
                { value: 'low', text: 'Low' },
                { value: 'medium', text: 'Medium' },
                { value: 'high', text: 'High' }
              ];
        levelEntries.forEach((entry) => {
          const opt = document.createElement('option');
          opt.value = entry.value;
          opt.textContent = entry.text;
          quickPillLevelSelect.appendChild(opt);
        });
        if (
          prevLevelVal &&
          Array.from(quickPillLevelSelect.options).some((o) => o.value === prevLevelVal)
        ) {
          quickPillLevelSelect.value = prevLevelVal;
        } else {
          quickPillLevelSelect.value = '';
        }
      }

      if (quickPillBuilderEl) {
        quickPillBuilderEl.style.display = pills.length >= MAX_QUICK_PILLS ? 'none' : 'flex';
      }
      renderBuilderColorControls();
      updateQuickPillBuilderPreview();
    }

    function renderModelsUI() {
      if (!defaultModelSelect || !defaultLevelSelect) return;
      const cfg = ctx.currentSettings.modelSwitcher || {
        defaultModel: '',
        defaultThinkingLevel: '',
        showToast: true
      };
      const savedModel = cfg.defaultModel || '';
      const savedLevel = cfg.defaultThinkingLevel || '';

      const models = Array.isArray(ctx.discoveredCatalog?.models) ? ctx.discoveredCatalog.models : [];
      const levels = Array.isArray(ctx.discoveredCatalog?.thinkingLevels)
        ? ctx.discoveredCatalog.thinkingLevels
        : [];

      defaultModelSelect.textContent = '';
      const noneOpt = document.createElement('option');
      noneOpt.value = '';
      noneOpt.textContent = 'Gemini default (no override)';
      defaultModelSelect.appendChild(noneOpt);

      let matchedCatalogModel = false;
      models.forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m.slug || m.modeId;
        opt.textContent = m.displayName || m.label;
        if (savedModel && opt.value.toLowerCase() === savedModel.toLowerCase()) {
          matchedCatalogModel = true;
        }
        defaultModelSelect.appendChild(opt);
      });

      const customOpt = document.createElement('option');
      customOpt.value = '__custom__';
      customOpt.textContent = 'Custom query…';
      defaultModelSelect.appendChild(customOpt);

      const isUsingCustom = ctx.isCustomModelMode || (Boolean(savedModel) && !matchedCatalogModel);
      if (isUsingCustom) {
        defaultModelSelect.value = '__custom__';
        defaultModelCustomInput.style.display = 'block';
        if (
          document.activeElement !== defaultModelCustomInput &&
          defaultModelCustomInput.value !== savedModel
        ) {
          defaultModelCustomInput.value = savedModel;
        }
      } else if (!savedModel) {
        defaultModelSelect.value = '';
        defaultModelCustomInput.style.display = 'none';
      } else if (matchedCatalogModel) {
        const matchingOption = Array.from(defaultModelSelect.options).find(
          (o) => o.value.toLowerCase() === savedModel.toLowerCase()
        );
        defaultModelSelect.value = matchingOption ? matchingOption.value : '';
        defaultModelCustomInput.style.display = 'none';
      }

      defaultLevelSelect.textContent = '';
      const defaultLvlOpt = document.createElement('option');
      defaultLvlOpt.value = '';
      defaultLvlOpt.textContent = 'Keep model default';
      defaultLevelSelect.appendChild(defaultLvlOpt);

      const levelEntries =
        levels.length > 0
          ? levels.map((l) => ({
              value: l.slug || l.label.toLowerCase(),
              text:
                l.canonical && l.label.toLowerCase() !== l.canonical
                  ? `${l.label} (${l.canonical})`
                  : l.label
            }))
          : [
              { value: 'low', text: 'Low' },
              { value: 'medium', text: 'Medium' },
              { value: 'high', text: 'High' }
            ];

      let matchedLevelValue = null;
      levelEntries.forEach((entry) => {
        const opt = document.createElement('option');
        opt.value = entry.value;
        opt.textContent = entry.text;
        if (savedLevel && entry.value.toLowerCase() === savedLevel.toLowerCase()) {
          matchedLevelValue = entry.value;
        }
        defaultLevelSelect.appendChild(opt);
      });

      if (savedLevel && matchedLevelValue === null) {
        const customLvlOpt = document.createElement('option');
        customLvlOpt.value = savedLevel;
        customLvlOpt.textContent = savedLevel;
        defaultLevelSelect.appendChild(customLvlOpt);
        matchedLevelValue = savedLevel;
      }

      defaultLevelSelect.value = matchedLevelValue || '';

      if (modelsShowToastInput) {
        modelsShowToastInput.checked = cfg.showToast !== false;
      }
      if (modelsDisableLongPressInput) {
        modelsDisableLongPressInput.checked = cfg.disableLongPressEasterEgg !== false;
      }

      if (modelsScanMeta) {
        if (models.length > 0) {
          const lvlTxt = levels.length > 0 ? `, ${levels.length} thinking levels` : '';
          const rawActiveLabel = (ctx.discoveredCatalog?.currentButtonLabel || '')
            .replace(/([a-zà-öø-ÿ0-9])([A-ZÀ-ÖØ-Þ])/g, '$1 $2')
            .replace(/\s+/g, ' ')
            .trim();
          const curTxt = rawActiveLabel ? ` • active: ${rawActiveLabel}` : '';
          modelsScanMeta.textContent = `Detected ${models.length} models${lvlTxt}${curTxt}`;
        } else {
          modelsScanMeta.textContent = 'Open a Gemini tab and click Scan to detect live models.';
        }
      }

      updateUrlPreview();

      if (modelsApplyNowBtn) {
        const hasTarget = Boolean(savedModel || savedLevel);
        modelsApplyNowBtn.disabled = !hasTarget;
        modelsApplyNowBtn.style.opacity = hasTarget ? '1' : '0.55';
      }

      renderQuickPillsUI();
    }

    const MODEL_SCRIPTS = tabInjector
      ? tabInjector.MODEL_SWITCHER_SCRIPTS
      : [
          'src/shared/utils.js',
          'src/shared/settings.js',
          'src/content/model-matcher.js',
          'src/content/model-dom.js',
          'src/content/model-pills.js',
          'src/content/model-switcher.js'
        ];

    function scanModelsFromActiveTab(silent = false, triggerBtn = modelsScanBtn) {
      if (!silent && triggerBtn) triggerBtn.classList.add('spinning');
      sendToActiveGeminiTab({ action: 'SCAN_GEMINI_MODELS' }, MODEL_SCRIPTS, (res) => {
        if (triggerBtn) triggerBtn.classList.remove('spinning');
        if (res.noTab || res.isUsageTab) {
          if (!silent && modelsScanMeta) {
            modelsScanMeta.textContent = 'Open a Gemini tab first to scan models.';
          }
          return;
        }
        if (res.ok && res.resp?.ok && res.resp.catalog) {
          ctx.discoveredCatalog = res.resp.catalog;
          renderModelsUI();
          ctx.modules.quota?.renderQuotaModelOverridesUI();
        } else if (!silent && modelsScanMeta) {
          modelsScanMeta.textContent =
            res.resp?.error || 'Reload the Gemini tab and try Scan again.';
        }
      });
    }

    function maybeAutoScanModels() {
      const isFresh =
        ctx.discoveredCatalog &&
        Array.isArray(ctx.discoveredCatalog.models) &&
        ctx.discoveredCatalog.models.length > 0 &&
        Date.now() - (ctx.discoveredCatalog.updatedAt || 0) < 5 * 60 * 1000;
      if (!isFresh) {
        scanModelsFromActiveTab(true);
      }
    }

    // --- Event Listeners ---
    defaultModelSelect?.addEventListener('change', () => {
      const cfg = ensureModelSwitcherSettings();
      if (defaultModelSelect.value === '__custom__') {
        ctx.isCustomModelMode = true;
        defaultModelCustomInput.style.display = 'block';
        cfg.defaultModel = defaultModelCustomInput.value.trim();
        renderModelsUI();
        defaultModelCustomInput.focus();
      } else {
        ctx.isCustomModelMode = false;
        defaultModelCustomInput.style.display = 'none';
        cfg.defaultModel = defaultModelSelect.value;
        if (defaultModelSelect.value) {
          ctx.currentSettings.modules.modelSwitcherEnabled = true;
        }
        ctx.modules.modulesTab?.renderModuleStates();
        renderModelsUI();
      }
      saveSettings(true);
    });

    if (defaultModelCustomInput) {
      const onCustomModelChange = (immediate) => {
        const cfg = ensureModelSwitcherSettings();
        cfg.defaultModel = defaultModelCustomInput.value.trim();
        if (cfg.defaultModel) {
          ctx.currentSettings.modules.modelSwitcherEnabled = true;
        }
        updateUrlPreview();
        if (modelsApplyNowBtn) {
          const hasTarget = Boolean(cfg.defaultModel || cfg.defaultThinkingLevel);
          modelsApplyNowBtn.disabled = !hasTarget;
          modelsApplyNowBtn.style.opacity = hasTarget ? '1' : '0.55';
        }
        saveSettings(immediate);
      };
      defaultModelCustomInput.addEventListener('input', () => onCustomModelChange(false));
      defaultModelCustomInput.addEventListener('change', () => onCustomModelChange(true));
    }

    defaultLevelSelect?.addEventListener('change', () => {
      const cfg = ensureModelSwitcherSettings();
      cfg.defaultThinkingLevel = defaultLevelSelect.value;
      if (defaultLevelSelect.value) {
        ctx.currentSettings.modules.modelSwitcherEnabled = true;
      }
      ctx.modules.modulesTab?.renderModuleStates();
      renderModelsUI();
      saveSettings(true);
    });

    modelsShowToastInput?.addEventListener('change', () => {
      ensureModelSwitcherSettings().showToast = modelsShowToastInput.checked;
      saveSettings(true);
    });

    modelsDisableLongPressInput?.addEventListener('change', () => {
      ensureModelSwitcherSettings().disableLongPressEasterEgg = modelsDisableLongPressInput.checked;
      saveSettings(true);
    });

    modelsScanBtn?.addEventListener('click', () => scanModelsFromActiveTab(false, modelsScanBtn));

    quickPillsEnabledInput?.addEventListener('change', () => {
      const cfg = ensureModelSwitcherSettings();
      cfg.quickPillsEnabled = quickPillsEnabledInput.checked;
      if (cfg.quickPillsEnabled) {
        ctx.currentSettings.modules.modelSwitcherEnabled = true;
      }
      ctx.modules.modulesTab?.renderModuleStates();
      renderQuickPillsUI();
      saveSettings(true);
    });

    quickPillModelSelect?.addEventListener('change', () => {
      updateQuickPillBuilderPreview();
      if (quickPillModelSelect.value === '__custom__' && quickPillCustomModelInput) {
        quickPillCustomModelInput.focus();
      }
    });

    quickPillLevelSelect?.addEventListener('change', updateQuickPillBuilderPreview);
    quickPillCustomModelInput?.addEventListener('input', updateQuickPillBuilderPreview);

    quickPillColorInput?.addEventListener('input', () => {
      builderPillColor = quickPillColorInput.value.toLowerCase();
      renderBuilderColorControls();
    });

    const addQuickPillFromBuilder = () => {
      const cfg = ensureModelSwitcherSettings();
      if (cfg.quickPills.length >= MAX_QUICK_PILLS) return;
      const model = getSelectedBuilderModelValue();
      if (!model) return;
      const thinkingLevel = quickPillLevelSelect ? quickPillLevelSelect.value : '';
      const customLabel = (quickPillLabelInput?.value || '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 24);
      const label = customLabel || suggestQuickPillLabel(model, thinkingLevel);
      const id = `pill_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const color = /^#[0-9a-f]{6}$/i.test(builderPillColor)
        ? builderPillColor.toLowerCase()
        : QUICK_PILL_COLORS[0];

      cfg.quickPills.push({ id, label, model, thinkingLevel, color });
      cfg.quickPillsEnabled = true;
      ctx.currentSettings.modules.modelSwitcherEnabled = true;
      builderPillColor = pickNextUnusedPillColor(cfg.quickPills);

      if (quickPillLabelInput) quickPillLabelInput.value = '';
      if (quickPillCustomModelInput) quickPillCustomModelInput.value = '';

      ctx.modules.modulesTab?.renderModuleStates();
      renderQuickPillsUI();
      saveSettings(true);
    };

    quickPillAddBtn?.addEventListener('click', addQuickPillFromBuilder);
    quickPillLabelInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addQuickPillFromBuilder();
      }
    });

    let copyUrlResetTimer = null;
    if (modelsCopyUrlBtn) {
      const defaultCopyLabel = modelsCopyUrlBtn.textContent || 'Copy';
      modelsCopyUrlBtn.addEventListener('click', () => {
        const urlText = modelsUrlPreview ? modelsUrlPreview.textContent : '';
        if (!urlText) return;
        navigator.clipboard
          ?.writeText(urlText)
          .then(() => {
            if (copyUrlResetTimer) clearTimeout(copyUrlResetTimer);
            modelsCopyUrlBtn.textContent = 'Copied!';
            copyUrlResetTimer = setTimeout(() => {
              copyUrlResetTimer = null;
              modelsCopyUrlBtn.textContent = defaultCopyLabel;
            }, 1300);
          })
          .catch(() => {});
      });
    }

    let applyNowResetTimer = null;
    modelsApplyNowBtn?.addEventListener('click', () => {
      const cfg = ctx.currentSettings.modelSwitcher || {};
      if (!cfg.defaultModel && !cfg.defaultThinkingLevel) return;
      if (applyNowResetTimer) clearTimeout(applyNowResetTimer);
      modelsApplyNowBtn.textContent = 'Applying…';
      const payload = {
        action: 'APPLY_MODEL_NOW',
        modelQuery: cfg.defaultModel || '',
        levelQuery: cfg.defaultThinkingLevel || ''
      };
      sendToActiveGeminiTab(payload, MODEL_SCRIPTS, (res) => {
        if (res.noTab || res.isUsageTab) {
          modelsApplyNowBtn.textContent = 'No active Gemini tab';
        } else if (!res.ok || !res.resp?.ok) {
          modelsApplyNowBtn.textContent = res.resp?.error || 'Reload Gemini tab';
        } else {
          if (res.resp.catalog) {
            ctx.discoveredCatalog = res.resp.catalog;
            renderModelsUI();
            ctx.modules.quota?.renderQuotaModelOverridesUI();
          }
          modelsApplyNowBtn.textContent = 'Applied!';
        }
        applyNowResetTimer = setTimeout(() => {
          applyNowResetTimer = null;
          modelsApplyNowBtn.textContent = 'Apply to current tab';
        }, 1600);
      });
    });

    const api = {
      renderModelsUI,
      updateUrlPreview,
      getShortModelDisplayName,
      scanModelsFromActiveTab,
      maybeAutoScanModels,
      resetBuilderColor
    };
    ctx.modules.models = api;
    return api;
  }

  globalRoot.GeminiPopupModels = {
    initPopupModels
  };
})();
