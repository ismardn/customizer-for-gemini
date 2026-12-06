(() => {
  'use strict';

  if (window.self !== window.top) return;
  if (window.__gemPeriodicGuardInstalled) return;
  window.__gemPeriodicGuardInstalled = true;

  function shouldMutePeriodicAudio() {
    const root = document.documentElement;
    if (!root || root.getAttribute('data-gem-disable-periodic') !== 'true') {
      return false;
    }
    const muteUntil = Number(root.getAttribute('data-gem-audio-mute-until') || 0);
    if (Number.isFinite(muteUntil) && muteUntil > Date.now()) {
      return true;
    }
    return Boolean(
      document.querySelector('compact-periodic-picker, .popover-menu.periodic-compact')
    );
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
