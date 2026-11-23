// Drum Synth (Luma-1): makes drum sounds into the Sample Editor.
//
// Like the analog drum machines, every sound is a mix of four sources, each
// with its own envelope:
//   Body   an oscillator whose pitch drops fast: kick, tom, conga, the tone of a snare
//   Metal  square waves at inharmonic pitches (the 808's cymbal and cowbell)
//   Noise  filtered white noise: snare, hats, shakers; several bursts make a clap
//   Click  a very short transient for the attack
// then Drive (saturation) and the sample's length. Presets set every control.
//
// Type "LM-1 hi-hat loop" makes a hi-hat the way the LM-1's was: a continuous
// sound (it was a mallet roll) that loops without a seam, played through a
// decaying envelope from wherever the loop happens to be (see luma_hihat.js).
// Metal and Noise ring continuously, a Roll of quick hits can excite them, and
// the Hi-hat controls are the HIHAT slot's: dragging the loop to that slot
// takes its Decay and Random start along.
// The sound is made again whenever a control changes; Repeat plays it over and
// over while you adjust it. The synth has its own Undo and Redo for its settings.

// Groups: [title, controls, type, host] where type limits the group to "shot" or
// "loop", and host is the id of an element to put its controls in instead of a column.
// Controls: [key, label, min, max, unit, scale], or [key, label, [choices]];
// scale "log" for frequencies and times. Metal and Noise decays apply to one shots.
const DS_TYPES = ["one shot", "LM-1 hi-hat loop"];
const dsIsLoop = (p) => p.type === DS_TYPES[1];
// A loop rings steadily: these only shape a one shot
const DS_SHOT_ONLY = ["metalDecay", "noiseDecay", "noiseBursts", "noiseGap", "click"];
const DS_GROUPS = [
  // Type sits in the Preset row (ds_header_controls), not a column of its own
  ["Sound", [
    ["type", "Type", DS_TYPES]
  ], undefined, "ds_header_controls"],
  ["Body", [
    ["bodyLevel", "Level", 0, 100, "%"],
    ["bodyWave", "Wave", ["sine", "triangle", "square"]],
    ["bodyPitch", "Pitch", 20, 2000, "Hz", "log"],
    ["bodyBend", "Bend", 0, 48, "st"],
    ["bodyBendMs", "Bend Time", 1, 300, "ms", "log"],
    ["bodyDecay", "Decay", 5, 2000, "ms", "log"]
  ], "shot"],
  ["Metal", [
    ["metalLevel", "Level", 0, 100, "%"],
    ["metalPartials", "Partials", ["2 (bell)", "6 (cymbal)"]],
    ["metalPitch", "Pitch", 80, 1500, "Hz", "log"],
    ["metalTone", "Tone", 200, 11000, "Hz", "log"],
    ["metalDecay", "Decay", 5, 2000, "ms", "log"]
  ]],
  ["Noise", [
    ["noiseLevel", "Level", 0, 100, "%"],
    ["noiseFilter", "Filter", ["low pass", "band pass", "high pass"]],
    ["noiseCutoff", "Cutoff", 100, 11000, "Hz", "log"],
    ["noiseQ", "Resonance", 0.5, 12, "", "log"],
    ["noiseDecay", "Decay", 5, 2000, "ms", "log"],
    ["noiseBursts", "Bursts", 1, 6, ""],
    ["noiseGap", "Burst Gap", 2, 40, "ms"]
  ]],
  ["Roll", [
    ["rollRate", "Rate", 0, 60, "/s"],
    ["rollHitDecay", "Hit Decay", 5, 200, "ms", "log"],
    ["rollVariation", "Unevenness", 0, 100, "%"]
  ], "loop"],
  ["Hi-hat", [
    ["hhDecay", "Decay", 30, 2000, "ms"],
    ["hhRandom", "Random Start", ["off", "on"]]
  ], "loop"],
  ["Effects", [
    ["distortion", "Distortion", ["off", "hard clip", "fold", "crush"]],
    ["distortionAmount", "Amount", 0, 100, "%"],
    ["echoes", "Echoes", 0, 8, ""],
    ["echoDelay", "Delay", 5, 300, "ms", "log"],
    ["echoFade", "Fade", 0, 95, "%"]
  ]],
  ["Output", [
    ["click", "Click", 0, 100, "%"],
    ["drive", "Drive", 0, 100, "%"],
    ["length", "Length", ["2k", "4k", "8k", "16k", "32k"]]
  ]]
];

