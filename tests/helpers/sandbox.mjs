import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createChromeMock } from './chrome-mock.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Converts values returned from a vm context into host-realm plain objects/arrays
 * so node:assert/strict deepStrictEqual checks don't fail on cross-realm prototypes.
 */
export function toHost(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  return structuredClone(value);
}

/**
 * Builds a deterministic Date constructor for a VM context when `fixedNow` is specified.
 * Preserves `new Date(y, m, d, ...)`, `new Date(ms)`, `Date.parse`, `Date.UTC`, etc.
 */
function createFixedDateClass(fixedEpochMs) {
  let currentEpochMs = fixedEpochMs;
  const RealDate = Date;

  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) {
        super(currentEpochMs);
      } else {
        super(...args);
      }
    }
    static now() {
      return currentEpochMs;
    }
    static _setNow(ms) {
      currentEpochMs = ms;
    }
  }

  return MockDate;
}

/**
 * Creates an isolated VM sandbox mimicking a browser/extension environment,
 * loads the requested extension scripts in order, and tracks timers for clean teardown.
 */
export function createExtensionSandbox({
  scripts = [],
  chromeOptions = {},
  location = undefined,
  document = undefined,
  fetch = undefined,
  fixedNow = null
} = {}) {
  const chrome = createChromeMock(chromeOptions);
  const activeTimeouts = new Set();
  const activeIntervals = new Set();

  const trackedSetTimeout = (fn, ms, ...args) => {
    const id = setTimeout(() => {
      activeTimeouts.delete(id);
      fn(...args);
    }, ms);
    if (typeof id.unref === 'function') id.unref();
    activeTimeouts.add(id);
    return id;
  };

  const trackedClearTimeout = (id) => {
    activeTimeouts.delete(id);
    clearTimeout(id);
  };

  const trackedSetInterval = (fn, ms, ...args) => {
    const id = setInterval(fn, ms, ...args);
    if (typeof id.unref === 'function') id.unref();
    activeIntervals.add(id);
    return id;
  };

  const trackedClearInterval = (id) => {
    activeIntervals.delete(id);
    clearInterval(id);
  };

  const sandbox = {
    chrome,
    console,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    btoa,
    atob,
    queueMicrotask,
    structuredClone,
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: trackedSetInterval,
    clearInterval: trackedClearInterval
  };

  if (location !== undefined) {
    sandbox.location = location;
  }
  if (document !== undefined) {
    sandbox.document = document;
  }
  if (fetch !== undefined) {
    sandbox.fetch = fetch;
  }

  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const context = vm.createContext(sandbox);

  let mockDateRef = null;
  if (fixedNow !== null && fixedNow !== undefined) {
    const epochMs = fixedNow instanceof Date ? fixedNow.getTime() : Number(fixedNow);
    mockDateRef = createFixedDateClass(epochMs);
    context.Date = mockDateRef;
  }

  function loadScript(relativePath) {
    const fullPath = path.join(REPO_ROOT, relativePath);
    const code = fs.readFileSync(fullPath, 'utf8');
    vm.runInContext(code, context, { filename: fullPath });
  }

  context.importScripts = (...paths) => {
    for (const p of paths) {
      loadScript(p);
    }
  };

  for (const scriptPath of scripts) {
    loadScript(scriptPath);
  }

  return {
    context,
    chrome,
    loadScript,
    setNow(nextNow) {
      if (!mockDateRef) {
        throw new Error('Sandbox was not created with fixedNow');
      }
      const ms = nextNow instanceof Date ? nextNow.getTime() : Number(nextNow);
      mockDateRef._setNow(ms);
    },
    cleanup() {
      for (const id of activeTimeouts) clearTimeout(id);
      activeTimeouts.clear();
      for (const id of activeIntervals) clearInterval(id);
      activeIntervals.clear();
    }
  };
}
