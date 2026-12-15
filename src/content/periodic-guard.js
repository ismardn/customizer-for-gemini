(() => {
  'use strict';

  if (window.self !== window.top) return;

  // Bridge main-world SPA history mutations to isolated-world content scripts so
  // onSpaNavigate never misses pushState/replaceState transitions (e.g. New Chat).
  if (!window.__gemSpaHistoryBridgeInstalled) {
    window.__gemSpaHistoryBridgeInstalled = true;
    if (typeof history === 'object' && history !== null) {
      for (const method of ['pushState', 'replaceState']) {
        const orig = history[method];
        if (typeof orig !== 'function') continue;
        history[method] = function (...args) {
          const prevHref = location.href;
          const ret = orig.apply(this, args);
          if (location.href !== prevHref) {
            try {
              window.dispatchEvent(new CustomEvent('gem-spa-url-change'));
            } catch (_) {}
          }
          return ret;
        };
      }
    }
  }

  if (window.__gemPeriodicGuardInstalled) return;
  window.__gemPeriodicGuardInstalled = true;

  // O(1) attribute-only check: avoids running document.querySelector on every Web Audio node connect/start
  function shouldMutePeriodicAudio() {
    const root = document.documentElement;
    if (!root || root.getAttribute('data-gem-disable-periodic') !== 'true') {
      return false;
    }
    const muteUntil = Number(root.getAttribute('data-gem-audio-mute-until') || 0);
    return Number.isFinite(muteUntil) && muteUntil > Date.now();
  }

  // Silence Web Audio API chimes (OscillatorNode / AudioBufferSourceNode) during model-switch
  // easter egg window without throwing InvalidStateError on subsequent .stop() calls.
  if (
    typeof AudioScheduledSourceNode === 'function' &&
    AudioScheduledSourceNode.prototype &&
    typeof AudioScheduledSourceNode.prototype.start === 'function'
  ) {
    const origStart = AudioScheduledSourceNode.prototype.start;
    AudioScheduledSourceNode.prototype.start = function (...args) {
      if (shouldMutePeriodicAudio()) {
        try {
          this.disconnect();
        } catch (_) {}
      }
      return origStart.apply(this, args);
    };
  }

  if (
    typeof AudioNode === 'function' &&
    AudioNode.prototype &&
    typeof AudioNode.prototype.connect === 'function'
  ) {
    const origConnect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (...args) {
      if (
        typeof AudioScheduledSourceNode === 'function' &&
        this instanceof AudioScheduledSourceNode &&
        shouldMutePeriodicAudio()
      ) {
        return args[0];
      }
      return origConnect.apply(this, args);
    };
  }

  // Silence HTMLAudioElement / new Audio() chimes during the same narrow window.
  if (
    typeof HTMLMediaElement === 'function' &&
    HTMLMediaElement.prototype &&
    typeof HTMLMediaElement.prototype.play === 'function'
  ) {
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      if (shouldMutePeriodicAudio()) {
        try {
          this.pause();
        } catch (_) {}
        return Promise.resolve();
      }
      return origPlay.apply(this, args);
    };
  }
})();