const DS_DEFAULTS = {
  bodyLevel: 0, bodyWave: "sine", bodyPitch: 100, bodyBend: 0, bodyBendMs: 20, bodyDecay: 200,
  metalLevel: 0, metalPartials: "6 (cymbal)", metalPitch: 400, metalTone: 6000, metalDecay: 100,
  noiseLevel: 0, noiseFilter: "high pass", noiseCutoff: 5000, noiseQ: 0.7, noiseDecay: 100, noiseBursts: 1, noiseGap: 10,
  click: 0, drive: 0, length: "8k",
  distortion: "off", distortionAmount: 50, echoes: 0, echoDelay: 60, echoFade: 50,
  // A loop starts as the LM-1's: a continuous roll of overlapping hits
  type: "one shot", rollRate: 32, rollHitDecay: 90, rollVariation: 30, hhDecay: 250, hhRandom: "off"
};

// Length in samples: "8k" is 8192 (a slot holds up to 32k on the Luma-1, 16k on the Luma-Mu).
// A page that sets DS_FIXED_LENGTH (the Luma-Mu editor: every slot is 16k) has no Length control.
const dsLengthSamples = (length) => parseInt(length, 10) * 1024;
// A Luma-1 hi-hat loop is heard through its whole size class (2 KB, 4 KB, 8 KB or 32 KB; see
// luma_hihat.js): 16k would loop with 16 KB of silence, and 2k can't reach the Luma-1 as exactly
// 2048 bytes (its SysEx receiver), so a loop is made 4k, 8k or 32k.
const DS_LOOP_LENGTH = { "2k": "4k", "16k": "32k" };
const dsLength = (p) => typeof DS_FIXED_LENGTH === "string" ? DS_FIXED_LENGTH
  : (dsIsLoop(p) && DS_LOOP_LENGTH[p.length]) || p.length;

// Named for the Luma-1's slots
const DS_PRESETS = {
  "Bass": { bodyLevel: 100, bodyPitch: 50, bodyBend: 30, bodyBendMs: 40, bodyDecay: 450, click: 30, drive: 20, length: "16k" },
  "Snare": { bodyLevel: 60, bodyWave: "triangle", bodyPitch: 185, bodyBend: 7, bodyBendMs: 15, bodyDecay: 120,
    noiseLevel: 80, noiseFilter: "high pass", noiseCutoff: 1800, noiseDecay: 180, click: 20, drive: 10, length: "8k" },
  "Tom": { bodyLevel: 100, bodyPitch: 110, bodyBend: 10, bodyBendMs: 60, bodyDecay: 350,
    noiseLevel: 10, noiseFilter: "low pass", noiseCutoff: 3000, noiseDecay: 60, length: "16k" },
  "Conga": { bodyLevel: 100, bodyPitch: 330, bodyBend: 4, bodyBendMs: 10, bodyDecay: 180, click: 25, length: "8k" },
  "Rimshot": { bodyLevel: 60, bodyWave: "triangle", bodyPitch: 480, bodyBend: 2, bodyBendMs: 5, bodyDecay: 30,
    noiseLevel: 50, noiseFilter: "band pass", noiseCutoff: 2500, noiseQ: 2, noiseDecay: 25, click: 60, length: "4k" },
  "Claps": { noiseLevel: 100, noiseFilter: "band pass", noiseCutoff: 1100, noiseQ: 1.2, noiseDecay: 180,
    noiseBursts: 4, noiseGap: 10, length: "8k" },
  "Cowbell": { metalLevel: 100, metalPartials: "2 (bell)", metalPitch: 540, metalTone: 400, metalDecay: 400, length: "16k" },
  "Hihat": { metalLevel: 70, metalPitch: 400, metalTone: 6000, metalDecay: 50,
    noiseLevel: 50, noiseFilter: "high pass", noiseCutoff: 7000, noiseDecay: 40, length: "4k" },
  "Open Hihat": { metalLevel: 70, metalPitch: 400, metalTone: 6000, metalDecay: 400,
    noiseLevel: 50, noiseFilter: "high pass", noiseCutoff: 7000, noiseDecay: 400, length: "16k" },
  "Cabasa": { noiseLevel: 100, noiseFilter: "high pass", noiseCutoff: 5000, noiseDecay: 60, length: "4k" },
  "LM-1 Hihat": { type: "LM-1 hi-hat loop", metalLevel: 50, metalPitch: 420, metalTone: 5500,
    noiseLevel: 60, noiseFilter: "high pass", noiseCutoff: 6000, rollRate: 32, rollHitDecay: 90, rollVariation: 30,
    hhDecay: 250, length: "32k" },
  "Steady Hat": { type: "LM-1 hi-hat loop", rollRate: 0, metalLevel: 40, metalPitch: 400, metalTone: 6500,
    noiseLevel: 80, noiseFilter: "high pass", noiseCutoff: 7000, hhDecay: 200, length: "8k" },
  "Tamb": { metalLevel: 60, metalPitch: 600, metalTone: 5000, metalDecay: 150,
    noiseLevel: 60, noiseFilter: "high pass", noiseCutoff: 6000, noiseDecay: 150, noiseBursts: 2, noiseGap: 15, length: "8k" }
};

