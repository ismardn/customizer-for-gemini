import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createExtensionSandbox, REPO_ROOT } from './helpers/sandbox.mjs';

describe('extension integrity, periodic-guard.js & tab-injector.js', () => {
  it('verifies all scripts and stylesheets referenced by manifest.json, background.js, popup.html, and tab-injector.js exist and stay in sync', (t) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'manifest.json'), 'utf8'));
    assert.ok(fs.existsSync(path.join(REPO_ROOT, manifest.background.service_worker)));

    const manifestIsolatedChatScripts = [];
    for (const cs of manifest.content_scripts) {
      for (const file of [...(cs.js || []), ...(cs.css || [])]) {
        assert.ok(
          fs.existsSync(path.join(REPO_ROOT, file)),
          `Missing asset referenced in manifest.json: ${file}`
        );
      }
      const isUsageOnly = (cs.matches || []).every((m) => m.includes('/usage'));
      if (!isUsageOnly && cs.world !== 'MAIN') {
        manifestIsolatedChatScripts.push(...(cs.js || []));
      }
    }

    // Check background.js importScripts entries
    const bgSrc = fs.readFileSync(path.join(REPO_ROOT, 'background.js'), 'utf8');
    const importBlock = bgSrc.match(/importScripts\(([\s\S]*?)\);/);
    assert.ok(importBlock, 'background.js should call importScripts(...)');
    const bgScripts = [...importBlock[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
    assert.ok(bgScripts.length >= 5);
    for (const file of bgScripts) {
      assert.ok(fs.existsSync(path.join(REPO_ROOT, file)), `Missing background import: ${file}`);
    }

    // Check popup.html script & stylesheet references
    const popupHtml = fs.readFileSync(path.join(REPO_ROOT, 'popup.html'), 'utf8');
    const popupRefs = [
      ...[...popupHtml.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]),
      ...[...popupHtml.matchAll(/<link\s+rel="stylesheet"\s+href="([^"]+)"/g)].map((m) => m[1])
    ];
    assert.ok(popupRefs.length >= 6);
    for (const file of popupRefs) {
      assert.ok(fs.existsSync(path.join(REPO_ROOT, file)), `Missing popup asset: ${file}`);
    }

    // Check tab-injector.js matches manifest.json isolated content scripts in exact order
    const env = createExtensionSandbox({ scripts: ['src/shared/tab-injector.js'] });
    t.after(() => env.cleanup());
    const injector = env.context.GeminiTabInjector;
    assert.deepEqual(
      [...injector.FULL_CONTENT_SCRIPTS],
      manifestIsolatedChatScripts,
      'tab-injector FULL_CONTENT_SCRIPTS must stay in exact sync with manifest.json'
    );
    for (const file of [
      injector.STYLESHEET_FILE,
      ...(injector.STYLESHEET_FILES || []),
      ...injector.MAIN_WORLD_SCRIPTS,
      ...injector.MODEL_SWITCHER_SCRIPTS
    ]) {
      assert.ok(fs.existsSync(path.join(REPO_ROOT, file)), `Missing tab-injector file: ${file}`);
    }
  });

  it('boots and tears down all four runtime module stacks cleanly without throwing', (t) => {
    const noop = () => {};
    const makeDoc = () => ({
      readyState: 'complete',
      hidden: false,
      documentElement: {
        attributes: new Map(),
        classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
        setAttribute(k, v) {
          this.attributes.set(k, String(v));
        },
        getAttribute(k) {
          return this.attributes.get(k) ?? null;
        },
        removeAttribute(k) {
          this.attributes.delete(k);
        }
      },
      body: { appendChild: noop },
      addEventListener: noop,
      removeEventListener: noop,
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      createElement: () => ({
        style: { setProperty: noop },
        classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
        setAttribute: noop,
        addEventListener: noop,
        querySelector: () => ({ addEventListener: noop, value: '' }),
        querySelectorAll: () => [],
        appendChild: noop
      })
    });
    const winProps = {
      location: { href: 'https://gemini.google.com/app', pathname: '/app', search: '' },
      history: { replaceState: noop, pushState: noop },
      addEventListener: noop,
      removeEventListener: noop,
      MutationObserver: class {
        observe() {}
        disconnect() {}
      },
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: noop
    };

    const stacks = [
      {
        name: 'model-switcher',
        scripts: [
          'src/shared/utils.js',
          'src/shared/settings.js',
          'src/content/dom-adapter.js',
          'src/content/model-matcher.js',
          'src/content/model-dom.js',
          'src/content/model-pills.js',
          'src/content/model-switcher.js'
        ],
        teardown: '__gemModelSwitcherTeardown'
      },
      {
        name: 'usage-tracker',
        scripts: [
          'src/shared/utils.js',
          'src/content/dom-adapter.js',
          'src/content/usage-modal.js',
          'src/content/usage-tracker.js'
        ],
        teardown: '__gemContentTeardown'
      },
      {
        name: 'folders',
        scripts: [
          'src/shared/utils.js',
          'src/shared/settings.js',
          'src/content/dom-adapter.js',
          'src/shared/folders-common.js',
          'src/content/folders-store.js',
          'src/content/folders-dialogs.js',
          'src/content/folders-ui.js',
          'src/content/folders.js'
        ],
        teardown: '__gemFoldersTeardown'
      }
    ];

    for (const stack of stacks) {
      const env = createExtensionSandbox({
        document: makeDoc(),
        location: winProps.location
      });
      t.after(() => env.cleanup());
      Object.assign(env.context, winProps);
      env.context.window = env.context;
      env.context.top = env.context;
      for (const s of stack.scripts) env.loadScript(s);
      assert.equal(
        typeof env.context[stack.teardown],
        'function',
        `${stack.name} must register ${stack.teardown}`
      );
      env.context[stack.teardown]();
    }

    // Background service worker stack
    const bgEnv = createExtensionSandbox({ scripts: ['background.js'] });
    t.after(() => bgEnv.cleanup());
    assert.ok(bgEnv.context.GeminiBookmarksTree);
    assert.ok(bgEnv.context.GeminiBookmarksSync);
    assert.ok(bgEnv.context.GeminiQuotaEngine);
  });

  it('periodic-guard.js mutes audio ONLY during active mute window and preserves legitimate TTS audio otherwise', async (t) => {
    const t0 = 1700000000000;
    const attrs = new Map();
    const doc = {
      documentElement: {
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null)
      }
    };

    const env = createExtensionSandbox({ document: doc, fixedNow: t0 });
    t.after(() => env.cleanup());

    let connectCalls = 0;
    let startCalls = 0;
    let disconnectCalls = 0;
    let playCalls = 0;
    let pauseCalls = 0;

    class FakeAudioNode {
      connect(dest) {
        connectCalls++;
        return dest;
      }
    }
    class FakeAudioScheduledSourceNode extends FakeAudioNode {
      disconnect() {
        disconnectCalls++;
      }
      start() {
        startCalls++;
      }
    }
    class FakeHTMLMediaElement {
      play() {
        playCalls++;
        return Promise.resolve('played');
      }
      pause() {
        pauseCalls++;
      }
    }

    env.context.window = env.context;
    env.context.top = env.context;
    env.context.AudioNode = FakeAudioNode;
    env.context.AudioScheduledSourceNode = FakeAudioScheduledSourceNode;
    env.context.HTMLMediaElement = FakeHTMLMediaElement;

    env.loadScript('src/content/periodic-guard.js');

    const osc = new FakeAudioScheduledSourceNode();
    const media = new FakeHTMLMediaElement();

    // 1. Guard disabled -> legitimate audio works normally
    attrs.set('data-gem-disable-periodic', 'false');
    attrs.set('data-gem-audio-mute-until', String(t0 + 2000));
    osc.connect('dest');
    osc.start();
    assert.equal(await media.play(), 'played');
    assert.equal(connectCalls, 1);
    assert.equal(disconnectCalls, 0);
    assert.equal(startCalls, 1);
    assert.equal(playCalls, 1);

    // 2. Guard enabled & inside mute window -> Web Audio disconnected/skipped and media paused
    attrs.set('data-gem-disable-periodic', 'true');
    attrs.set('data-gem-audio-mute-until', String(t0 + 1800));
    osc.connect('dest');
    osc.start();
    await media.play();
    assert.equal(connectCalls, 1, 'connect must be skipped during mute window');
    assert.equal(disconnectCalls, 1, 'start must disconnect source during mute window');
    assert.equal(startCalls, 2, 'origStart still runs to avoid InvalidStateError on .stop()');
    assert.equal(playCalls, 1, 'HTMLMediaElement.play must be suppressed during mute window');
    assert.equal(pauseCalls, 1);

    // 3. Mute window expired -> legitimate Gemini TTS plays normally again
    env.setNow(t0 + 2500);
    osc.connect('dest');
    assert.equal(await media.play(), 'played');
    assert.equal(connectCalls, 2);
    assert.equal(playCalls, 2);
  });

  it('tab-injector.js deduplicates styles.css injection based on CSS probe result', async (t) => {
    const env = createExtensionSandbox({ scripts: ['src/shared/tab-injector.js'] });
    t.after(() => env.cleanup());

    let probeHasCss = false;
    const insertedCss = [];
    const executedScripts = [];

    env.chrome.scripting = {
      async executeScript(opts) {
        if (typeof opts.func === 'function') {
          return [{ result: probeHasCss }];
        }
        executedScripts.push(opts);
        return [{ result: true }];
      },
      async insertCSS(opts) {
        insertedCss.push(opts);
      }
    };

    const injector = env.context.GeminiTabInjector;

    // First call: CSS absent -> inserts styles.css + MAIN world + content scripts
    probeHasCss = false;
    const ok1 = await injector.injectIntoTab(42, {
      files: injector.MODEL_SWITCHER_SCRIPTS,
      includeMainWorld: true
    });
    assert.equal(ok1, true);
    assert.equal(insertedCss.length, 1);
    assert.deepEqual([...insertedCss[0].files], ['styles.css', 'gemini-overrides.css']);
    assert.equal(executedScripts.length, 2);
    assert.equal(executedScripts[0].world, 'MAIN');
    assert.deepEqual([...executedScripts[1].files], [...injector.MODEL_SWITCHER_SCRIPTS]);

    // Second call: CSS already present -> skips insertCSS and MAIN world when includeMainWorld=false
    probeHasCss = true;
    const ok2 = await injector.injectIntoTab(42, {
      files: injector.MODEL_SWITCHER_SCRIPTS,
      includeMainWorld: false
    });
    assert.equal(ok2, true);
    assert.equal(insertedCss.length, 1, 'styles.css must not be injected twice');
    assert.equal(executedScripts.length, 3);
  });
});
