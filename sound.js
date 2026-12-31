/* ============================================================
   도로시떡집 주문 알림 — 효과음 엔진
   1순위: 도로시 차임벨 MP3 (audio/dorothy-alert.mp3 — "띠링~ 도로시~!")
   2순위(폴백): 자동재생 차단·로드 실패 시 Web Audio API 합성음
   presets: bell(띠링~) · fanfare(팡파레) · chime(반짝)
   ============================================================ */
(function (global) {
  'use strict';

  /* sound.js 옆의 audio/dorothy-alert.mp3 (도로시 차임벨) */
  const SAMPLE_URL = (function () {
    try {
      const s = global.document && global.document.currentScript;
      if (s && s.src) return s.src.replace(/[^\/]*$/, '') + 'audio/dorothy-alert.mp3';
    } catch (e) {}
    return 'audio/dorothy-alert.mp3';
  })();

  const NOTE = {
    C5: 523.25, E5: 659.25, G5: 783.99,
    C6: 1046.50, D6: 1174.66, E6: 1318.51, F6: 1396.91, G6: 1567.98,
    A6: 1760.00, B6: 1975.53, C7: 2093.00, D7: 2349.32, E7: 2637.02,
    F7: 2793.83, G7: 3135.96, A7: 3520.00, C8: 4186.01
  };

  /* 각 음표: n=음이름, t=시작(초), d=여운(초), g=세기, k=음색 */
  const PRESETS = {
    bell: {
      id: 'bell', name: '띠링~', desc: '따뜻한 벨', emoji: '🔔',
      notes: [
        { n: 'C5', t: 0.00, d: 0.75, g: 0.050, k: 'warm' },
        { n: 'C6', t: 0.00, d: 1.10, g: 0.220, k: 'bell' },
        { n: 'E6', t: 0.105, d: 1.10, g: 0.200, k: 'bell' },
        { n: 'G6', t: 0.21, d: 1.60, g: 0.235, k: 'bell' },
        { n: 'C7', t: 0.34, d: 1.10, g: 0.075, k: 'sparkle' }
      ]
    },
    fanfare: {
      id: 'fanfare', name: '팡파레', desc: '경쾌한 코인·축하음', emoji: '🎺',
      notes: [
        { n: 'C6', t: 0.00, d: 0.32, g: 0.155, k: 'coin' },
        { n: 'E6', t: 0.09, d: 0.32, g: 0.155, k: 'coin' },
        { n: 'G6', t: 0.18, d: 0.36, g: 0.165, k: 'coin' },
        { n: 'C7', t: 0.27, d: 0.85, g: 0.205, k: 'coin' },
        { n: 'E7', t: 0.27, d: 0.85, g: 0.070, k: 'sparkle' },
        { n: 'C5', t: 0.27, d: 0.80, g: 0.085, k: 'bell' }
      ]
    },
    chime: {
      id: 'chime', name: '반짝', desc: '하프 차임', emoji: '✨',
      notes: [
        { n: 'F6', t: 0.00, d: 1.50, g: 0.120, k: 'harp' },
        { n: 'A6', t: 0.13, d: 1.50, g: 0.120, k: 'harp' },
        { n: 'C7', t: 0.26, d: 1.70, g: 0.130, k: 'harp' },
        { n: 'F7', t: 0.42, d: 1.30, g: 0.055, k: 'sparkle' },
        { n: 'C8', t: 0.56, d: 0.90, g: 0.024, k: 'sparkle' }
      ]
    }
  };

  const ORDER = ['bell', 'fanfare', 'chime'];

  function clampVol(v) {
    v = Number(v);
    if (!isFinite(v)) v = 0.8;
    return Math.max(0, Math.min(1, v));
  }

  /**
   * Engine을 만든다. getVolume()은 0~1 볼륨을 돌려주는 함수.
   * AudioContext는 첫 재생 순간(또는 unlock())에 만든다.
   */
  function Engine(getVolume) {
    let ctx = null;
    let master = null;
    let comp = null;
    const state = {
      supported: !!(global.AudioContext || global.webkitAudioContext),
      ctxState: 'none',
      lastPreset: null,
      lastMode: null,
      playCount: 0,
      volume: clampVol(typeof getVolume === 'function' ? getVolume() : 0.8),
      log: []
    };
    let sampleEl = null;      // 도로시 차임벨 MP3 (<audio>)
    let sampleUrl = null;
    let fallbackTimer = 0;

    function ensure() {
      const AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return null;
      if (!ctx) {
        try { ctx = new AC({ latencyHint: 'interactive' }); }
        catch (e) { ctx = new AC(); }
        master = ctx.createGain();
        master.gain.value = state.volume;
        comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.knee.value = 18;
        comp.ratio.value = 4;
        comp.attack.value = 0.003;
        comp.release.value = 0.25;
        master.connect(comp);
        comp.connect(ctx.destination);
        state.ctxState = ctx.state;
      }
      if (ctx.state === 'suspended') {
        try {
          const p = ctx.resume();
          if (p && p.then) p.then(function () { state.ctxState = ctx.state; }).catch(function () {});
        } catch (e) {}
      }
      return ctx;
    }

    function addVoice(c, t0, freq, type, peak, dec, att, lpf) {
      const osc = c.createOscillator();
      const gn = c.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      let tail = gn;
      let flt = null;
      if (lpf) {
        flt = c.createBiquadFilter();
        flt.type = 'lowpass';
        flt.frequency.value = lpf;
        gn.connect(flt);
        tail = flt;
      }
      osc.connect(gn);
      tail.connect(master);
      const g = gn.gain;
      const pk = Math.max(0.0004, peak);
      const end = t0 + att + dec;
      g.setValueAtTime(0.0001, t0);
      g.exponentialRampToValueAtTime(pk, t0 + att);
      g.exponentialRampToValueAtTime(0.0001, end);
      osc.start(t0);
      osc.stop(end + 0.06);
      osc.onended = function () {
        try { osc.disconnect(); gn.disconnect(); if (flt) flt.disconnect(); } catch (e) {}
      };
    }

    function playNote(c, n, when) {
      const f = NOTE[n.n];
      if (!f) return;
      const t0 = when + (n.t || 0);
      const g = n.g || 0.15;
      const d = n.d || 0.6;
      if (n.k === 'bell' || n.k === 'warm') {
        /* 따뜻한 마림바·벨: 둥근 사인 + 맑은 배음들 */
        addVoice(c, t0, f, 'sine', g, d, 0.006);
        addVoice(c, t0, f * 2.0, 'sine', g * 0.30, d * 0.55, 0.004);
        addVoice(c, t0, f * 3.01, 'sine', g * 0.12, d * 0.32, 0.003);
        addVoice(c, t0, f * 4.24, 'sine', g * 0.05, d * 0.20, 0.002);
        if (n.k === 'warm') addVoice(c, t0, f * 0.5, 'triangle', g * 0.55, d, 0.03);
      } else if (n.k === 'coin') {
        /* 경쾌한 코인·축하음: 트라이앵글 + 살짝 각진 배음 */
        addVoice(c, t0, f, 'triangle', g, d, 0.005);
        addVoice(c, t0, f, 'square', g * 0.16, d * 0.55, 0.004, 4200);
        addVoice(c, t0, f * 2.0, 'sine', g * 0.22, d * 0.70, 0.003);
      } else if (n.k === 'harp') {
        /* 부드러운 하프 차임: 둥근 트라이앵글 + 사인 배음 */
        addVoice(c, t0, f, 'triangle', g, d, 0.014);
        addVoice(c, t0, f * 2.0, 'sine', g * 0.32, d, 0.010);
        addVoice(c, t0, f * 3.0, 'sine', g * 0.08, d * 0.5, 0.008);
      } else {
        /* 반짝이는 고음 스파클 */
        addVoice(c, t0, f, 'sine', g, d, 0.008);
        addVoice(c, t0, f * 2.0, 'sine', g * 0.20, d * 0.60, 0.006);
      }
    }

    function logMode(id, mode, why) {
      state.lastMode = mode;
      const entry = { id: id, at: Date.now(), mode: mode };
      if (why) entry.why = why;
      state.log.push(entry);
      if (state.log.length > 30) state.log.shift();
    }

    function getSampleEl(url) {
      if (!global.Audio) return null;
      if (sampleEl && sampleUrl === url) return sampleEl;
      sampleUrl = url;
      sampleEl = new global.Audio();
      sampleEl.preload = 'auto';
      sampleEl.src = url;
      try { if (typeof sampleEl.load === 'function') sampleEl.load(); } catch (e) {}
      return sampleEl;
    }

    function playSynth(preset) {
      const c = ensure();
      if (!c) return false;
      const when = c.currentTime + 0.025;
      for (let i = 0; i < preset.notes.length; i++) playNote(c, preset.notes[i], when);
      return true;
    }

    /* 도로시 차임벨 MP3를 먼저 재생한다. 실패하면(자동재생 정책·네트워크·디코딩 오류)
       호출한 프리셋의 기존 Web Audio 합성음으로 안전하게 폴백한다. */
    function playSample(preset) {
      if (!global.Audio) return false;
      const el = getSampleEl(preset.src || SAMPLE_URL);
      if (!el) return false;
      let settled = false;
      clearTimeout(fallbackTimer);
      const fallback = function (why) {
        if (settled) return;
        settled = true;
        clearTimeout(fallbackTimer);
        logMode(preset.id, 'synth', why);
        playSynth(preset);
      };
      const success = function () {
        if (settled) return;
        settled = true;
        clearTimeout(fallbackTimer);
        logMode(preset.id, 'mp3');
      };
      el.onended = null;
      el.onerror = function () { fallback('error'); };
      try { el.pause(); } catch (e) {}
      try { el.currentTime = 0; } catch (e) {}
      try { el.volume = state.volume; } catch (e) {}
      let p = null;
      try { p = el.play(); } catch (e) { fallback('throw'); return true; }
      if (p && typeof p.then === 'function') {
        p.then(success, function (err) { fallback(err && err.name ? err.name : 'reject'); });
      }
      /* 응답이 없거나 구형 브라우저(play()가 undefined)일 때를 위한 안전장치 */
      fallbackTimer = setTimeout(function () {
        if (settled) return;
        if (el.error) { fallback('error'); return; }
        if (!el.paused && el.currentTime > 0) { success(); return; }
        try { el.pause(); } catch (e) {}
        fallback('timeout');
      }, 1500);
      return true;
    }

    function play(id) {
      const preset = PRESETS[id] || PRESETS.bell;
      state.lastPreset = preset.id;
      state.playCount += 1;
      /* 1순위: 도로시 차임벨 MP3 (모든 주문 알림 공통) */
      if (playSample(preset)) return preset.id;
      /* 2순위: 기존 Web Audio 합성음 */
      logMode(preset.id, 'synth');
      playSynth(preset);
      return preset.id;
    }

    function unlock() {
      const c = ensure();
      if (c && c.state === 'suspended') {
        try { c.resume().then(function () { state.ctxState = c.state; }).catch(function () {}); } catch (e) {}
      }
      return state.ctxState;
    }

    function setVolume(v) {
      state.volume = clampVol(v);
      if (sampleEl) { try { sampleEl.volume = state.volume; } catch (e) {} }
      if (master && ctx) {
        try { master.gain.setTargetAtTime(state.volume, ctx.currentTime, 0.02); }
        catch (e) { master.gain.value = state.volume; }
      } else if (master) {
        master.gain.value = state.volume;
      }
      return state.volume;
    }

    function getState() {
      return {
        supported: state.supported,
        ctxState: ctx ? ctx.state : 'none',
        lastPreset: state.lastPreset,
        lastMode: state.lastMode,
        playCount: state.playCount,
        volume: state.volume,
        sampleUrl: sampleUrl || SAMPLE_URL,
        log: state.log.slice(-10)
      };
    }

    /* 첫 주문 알림이 바로 울리도록 차임벨 MP3를 미리 받아 둔다 */
    try { getSampleEl(SAMPLE_URL); } catch (e) {}

    return { play: play, unlock: unlock, setVolume: setVolume, getState: getState, ensure: ensure };
  }

  global.DorothySound = { Engine: Engine, PRESETS: PRESETS, ORDER: ORDER, NOTE: NOTE, SAMPLE_URL: SAMPLE_URL };
})(typeof window !== 'undefined' ? window : this);