// The 808's cymbal oscillators, relative to the lowest; two make its cowbell
const DS_PARTIALS_6 = [1, 1.483, 1.800, 2.546, 2.630, 3.897];
const DS_PARTIALS_2 = [1, 1.481];

let dsParams = { ...DS_DEFAULTS, ...DS_PRESETS["Bass"] };
let dsPreset = "Bass";
let dsLastRender = null; // {samples, rate}: what Repeat plays

// Decays reach -43 dB at their time, as the hi-hat envelope does
const dsDecay = (t, ms) => Math.exp(-t / (ms / 5000));

// A seeded noise source, so the same settings make the same sample
function dsNoise(seed = 12345) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 1073741823.5 - 1;
}

// RBJ biquad; type "low pass" | "band pass" | "high pass"
function dsBiquad(type, freq, q, rate) {
  const w = 2 * Math.PI * Math.min(freq, rate * 0.45) / rate;
  const cos = Math.cos(w), alpha = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === "low pass") { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = b0; }
  else if (type === "high pass") { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = b0; }
  else { b0 = alpha; b1 = 0; b2 = -alpha; }
  const a0 = 1 + alpha, a1 = -2 * cos, a2 = 1 - alpha;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

// Echoes, then distortion, in place. Echoes are delayed copies, each Fade % quieter
// than the one before; wrap: a loop, where they come round from the end.
function dsEffects(out, p, rate, wrap = false) {
  const n = out.length;
  if (p.echoes > 0) {
    const dry = Float32Array.from(out);
    const delay = Math.max(1, Math.round(rate * p.echoDelay / 1000));
    let gain = 1;
    for (let k = 1; k <= p.echoes; k++) {
      gain *= 1 - p.echoFade / 100;
      const offset = k * delay;
      for (let i = 0; i < n; i++) {
        let j = i - offset;
        if (wrap) j = ((j % n) + n) % n;
        else if (j < 0) continue;
        out[i] += dry[j] * gain;
      }
    }
  }
  if (p.distortion !== "off" && p.distortionAmount > 0) {
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
    if (!peak) return;
    const a = p.distortionAmount / 100;
    const gain = 1 + a * 20, folds = 1 + a * 7;
    const levels = Math.pow(2, Math.round(12 - a * 10) - 1); // 12 bits down to 2
    for (let i = 0; i < n; i++) {
      const x = out[i] / peak;
      if (p.distortion === "hard clip") out[i] = Math.max(-1, Math.min(1, x * gain));
      else if (p.distortion === "fold") out[i] = Math.sin(x * folds * Math.PI / 2);
      else out[i] = Math.round(x * levels) / levels;
    }
  }
}

