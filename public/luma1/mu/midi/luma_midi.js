// Luma-mu MIDI firmware: parameter tables, presets, value formatting and MIDI
// messages for every channel (1..8 sample players, 9 bass, 10 drums). No DOM
// code here, so the same file can be dropped into Luma.tools later. It
// mirrors patch.c in the firmware: test/check_web.sh checks that they agree.

(function (root) {
  'use strict';

  const LIN = 'lin', LOG = 'log', ENUM = 'enum', BIP = 'bip';

  //--------------------------------------------------------------------
  // Channels 1..8: sample players (one per Luma-mu slot)
  //--------------------------------------------------------------------
  // Order = firmware parameter index (SP_*)
  const SAMPLE_PARAMS = [
    { id: 'volume',   name: 'Volume',        lo: 0,   hi: 127,   curve: LIN,  cc: 7,  group: 'level',    unit: 'volume' },
    { id: 'release',  name: 'Release',       lo: 2,   hi: 4000,  curve: LOG,  cc: 72, group: 'envelope', unit: 'ms' },
    { id: 'attack',   name: 'Attack',        lo: 0.5, hi: 2000,  curve: LOG,  cc: 73, group: 'envelope', unit: 'attack' },
    { id: 'cutoff',   name: 'Cutoff',        lo: 100, hi: 16000, curve: LOG,  cc: 74, group: 'level',    unit: 'Hz', offAt127: 'off' },
    { id: 'decay',    name: 'Decay',         lo: 10,  hi: 10000, curve: LOG,  cc: 75, group: 'envelope', unit: 'ms', offAt127: 'none' },
    { id: 'coarse',   name: 'Coarse Tune',   lo: -24, hi: 24,    curve: BIP,  cc: 76, group: 'pitch',    unit: 'st' },
    { id: 'fine',     name: 'Fine Tune',     lo: -50, hi: 50,    curve: BIP,  cc: 77, group: 'pitch',    unit: 'cents' },
    { id: 'root',     name: 'Root Key',      lo: 0,   hi: 127,   curve: LIN,  cc: 78, group: 'pitch',    unit: 'note' },
    { id: 'start',    name: 'Start',         lo: 0,   hi: 127,   curve: LIN,  cc: 79, group: 'playback', unit: 'start' },
    { id: 'reverse',  name: 'Reverse',       lo: 0,   hi: 2,     curve: ENUM, cc: 80, group: 'playback', choices: ['off', 'on'] },
    { id: 'loop',     name: 'Loop',          lo: 0,   hi: 2,     curve: ENUM, cc: 81, group: 'playback', choices: ['off', 'on'] },
    { id: 'gate',     name: 'Note Off',      lo: 0,   hi: 2,     curve: ENUM, cc: 82, group: 'playback', choices: ['one-shot', 'gate (releases)'] },
    { id: 'mono',     name: 'Voices',        lo: 0,   hi: 2,     curve: ENUM, cc: 83, group: 'playback', choices: ['poly', 'mono'] },
    { id: 'velocity', name: 'Velocity',      lo: 0,   hi: 100,   curve: LIN,  cc: 84, group: 'level',    unit: '%' },
    // Value 0 = no interpolation, 1 = linear (the default); shown mu-Law first
    { id: 'interp',   name: 'Interpolation', lo: 0,   hi: 2,     curve: ENUM, cc: 85, group: 'pitch',    choices: ['Double mu-Law', 'mu-Law'], order: [1, 0] },
  ];

  // Factory values, as patch_factory_samples() sets them (raw)
  const SAMPLE_DEFAULTS = { volume: 100, release: null, attack: 0, cutoff: 127, decay: 127, coarse: 64, fine: 64,
                            root: 60, start: 0, reverse: 0, loop: 0, gate: 0, mono: 0, velocity: null, interp: 127 };

  function sampleDefaultRaw() {
    return SAMPLE_PARAMS.map(p => {
      if (p.id === 'release') return paramRaw(p, 60);
      if (p.id === 'velocity') return paramRaw(p, 100);
      return SAMPLE_DEFAULTS[p.id];
    });
  }

  //--------------------------------------------------------------------
  // Channel 9: bass synth
  //--------------------------------------------------------------------
  // Order = firmware parameter index (BP_*)
  const BASS_PARAMS = [
    { id: 'wave',     name: 'Waveform',     lo: 0,   hi: 4,    curve: ENUM, cc: 70,  group: 'osc',  choices: ['saw', 'pulse', 'triangle', 'sine'] },
    { id: 'reso',     name: 'Resonance',    lo: 0,   hi: 100,  curve: LIN,  cc: 71,  group: 'filter', unit: '%' },
    { id: 'release',  name: 'Release',      lo: 2,   hi: 4000, curve: LOG,  cc: 72,  group: 'amp',  unit: 'ms' },
    { id: 'attack',   name: 'Attack',       lo: 1,   hi: 4000, curve: LOG,  cc: 73,  group: 'amp',  unit: 'ms' },
    { id: 'cutoff',   name: 'Cutoff',       lo: 30,  hi: 6000, curve: LOG,  cc: 74,  group: 'filter', unit: 'Hz' },
    { id: 'decay',    name: 'Decay',        lo: 5,   hi: 4000, curve: LOG,  cc: 75,  group: 'amp',  unit: 'ms' },
    { id: 'lfoRate',  name: 'Rate',         lo: 0.1, hi: 30,   curve: LOG,  cc: 76,  group: 'lfo',  unit: 'rate' },
    { id: 'vibrato',  name: 'Vibrato',      lo: 0,   hi: 100,  curve: LIN,  cc: 77,  group: 'lfo',  unit: 'cents' },
    { id: 'sustain',  name: 'Sustain',      lo: 0,   hi: 100,  curve: LIN,  cc: 79,  group: 'amp',  unit: '%' },
    { id: 'pw',       name: 'Pulse Width',  lo: 50,  hi: 5,    curve: LIN,  cc: 80,  group: 'osc',  unit: '%' },
    { id: 'sub',      name: 'Sub Level',    lo: 0,   hi: 100,  curve: LIN,  cc: 81,  group: 'osc',  unit: '%' },
    { id: 'drive',    name: 'Drive',        lo: 0,   hi: 100,  curve: LIN,  cc: 83,  group: 'filter', unit: '%' },
    { id: 'famt',     name: 'Env Amount',   lo: -48, hi: 48,   curve: BIP,  cc: 85,  group: 'fenv', unit: 'st' },
    { id: 'fa',       name: 'Attack',       lo: 1,   hi: 4000, curve: LOG,  cc: 86,  group: 'fenv', unit: 'ms' },
    { id: 'fd',       name: 'Decay',        lo: 5,   hi: 4000, curve: LOG,  cc: 87,  group: 'fenv', unit: 'ms' },
    { id: 'fs',       name: 'Sustain',      lo: 0,   hi: 100,  curve: LIN,  cc: 88,  group: 'fenv', unit: '%' },
    { id: 'fr',       name: 'Release',      lo: 2,   hi: 4000, curve: LOG,  cc: 89,  group: 'fenv', unit: 'ms' },
    { id: 'keytrack', name: 'Key Track',    lo: 0,   hi: 100,  curve: LIN,  cc: 90,  group: 'filter', unit: '%' },
    { id: 'lfoCut',   name: 'To Cutoff',    lo: 0,   hi: 100,  curve: LIN,  cc: 102, group: 'lfo',  unit: '%' },
    { id: 'lfoPw',    name: 'To Pulse W.',  lo: 0,   hi: 100,  curve: LIN,  cc: 103, group: 'lfo',  unit: '%' },
    { id: 'velAmp',   name: 'Velocity',     lo: 0,   hi: 100,  curve: LIN,  cc: 104, group: 'amp',  unit: '%' },
    { id: 'velCut',   name: 'Vel > Cutoff', lo: 0,   hi: 100,  curve: LIN,  cc: 105, group: 'filter', unit: '%' },
    { id: 'mode',     name: 'Voice Mode',   lo: 0,   hi: 3,    curve: ENUM, cc: 106, group: 'voice', choices: ['poly', 'mono', 'legato'] },
    { id: 'fine',     name: 'Fine Tune',    lo: -50, hi: 50,   curve: BIP,  cc: 107, group: 'osc',  unit: 'cents' },
    { id: 'octave',   name: 'Octave',       lo: 0,   hi: 5,    curve: ENUM, cc: 108, group: 'osc',  choices: ['−2', '−1', '0', '+1', '+2'] },
    { id: 'ftype',    name: 'Type',         lo: 0,   hi: 3,    curve: ENUM, cc: 109, group: 'filter', choices: ['low pass', 'band pass', 'high pass'] },
    { id: 'glide',    name: 'Glide Time',   lo: 1,   hi: 2000, curve: LOG,  cc: 5,   group: 'voice', unit: 'ms' },
    { id: 'glideOn',  name: 'Glide',        lo: 0,   hi: 2,    curve: ENUM, cc: 65,  group: 'voice', choices: ['off', 'on'] },
    { id: 'volume',   name: 'Volume',       lo: 0,   hi: 127,  curve: LIN,  cc: 7,   group: 'amp',  unit: 'volume' },
  ];

  const BASS_DEFAULTS = { attack: 2, decay: 600, sustain: 100, release: 120, cutoff: 400, pw: 50, fa: 1, fd: 250,
                          fs: 0, fr: 150, keytrack: 50, velAmp: 60, velCut: 30, glide: 60,
                          wave: 0, mode: 0, ftype: 0, glideOn: 0, reso: 0, sub: 0, drive: 0, famt: 0 };
  // Program change n on channel 9 loads BASS_PRESETS[n] (volume is kept)
  const BASS_PRESETS = [
    { name: 'Saw Bass', wave: 0, reso: 30, famt: 30, sub: 30, drive: 20 },
    { name: 'Square Sub', wave: 1, cutoff: 1200, reso: 10, famt: 12, sub: 60, drive: 10 },
    { name: 'Acid', wave: 0, cutoff: 250, reso: 85, famt: 40, fd: 180, drive: 40, mode: 2, glideOn: 1, velCut: 50 },
    { name: 'Soft Tri', wave: 2, cutoff: 3000, attack: 5, famt: 0, sub: 20, keytrack: 0 },
    { name: 'Pluck', wave: 1, pw: 30, cutoff: 600, reso: 35, famt: 40, fd: 120, decay: 300, sustain: 0, release: 100 },
  ];

  // Raw values of a bass preset, in BASS_PARAMS order (patch.c patch_factory_bass)
  function bassPresetRaw(index) {
    const b = Object.assign({}, BASS_DEFAULTS, BASS_PRESETS[index]);
    const fixed = { lfoRate: null, vibrato: 0, lfoCut: 0, lfoPw: 0, fine: 64, octave: null, volume: 100 };
    return BASS_PARAMS.map(p => {
      if (p.id === 'lfoRate') return paramRaw(p, 5);
      if (p.id === 'octave') return paramRaw(p, 2);       // 0 octaves
      if (p.id in fixed) return fixed[p.id];
      return paramRaw(p, b[p.id]);
    });
  }

  //--------------------------------------------------------------------
  // Channel 10: drum synth (one sound across the keyboard)
  //--------------------------------------------------------------------
  // Order = firmware parameter index (DP_*). panel = position of Luma-mu's
  // sample knob (0..7) that selects it on the front panel.
  const DRUM_PARAMS = [
    { id: 'tune',      name: 'Tune',        lo: -24, hi: 24,    curve: BIP,  cc: 102, panel: 0, group: 'panel', unit: 'st' },
    { id: 'decay',     name: 'Decay',       lo: -2,  hi: 2,     curve: BIP,  cc: 103, panel: 1, group: 'panel', unit: 'x' },
    { id: 'bend',      name: 'Bend',        lo: 0,   hi: 48,    curve: LIN,  cc: 104, panel: 2, group: 'panel', unit: 'st' },
    { id: 'snap',      name: 'Snap',        lo: 0,   hi: 100,   curve: LIN,  cc: 105, panel: 3, group: 'panel', unit: '%' },
    { id: 'tone',      name: 'Tone',        lo: 100, hi: 11000, curve: LOG,  cc: 106, panel: 4, group: 'panel', unit: 'Hz' },
    { id: 'click',     name: 'Click',       lo: 0,   hi: 100,   curve: LIN,  cc: 107, panel: 5, group: 'panel', unit: '%' },
    { id: 'drive',     name: 'Drive',       lo: 0,   hi: 100,   curve: LIN,  cc: 108, panel: 6, group: 'panel', unit: '%' },
    { id: 'bendTime',  name: 'Bend Time',   lo: 1,   hi: 300,   curve: LOG,  cc: 109, panel: 7, group: 'panel', unit: 'ms' },
    { id: 'level',     name: 'Level',       lo: 0,   hi: 127,   curve: LIN,  cc: 70, group: 'output', unit: 'level' },
    { id: 'bodyLevel', name: 'Level',       lo: 0,   hi: 100,   curve: LIN,  cc: 71, group: 'body', unit: '%' },
    { id: 'bodyWave',  name: 'Wave',        lo: 0,   hi: 3,     curve: ENUM, cc: 72, group: 'body', choices: ['sine', 'triangle', 'square'] },
    { id: 'bodyPitch', name: 'Pitch',       lo: 20,  hi: 2000,  curve: LOG,  cc: 73, group: 'body', unit: 'Hz' },
    { id: 'bodyDecay', name: 'Decay',       lo: 5,   hi: 2000,  curve: LOG,  cc: 74, group: 'body', unit: 'ms' },
    { id: 'metalLevel',name: 'Level',       lo: 0,   hi: 100,   curve: LIN,  cc: 75, group: 'metal', unit: '%' },
    { id: 'partials',  name: 'Partials',    lo: 0,   hi: 2,     curve: ENUM, cc: 76, group: 'metal', choices: ['2 (bell)', '6 (cymbal)'] },
    { id: 'metalPitch',name: 'Pitch',       lo: 80,  hi: 1500,  curve: LOG,  cc: 77, group: 'metal', unit: 'Hz' },
    { id: 'metalTone', name: 'Tone',        lo: 200, hi: 11000, curve: LOG,  cc: 78, group: 'metal', unit: 'Hz' },
    { id: 'metalDecay',name: 'Decay',       lo: 5,   hi: 2000,  curve: LOG,  cc: 79, group: 'metal', unit: 'ms' },
    { id: 'noiseFilter', name: 'Filter',    lo: 0,   hi: 3,     curve: ENUM, cc: 80, group: 'noise', choices: ['low pass', 'band pass', 'high pass'] },
    { id: 'noiseQ',    name: 'Resonance',   lo: 0.5, hi: 12,    curve: LOG,  cc: 81, group: 'noise', unit: 'Q' },
    { id: 'noiseDecay',name: 'Decay',       lo: 5,   hi: 2000,  curve: LOG,  cc: 82, group: 'noise', unit: 'ms' },
    { id: 'bursts',    name: 'Bursts',      lo: 0,   hi: 6,     curve: ENUM, cc: 83, group: 'noise', choices: ['1', '2', '3', '4', '5', '6'] },
    { id: 'gap',       name: 'Burst Gap',   lo: 2,   hi: 40,    curve: LIN,  cc: 84, group: 'noise', unit: 'ms' },
    { id: 'distortion',name: 'Distortion',  lo: 0,   hi: 4,     curve: ENUM, cc: 85, group: 'effects', choices: ['off', 'hard clip', 'fold', 'crush'] },
    { id: 'distAmount',name: 'Amount',      lo: 0,   hi: 100,   curve: LIN,  cc: 86, group: 'effects', unit: '%' },
    { id: 'echoSend',  name: 'Echo Send',   lo: 0,   hi: 100,   curve: LIN,  cc: 87, group: 'effects', unit: '%' },
    { id: 'velocity',  name: 'Velocity',    lo: 0,   hi: 100,   curve: LIN,  cc: 88, group: 'output', unit: '%' },
    { id: 'keyTrack',  name: 'Key Track',   lo: 0,   hi: 100,   curve: LIN,  cc: 89, group: 'output', unit: '%' },
  ];

  // Drum channel settings that are not part of a sound (kept on program
  // change). Volume is per channel; the echo is one, shared by all drum
  // channels (any drum channel's CC 91 / 92 sets it).
  const DRUM_GLOBALS = [
    { id: 'volume',       name: 'Volume',        lo: 0, hi: 127, curve: LIN, cc: 7,  group: 'output', unit: 'volume', def: 100 },
    { id: 'echoTime',     name: 'Echo Time',     lo: 5, hi: 250, curve: LOG, cc: 91, group: 'effects', unit: 'ms', defValue: 60, shared: true },
    { id: 'echoFeedback', name: 'Echo Feedback', lo: 0, hi: 90,  curve: LIN, cc: 92, group: 'effects', unit: '%', defValue: 50, shared: true },
  ];

  // Drum channels 10..16 and the factory sound of each (patch.c drum_channel_defaults)
  const CH_DRUM_FIRST = 10, N_DRUM_CH = 7;
  const DRUM_CHANNEL_DEFAULTS = [0, 2, 4, 5, 6, 3, 8];
  const isDrumChannel = (ch) => ch >= CH_DRUM_FIRST && ch < CH_DRUM_FIRST + N_DRUM_CH;

  // Luma.tools Drum Synth presets (luma_drumsynth.js), as in patch.c.
  // Program change n on channel 10 loads DRUM_PRESETS[n].
  const DS_DEFAULTS = {
    level: 100, bodyLevel: 0, bodyWave: 0, bodyPitch: 100, bend: 0, bendTime: 20, bodyDecay: 200,
    metalLevel: 0, partials: 1, metalPitch: 400, metalTone: 6000, metalDecay: 100,
    snap: 0, noiseFilter: 2, tone: 5000, noiseQ: 0.7, noiseDecay: 100, bursts: 1, gap: 10,
    click: 0, drive: 0,
  };
  const DRUM_PRESETS = [
    { name: 'Bass', bodyLevel: 100, bodyPitch: 50, bend: 30, bendTime: 40, bodyDecay: 450, click: 30, drive: 20 },
    { name: 'Rimshot', bodyLevel: 60, bodyWave: 1, bodyPitch: 480, bend: 2, bendTime: 5, bodyDecay: 30,
      snap: 50, noiseFilter: 1, tone: 2500, noiseQ: 2, noiseDecay: 25, click: 60 },
    { name: 'Snare', bodyLevel: 60, bodyWave: 1, bodyPitch: 185, bend: 7, bendTime: 15, bodyDecay: 120,
      snap: 80, noiseFilter: 2, tone: 1800, noiseDecay: 180, click: 20, drive: 10 },
    { name: 'Claps', level: 115, snap: 100, noiseFilter: 1, tone: 1100, noiseQ: 1.2, noiseDecay: 180, bursts: 4, gap: 10 },
    { name: 'Hihat', level: 120, metalLevel: 70, metalPitch: 400, metalTone: 6000, metalDecay: 50,
      snap: 50, noiseFilter: 2, tone: 7000, noiseDecay: 40 },
    { name: 'Open Hihat', level: 115, metalLevel: 70, metalPitch: 400, metalTone: 6000, metalDecay: 400,
      snap: 50, noiseFilter: 2, tone: 7000, noiseDecay: 400 },
    { name: 'Tom', bodyLevel: 100, bodyPitch: 110, bend: 10, bendTime: 60, bodyDecay: 350,
      snap: 10, noiseFilter: 0, tone: 3000, noiseDecay: 60 },
    { name: 'Conga', bodyLevel: 100, bodyPitch: 330, bend: 4, bendTime: 10, bodyDecay: 180, click: 25 },
    { name: 'Cowbell', level: 75, metalLevel: 100, partials: 0, metalPitch: 540, metalTone: 400, metalDecay: 400 },
    { name: 'Cabasa', level: 120, snap: 100, noiseFilter: 2, tone: 5000, noiseDecay: 60 },
    { name: 'Tamb', level: 127, metalLevel: 60, metalPitch: 600, metalTone: 5000, metalDecay: 150,
      snap: 60, noiseFilter: 2, tone: 6000, noiseDecay: 150, bursts: 2, gap: 15 },
    { name: 'Cymbal', level: 110, metalLevel: 60, metalPitch: 450, metalTone: 7000, metalDecay: 1500,
      snap: 40, noiseFilter: 2, tone: 8000, noiseDecay: 1200 },
  ];

  // Raw values of a drum preset, in DRUM_PARAMS order (patch.c drum_from_preset)
  function drumPresetRaw(index) {
    const ps = Object.assign({}, DS_DEFAULTS, DRUM_PRESETS[index]);
    const physical = Object.assign({}, ps, {
      tune: 0, decay: 0, bursts: ps.bursts - 1, distAmount: 50, echoSend: 0, velocity: 100, keyTrack: 100,
    });
    return DRUM_PARAMS.map(p => (p.id === 'distortion' ? 0 : paramRaw(p, physical[p.id])));   // off = 0, as patch.c
  }

  function drumGlobalDefaultRaw(g) {
    return g.def !== undefined ? g.def : paramRaw(g, g.defValue);
  }

  //--------------------------------------------------------------------
  // Values
  //--------------------------------------------------------------------
  // raw 0..127 -> physical value (patch.c param_value)
  function paramValue(p, raw) {
    raw = Math.max(0, Math.min(127, raw | 0));
    const x = raw / 127;
    switch (p.curve) {
      case LOG: return p.lo * Math.pow(p.hi / p.lo, x);
      case ENUM: return (raw * p.hi) >> 7;
      case BIP: return raw >= 64 ? (raw - 64) / 63 * p.hi : (64 - raw) / 64 * p.lo;
      default: return p.lo + (p.hi - p.lo) * x;
    }
  }

  // physical value -> raw 0..127 (patch.c param_raw)
  function paramRaw(p, v) {
    let r;
    switch (p.curve) {
      case LOG: r = 127 * Math.log(v / p.lo) / Math.log(p.hi / p.lo); break;
      case ENUM: r = ((2 * v + 1) * 64) / p.hi; break;   // middle of its range
      case BIP: r = v >= 0 ? 64 + v / p.hi * 63 : 64 - v / p.lo * 64; break;
      default: r = 127 * (v - p.lo) / (p.hi - p.lo); break;
    }
    r = Math.max(0, Math.min(127, r));
    return Math.floor(r + 0.5);
  }

  const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  function noteName(n) { return NOTE_NAMES[n % 12] + (Math.floor(n / 12) - 1); }

  function fmtNumber(v, digits) {
    return Math.abs(v) >= 100 ? Math.round(v).toString() : v.toFixed(digits);
  }

  // Display text for a raw value
  function formatValue(p, raw) {
    if (p.curve === ENUM) return p.choices[paramValue(p, raw)];
    if (p.offAt127 && raw >= 127) return p.offAt127;
    const v = paramValue(p, raw);
    switch (p.unit) {
      case 'Hz': return v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 1 : 2) + ' kHz' : Math.round(v) + ' Hz';
      case 'ms': return v >= 1000 ? (v / 1000).toFixed(2) + ' s' : fmtNumber(v, 1) + ' ms';
      case 'attack': return v < 1 ? '0 ms' : (v >= 1000 ? (v / 1000).toFixed(2) + ' s' : fmtNumber(v, 1) + ' ms');
      case 'st': return (v > 0 && p.curve === BIP ? '+' : '') + v.toFixed(1) + ' st';
      case 'cents': return (v > 0 && p.curve === BIP ? '+' : '') + Math.round(v) + ' ct';
      case 'x': return '×' + Math.pow(2, v).toFixed(2);
      case '%': return Math.round(v) + ' %';
      case 'Q': return 'Q ' + v.toFixed(1);
      case 'rate': return v.toFixed(v < 1 ? 2 : 1) + ' Hz';
      case 'note': return noteName(raw);
      case 'start': return raw === 0 ? 'beginning' : (raw * 128) + ' smp';
      case 'level': return raw === 0 ? '−∞ dB' : (40 * Math.log10(raw / 100)).toFixed(1) + ' dB';
      case 'volume': return raw === 0 ? '−∞ dB' : (40 * Math.log10(raw / 127)).toFixed(1) + ' dB';
      default: return fmtNumber(v, 1);
    }
  }

  //--------------------------------------------------------------------
  // MIDI (channels 1..16)
  //--------------------------------------------------------------------
  const CH_BASS = 9, CC_SAVE = 119, CC_MOD = 1, CC_SUSTAIN = 64;
  const NAME_LEN = 12, LIB_SLOTS = 128;

  // Preset protocol (synth.h PRESET PROTOCOL): CCs only, no SysEx.
  const PROTO = {
    bank: 0, panelLink: 3,
    libQuery: 110, dump: 111, nameClear: 112, nameChar: 113, storeArm: 114, store: 115,
    cpuRequest: 118, cpuChannel: 16,
    // Replies (the Luma-mu ignores these numbers as input)
    rLibSlot: 20, rLibEnd: 21, rNameBegin: 22, rNameChar: 23, rDumpEnd: 24,
    rCpuPeak: 25, rCpuAverage: 26, rCpuDropouts: 27,
  };

  const cc = (ch, n, value) => [0xB0 | (ch - 1), n & 127, value & 127];
  const msg = {
    cc,
    program: (ch, n) => [0xC0 | (ch - 1), n & 127],
    noteOn: (ch, note, vel) => [0x90 | (ch - 1), note & 127, Math.max(1, vel & 127)],
    noteOff: (ch, note) => [0x80 | (ch - 1), note & 127, 0],
    bend: (ch, value14) => [0xE0 | (ch - 1), value14 & 127, (value14 >> 7) & 127],   // 0..16383, 8192 = centre
    allNotesOff: (ch) => cc(ch, 123, 0),
    save: () => cc(10, CC_SAVE, 127),   // any channel works
    cpuRequest: () => cc(PROTO.cpuChannel, PROTO.cpuRequest, 0),
    // Lists of messages, sent in order
    loadFactory: (ch, n) => [cc(ch, PROTO.bank, 0), msg.program(ch, n)],
    loadUser: (ch, slot) => [cc(ch, PROTO.bank, 1), msg.program(ch, slot)],
    setName: (ch, name) => [cc(ch, PROTO.nameClear, 0),
      ...cleanName(name).split('').map(c => cc(ch, PROTO.nameChar, c.charCodeAt(0)))],
    store: (ch, slot, name) => [...msg.setName(ch, name), cc(ch, PROTO.storeArm, 127), cc(ch, PROTO.store, slot)],
    libQuery: (ch, slot) => cc(ch, PROTO.libQuery, slot),
    dump: (ch) => cc(ch, PROTO.dump, 127),
    panelLink: (ch) => cc(ch, PROTO.panelLink, 127),
  };

  // Printable ASCII, at most 12 characters
  function cleanName(name) {
    return String(name || '').replace(/[^\x20-\x7E]/g, '').replace(/ {2,}/g, ' ').trim().slice(0, NAME_LEN);
  }

  // Turns the Luma-mu's replies into events. Feed it every incoming MIDI
  // message; it calls onEvent with one of:
  //   { type: 'cpu', peak, average, dropouts }
  //   { type: 'library', channel, slot, used, name }
  //   { type: 'param', channel, cc, value }    (a dump, one per parameter)
  //   { type: 'dumpEnd', channel, name }
  // Messages that are not replies are ignored.
  function ReplyParser(onEvent) {
    const name = {}, lib = {};
    let cpu = {};
    return function feed(data) {
      if (data.length < 3 || (data[0] & 0xF0) !== 0xB0) return;
      const ch = (data[0] & 15) + 1, n = data[1], v = data[2];
      switch (n) {
        case PROTO.rCpuPeak: cpu = { peak: v }; return;
        case PROTO.rCpuAverage: cpu.average = v; return;
        case PROTO.rCpuDropouts: if ('peak' in cpu) onEvent({ type: 'cpu', ...cpu, dropouts: v }); cpu = {}; return;
        case PROTO.rLibSlot: lib[ch] = v; name[ch] = ''; return;
        case PROTO.rNameBegin: name[ch] = ''; return;
        case PROTO.rNameChar: name[ch] = (name[ch] || '') + String.fromCharCode(v); return;
        case PROTO.rLibEnd:
          if (lib[ch] !== undefined) onEvent({ type: 'library', channel: ch, slot: lib[ch], used: v === 1, name: v === 1 ? name[ch] : '' });
          lib[ch] = undefined; name[ch] = '';
          return;
        case PROTO.rDumpEnd: onEvent({ type: 'dumpEnd', channel: ch, name: name[ch] || '' }); name[ch] = ''; return;
        default: onEvent({ type: 'param', channel: ch, cc: n, value: v });
      }
    };
  }

  const api = {
    SAMPLE_PARAMS, sampleDefaultRaw,
    BASS_PARAMS, BASS_PRESETS, bassPresetRaw,
    DRUM_PARAMS, DRUM_GLOBALS, DRUM_PRESETS, drumPresetRaw, drumGlobalDefaultRaw,
    CH_DRUM_FIRST, N_DRUM_CH, DRUM_CHANNEL_DEFAULTS, isDrumChannel,
    DRUM_ROOT_KEY: 60, CH_BASS, CC_SAVE, CC_MOD, CC_SUSTAIN, NAME_LEN, LIB_SLOTS,
    PROTO, ReplyParser, cleanName,
    paramValue, paramRaw, formatValue, noteName, msg,
  };
  root.LumaMidi = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