// Renders p at rate; returns a Float32Array peaking at 0.95. maxSamples: the slot's size.
function dsRender(p, rate, maxSamples = Infinity) {
  if (dsIsLoop(p)) return dsRenderLoop(p, rate, maxSamples);
  const n = Math.min(maxSamples, dsLengthSamples(dsLength(p)));
  const out = new Float32Array(n);
  const noise = dsNoise();

  // Body: pitch falls from bend semitones above to the pitch
  if (p.bodyLevel > 0) {
    let phase = 0;
    const level = p.bodyLevel / 100;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const f = p.bodyPitch * Math.pow(2, p.bodyBend / 12 * Math.exp(-t / (p.bodyBendMs / 1000)));
      phase += 2 * Math.PI * f / rate;
      const s = Math.sin(phase);
      const wave = p.bodyWave === "square" ? Math.sign(s)
        : p.bodyWave === "triangle" ? 2 / Math.PI * Math.asin(s) : s;
      out[i] += wave * level * dsDecay(t, p.bodyDecay);
    }
  }

  // Metal: square waves at clashing pitches, high-passed
  if (p.metalLevel > 0) {
    const ratios = p.metalPartials.startsWith("2") ? DS_PARTIALS_2 : DS_PARTIALS_6;
    const filter = dsBiquad("high pass", p.metalTone, 0.7, rate);
    const level = p.metalLevel / 100 / Math.sqrt(ratios.length);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      let sum = 0;
      for (const r of ratios) sum += ((t * p.metalPitch * r) % 1) < 0.5 ? 1 : -1;
      out[i] += filter(sum) * level * dsDecay(t, p.metalDecay);
    }
  }

  // Noise: filtered; bursts before the last are short, the last has the decay
  if (p.noiseLevel > 0) {
    const filter = dsBiquad(p.noiseFilter, p.noiseCutoff, p.noiseQ, rate);
    const level = p.noiseLevel / 100;
    const gap = p.noiseGap / 1000, last = (p.noiseBursts - 1) * gap;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      let env;
      if (t >= last) env = dsDecay(t - last, p.noiseDecay);
      else env = dsDecay(t % gap, p.noiseGap * 2);
      out[i] += filter(noise()) * level * env;
    }
  }

  // Click: a fraction of a millisecond
  if (p.click > 0) {
    for (let i = 0; i < n && i < rate * 0.003; i++) out[i] += (p.click / 100) * Math.exp(-i / rate / 0.0003);
  }

  // A 0.3 ms fade in (unless the click is the attack) and 2 ms out, so nothing clicks by accident
  const fadeIn = Math.round(rate * 0.0003), fadeOut = Math.min(n, Math.round(rate * 0.002));
  if (!p.click) for (let i = 0; i < fadeIn && i < n; i++) out[i] *= i / fadeIn;
  for (let i = 0; i < fadeOut; i++) out[n - 1 - i] *= i / fadeOut;

  dsEffects(out, p, rate);

  // Drive, then normalize
  const k = 1 + p.drive / 100 * 9;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    if (p.drive > 0) out[i] = Math.tanh(k * out[i]) / Math.tanh(k);
    peak = Math.max(peak, Math.abs(out[i]));
  }
  if (peak > 0) for (let i = 0; i < n; i++) out[i] *= 0.95 / peak;
  return out;
}

// An LM-1 style hi-hat: Metal and Noise ringing continuously, struck by a
// roll of hits spaced evenly round the loop (so the loop has no seam), each
// a little early or late and louder or softer by the Unevenness
function dsRenderLoop(p, rate, maxSamples = Infinity) {
  const n = Math.min(maxSamples, dsLengthSamples(dsLength(p)));
  const out = new Float32Array(n);
  const noise = dsNoise();
  const jitter = dsNoise(999);

  // The roll's envelope, wrapping round the loop
  const roll = new Float32Array(n).fill(1);
  if (p.rollRate > 0) {
    roll.fill(0);
    const hits = Math.max(1, Math.round(n / rate * p.rollRate));
    const spacing = n / hits, unevenness = p.rollVariation / 100;
    const ring = Math.min(n, Math.ceil(rate * p.rollHitDecay / 1000 * 1.6));
    for (let k = 0; k < hits; k++) {
      const at = Math.round(k * spacing + jitter() * unevenness * spacing * 0.25);
      const level = 1 - unevenness * 0.6 * (jitter() + 1) / 2;
      for (let i = 0; i < ring; i++) roll[((at + i) % n + n) % n] += level * dsDecay(i / rate, p.rollHitDecay);
    }
  }

  // Metal and Noise, steady; twice round so the filters have settled by the second pass
  const metalFilter = dsBiquad("high pass", p.metalTone, 0.7, rate);
  const noiseFilter = dsBiquad(p.noiseFilter, p.noiseCutoff, p.noiseQ, rate);
  const ratios = p.metalPartials.startsWith("2") ? DS_PARTIALS_2 : DS_PARTIALS_6;
  const metalLevel = p.metalLevel / 100 / Math.sqrt(ratios.length), noiseLevel = p.noiseLevel / 100;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      let metal = 0;
      for (const r of ratios) metal += ((t * p.metalPitch * r) % 1) < 0.5 ? 1 : -1;
      const v = metalFilter(metal) * metalLevel + noiseFilter(noise()) * noiseLevel;
      if (pass) out[i] = v * roll[i];
    }
  }

  dsEffects(out, p, rate, true);

  // Drive; then no click where it wraps, and normalized
  const k = 1 + p.drive / 100 * 9;
  if (p.drive > 0) for (let i = 0; i < n; i++) out[i] = Math.tanh(k * out[i]) / Math.tanh(k);
  const looped = hhCrossfadeLoop(out, Math.round(rate * 0.01));
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(looped[i]));
  if (peak > 0) for (let i = 0; i < n; i++) looped[i] *= 0.95 / peak;
  return looped;
}

// The HIHAT slot settings that go with a generated loop: the editor sample
// it made, while it's still in the editor (see copyWaveFormBetweenSlots)
let dsHatLink = null;

function dsHatSettingsFor(data) {
  return dsHatLink && dsHatLink.data === data ? dsHatLink.settings : null;
}

// Puts a new sound in the editor, as loading one would; play: and play it
function dsGenerate(play = false) {
  const rate = getSelectedSampleRate();
  const samples = dsRender(dsParams, rate, getMaxSampleSize());
  dsLastRender = { samples, rate };
  if (typeof audio_init === "function") audio_init();
  if (typeof stopPlayingSound === "function" && playingSound) stopPlayingSound();

  // The Luma-Mu editor (mu/) keeps its sounds its own way
  if (typeof dsPutInEditor === "function") {
    dsPutInEditor(samples, rate, dsPreset.toLowerCase());
    if (play && !dsRepeatTimer) dsPlay();
    return;
  }

  editorSampleData = floatToUlawBytes(samples);
  editorSampleLength = editorSampleData.length;
  binaryFileRaw = null;
  const bf = document.getElementById("binaryFormat");
  if (bf) bf.setAttribute("disabled", true);
  sampleName = dsPreset.toLowerCase();
  const nameInput = document.getElementById("sample_name");
  if (nameInput) nameInput.value = sampleName;
  currentDropZone = null;
  dsHatLink = dsIsLoop(dsParams)
    ? { data: editorSampleData, settings: { decayMs: dsParams.hhDecay, randomStart: dsParams.hhRandom === "on" } }
    : null;
  resetRange();
  updateBinaryFileOriginal();
  if (play && !dsRepeatTimer) dsPlay();
}

// --- Repeat: plays the sound over and over while it's adjusted ---

let dsRepeatTimer = null;
let dsVoice = null;

// Plays the last sound made, cutting off the one before (as a drum machine voice would)
function dsPlay() {
  if (!dsLastRender || typeof actx === "undefined" || !actx) return;
  if (actx.state === "suspended") actx.resume();
  if (dsVoice) try { dsVoice.stop(); } catch (e) { /* already ended */ }
  let { samples, rate } = dsLastRender;
  // A hi-hat loop plays as a hit would: through the envelope, from the start or anywhere
  if (dsIsLoop(dsParams)) {
    const start = dsParams.hhRandom === "on" ? Math.floor(Math.random() * samples.length) : 0;
    samples = hhRenderHit(samples, rate, start, dsParams.hhDecay);
  }
  const buffer = actx.createBuffer(1, samples.length, rate);
  buffer.copyToChannel(samples, 0);
  dsVoice = actx.createBufferSource();
  dsVoice.buffer = buffer;
  dsVoice.connect(actx.destination);
  dsVoice.start();
}

function dsSetRepeat(on) {
  clearInterval(dsRepeatTimer);
  dsRepeatTimer = null;
  if (on) {
    if (typeof audio_init === "function") audio_init();
    if (!dsLastRender) dsGenerate();
    const every = +document.getElementById("ds_repeat_ms").value;
    dsPlay();
    dsRepeatTimer = setInterval(dsPlay, every);
  } else if (dsVoice) {
    try { dsVoice.stop(); } catch (e) { /* already ended */ }
  }
}

// --- The synth's own Undo and Redo: its settings ---

let dsUndoStack = [];
let dsUndoIndex = -1;

const dsState = () => JSON.stringify({ preset: dsPreset, params: dsParams });

// Records the settings now, if they changed
function dsCheckpoint() {
  const state = dsState();
  if (dsUndoIndex >= 0 && dsUndoStack[dsUndoIndex] === state) return;
  dsUndoStack = dsUndoStack.slice(0, dsUndoIndex + 1);
  dsUndoStack.push(state);
  if (dsUndoStack.length > 100) dsUndoStack.shift();
  dsUndoIndex = dsUndoStack.length - 1;
  dsUpdateUndoButtons();
}

function dsGoTo(index) {
  if (index < 0 || index >= dsUndoStack.length) return;
  dsUndoIndex = index;
  const { preset, params } = JSON.parse(dsUndoStack[index]);
  dsPreset = preset;
  dsParams = params;
  dsShowParams();
  dsGenerate(true);
  dsUpdateUndoButtons();
}

const dsUndo = () => dsGoTo(dsUndoIndex - 1);
const dsRedo = () => dsGoTo(dsUndoIndex + 1);

function dsUpdateUndoButtons() {
  const undoBtn = document.getElementById("ds_undo"), redoBtn = document.getElementById("ds_redo");
  if (undoBtn) undoBtn.disabled = dsUndoIndex <= 0;
  if (redoBtn) redoBtn.disabled = dsUndoIndex >= dsUndoStack.length - 1;
}

// --- Controls ---

// Sliders run 0..1000; log controls map that onto their range exponentially
function dsToSlider(c, v) {
  const [, , min, max, , scale] = c;
  const f = scale === "log" ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min);
  return Math.round(Math.max(0, Math.min(1, f)) * 1000);
}
function dsFromSlider(c, s) {
  const [, , min, max, , scale] = c;
  const f = s / 1000;
  const v = scale === "log" ? min * Math.pow(max / min, f) : min + f * (max - min);
  // Whole numbers, except small values on log controls (resonance, short times)
  return scale !== "log" || v >= 100 ? Math.round(v) : Math.round(v * 10) / 10;
}
const dsFormat = (c, v) => `${Number.isInteger(v) ? v : v.toFixed(1)}${c[4] ? " " + c[4] : ""}`;

function dsShowParams() {
  // A hi-hat loop's Length menu shows the length it makes (see DS_LOOP_LENGTH)
  if (typeof DS_FIXED_LENGTH !== "string" && dsIsLoop(dsParams) && DS_LOOP_LENGTH[dsParams.length])
    dsParams.length = DS_LOOP_LENGTH[dsParams.length];
  DS_GROUPS.forEach(([, controls]) => controls.forEach(c => {
    const input = document.getElementById("ds_" + c[0]);
    if (!input) return;
    if (Array.isArray(c[2])) input.value = dsParams[c[0]];
    else {
      input.value = dsToSlider(c, dsParams[c[0]]);
      document.getElementById("ds_" + c[0] + "_value").textContent = dsFormat(c, dsParams[c[0]]);
    }
  }));
  const preset = document.getElementById("ds_preset");
  if (preset) preset.value = dsPreset;
  // Groups for the other type are hidden
  document.querySelectorAll(".ds_group[data-type]").forEach(g => {
    g.hidden = g.dataset.type !== (dsIsLoop(dsParams) ? "loop" : "shot");
  });
  // and controls that only shape a one shot
  DS_SHOT_ONLY.forEach(key => {
    const input = document.getElementById("ds_" + key);
    if (input) input.closest(".ds_control").hidden = dsIsLoop(dsParams);
  });
}

function initDrumSynth() {
  const host = document.getElementById("drum_synth_controls");
  if (!host) return;
  let timer = null;
  // The LM-1 hi-hat loop needs the HIHAT slot's playback (luma_hihat.js), which
  // only the Luma-1 editor has; without it there are one shots only
  const loops = typeof hhRenderHit === "function";
  // Any change makes the sound again: as a slider moves, and once more when
  // it's let go, which plays it (unless Repeat is) and is a step for Undo
  const changed = (done) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      dsGenerate(done);
      if (done) dsCheckpoint();
    }, done ? 0 : 60);
  };

  DS_GROUPS.forEach(([title, controls, type, hostId]) => {
    if (!loops && (type === "loop" || controls.some(c => c[0] === "type"))) return;
    const group = document.createElement("div");
    group.className = "ds_group";
    if (type) group.dataset.type = type;
    const inline = hostId && document.getElementById(hostId);
    const heading = document.createElement("div");
    heading.className = "ds_group_title";
    heading.textContent = title;
    group.append(heading);
    controls.forEach(c => {
      const [key, label, min] = c;
      if (key === "length" && typeof DS_FIXED_LENGTH === "string") return;
      const row = document.createElement("label");
      row.className = inline ? "field" : "field ds_control";
      const name = document.createElement("span");
      name.className = "ds_label";
      name.textContent = label;
      row.append(name);
      if (Array.isArray(min)) {
        const input = document.createElement("select");
        input.id = "ds_" + key;
        min.forEach(v => input.append(new Option(v, v)));
        input.onchange = () => {
          dsParams[key] = input.value;
          // A loop from a sound with nothing to ring (a kick, say) starts as the LM-1's hi-hat
          if (key === "type" && dsIsLoop(dsParams) && !dsParams.metalLevel && !dsParams.noiseLevel) {
            dsPreset = "LM-1 Hihat";
            dsParams = { ...DS_DEFAULTS, ...DS_PRESETS[dsPreset] };
          }
          if (key === "type") dsShowParams();
          changed(true);
        };
        row.append(input);
      } else {
        const input = document.createElement("input");
        input.id = "ds_" + key;
        input.type = "range";
        input.min = 0;
        input.max = 1000;
        const value = document.createElement("span");
        value.className = "ds_value";
        value.id = "ds_" + key + "_value";
        input.oninput = () => {
          dsParams[key] = dsFromSlider(c, +input.value);
          value.textContent = dsFormat(c, dsParams[key]);
          changed(false);
        };
        input.onchange = () => changed(true);
        row.append(input, value);
      }
      (inline || group).append(row);
    });
    if (!inline) host.append(group);
  });

  const preset = document.getElementById("ds_preset");
  Object.keys(DS_PRESETS).forEach(name => {
    if (loops || !dsIsLoop(DS_PRESETS[name])) preset.append(new Option(name, name));
  });
  preset.onchange = () => {
    dsPreset = preset.value;
    dsParams = { ...DS_DEFAULTS, ...DS_PRESETS[dsPreset] };
    dsShowParams();
    changed(true);
  };
  document.getElementById("ds_generate").onclick = () => { dsGenerate(true); dsCheckpoint(); };
  document.getElementById("ds_undo").onclick = dsUndo;
  document.getElementById("ds_redo").onclick = dsRedo;

  // Repeat: a toggle button, "Repeat Off" / "Repeat On"
  const repeat = document.getElementById("ds_repeat");
  const repeating = () => repeat.classList.contains("loop_active");
  const showRepeat = (on) => { repeat.classList.toggle("loop_active", on); repeat.value = "Repeat " + (on ? "On" : "Off"); };
  const every = document.getElementById("ds_repeat_ms");
  const showEvery = () => { document.getElementById("ds_repeat_ms_value").textContent = every.value + " ms"; };
  repeat.onclick = () => { showRepeat(!repeating()); dsSetRepeat(repeating()); };
  every.oninput = () => { showEvery(); if (repeating()) dsSetRepeat(true); };
  showEvery();

  dsShowParams();
  dsCheckpoint(); // the starting settings

  // Open or closed, remembered; closing stops Repeat
  const section = document.getElementById("drum_synth");
  const toggle = document.getElementById("ds_toggle");
  const setOpen = (open) => {
    section.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", open);
    if (!open && repeating()) { showRepeat(false); dsSetRepeat(false); }
    try { localStorage.setItem("drumSynthOpen", open ? "1" : ""); } catch (e) { /* private mode */ }
  };
  toggle.onclick = () => setOpen(!section.classList.contains("open"));
  let open = false;
  try { open = !!localStorage.getItem("drumSynthOpen"); } catch (e) { /* private mode */ }
  setOpen(open);
}
