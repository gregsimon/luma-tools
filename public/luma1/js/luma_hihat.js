// HIHAT slot (Luma-1): flattening and the triggered envelope
//
// On the LM-1 (and Luma-1) the hi-hat sample is clocked continuously and loops
// forever; a trigger doesn't restart it, it opens a VCA whose envelope decays.
// So each hit starts somewhere different in the loop and sounds a little
// different. That works best with a sample of fairly constant amplitude that
// loops without a click. Flatten makes one from any sample (a mallet roll,
// say); the envelope drawn over the waveform shows what a hit sounds like.

const hhSettings = {
  flatten: false,
  level: 90,        // output peak, % of full scale
  amount: 80,       // 0 = leave the dynamics alone, 100 = constant loudness
  smoothMs: 10,     // loudness is measured over this window
  loopFadeMs: 10,   // crossfade at the loop point
  randomStart: false,
  decayMs: 250      // shared with the Pattern Editor's HH DECAY
};

let hhSource = null;    // the slot's sample before flattening
let hhFlattened = null; // what Flatten put in the slot
let hhLastStart = 0;    // where the last hit started, in samples

function hhSampleRate() {
  return (bank[DRUM_HIHAT] && bank[DRUM_HIHAT].sample_rate) || 24000;
}

function ulawBytesToFloat(bytes) {
  const out = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = ulaw_to_linear(~bytes[i] & 0xff) / 32768;
  return out;
}

function floatToUlawBytes(samples) {
  const out = new Uint8Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const linear = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
    out[i] = ~linear_to_ulaw(linear);
  }
  return out;
}

// --- Flatten ---

// Evens out the loudness of x (which loops), scales it to the level and
// crossfades the loop point. Returns a new Float32Array of the same length.
function hhFlattenSamples(x, rate, s = hhSettings) {
  const n = x.length;
  if (n < 16) return Float32Array.from(x);

  // Loudness: RMS over a window centered on each sample, wrapping at the ends
  const half = Math.max(1, Math.round(rate * s.smoothMs / 2000));
  const win = 2 * half + 1;
  const env = new Float32Array(n);
  let sum = 0;
  for (let k = -half; k <= half; k++) sum += x[(k + n) % n] ** 2;
  for (let i = 0; i < n; i++) {
    env[i] = Math.sqrt(sum / win);
    const add = x[(i + half + 1) % n], drop = x[(i - half + n) % n];
    sum += add * add - drop * drop;
    if (sum < 0) sum = 0;
  }

  // Gain toward the average loudness; quiet parts are lifted at most 24 dB
  // so near-silence doesn't turn into noise
  let mean = 0;
  for (let i = 0; i < n; i++) mean += env[i];
  mean /= n;
  const amount = s.amount / 100;
  const floor = mean / 16;
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = x[i] * Math.pow(mean / Math.max(env[i], floor), amount);

  // Remove DC so the loop point doesn't step
  let dc = 0;
  for (let i = 0; i < n; i++) dc += y[i];
  dc /= n;
  for (let i = 0; i < n; i++) y[i] -= dc;

  const looped = hhCrossfadeLoop(y, Math.round(rate * s.loopFadeMs / 1000));

  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(looped[i]));
  const scale = peak > 0 ? (s.level / 100) / peak : 0;
  for (let i = 0; i < n; i++) looped[i] *= scale;
  return looped;
}

// Makes y loop without a click: the start fades in from the end, so the last
// sample leads straight into the first. That shortens the loop by the fade,
// so it's stretched back to its length (a pitch change of fade/length).
function hhCrossfadeLoop(y, fade) {
  const n = y.length;
  fade = Math.min(fade, Math.floor(n / 4));
  if (fade < 2) return Float32Array.from(y);
  const m = n - fade;
  const z = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    if (i < fade) {
      const t = i / fade;
      // equal-power, since the two parts aren't correlated
      z[i] = y[i] * Math.sin(t * Math.PI / 2) + y[m + i] * Math.cos(t * Math.PI / 2);
    } else {
      z[i] = y[i];
    }
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * m / n, j = Math.floor(p), f = p - j;
    out[i] = z[j] * (1 - f) + z[(j + 1) % m] * f;
  }
  return out;
}

// The slot holds the flattened sample while Flatten is on, the original otherwise.
function hhApply(redraw = true) {
  const slot = bank[DRUM_HIHAT];
  if (!slot) return;
  // A new sample arrived in the slot since we last flattened: start from it
  if (slot.sampleData !== hhFlattened) {
    hhSource = slot.sampleData;
    hhLastStart = 0;
  }
  if (!hhSource || !hhSource.length) {
    hhFlattened = hhSource;
  } else if (hhSettings.flatten) {
    // Trailing hardware padding is left as silence
    let end = hhSource.length;
    while (end > 0 && hhSource[end - 1] === 0) end--;
    const out = new Uint8Array(hhSource.length);
    out.set(floatToUlawBytes(hhFlattenSamples(ulawBytesToFloat(hhSource.subarray(0, end)), hhSampleRate())));
    hhFlattened = out;
  } else {
    hhFlattened = hhSource;
  }
  slot.sampleData = hhFlattened;
  slot.sampleLength = hhFlattened ? hhFlattened.length : 0;
  if (redraw) redrawAllWaveforms();
}

// Before the slots are drawn: a sample dropped or loaded into the HIHAT slot
// is flattened too while Flatten is on
function hhCheckSlot() {
  const slot = bank[DRUM_HIHAT];
  if (slot && slot.sampleData !== hhFlattened) hhApply(false);
}

// --- Envelope ---

const HH_ATTACK_MS = 1;

// The VCA's gain t seconds after a trigger: a fast attack, then an exponential
// decay to -43 dB at decayMs (the Pattern Editor's convention)
function hhEnvelope(t, decayMs = hhSettings.decayMs) {
  const attack = HH_ATTACK_MS / 1000;
  if (t < attack) return t / attack;
  return Math.exp(-(t - attack) / (decayMs / 5000));
}

// One hit: the loop from start, shaped by the envelope, until it's inaudible
function hhRenderHit(x, rate, start, decayMs = hhSettings.decayMs) {
  const length = Math.ceil(rate * (HH_ATTACK_MS / 1000 + decayMs * 1.6 / 1000));
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) out[i] = x[(start + i) % x.length] * hhEnvelope(i / rate, decayMs);
  return out;
}

// What the Luma-1 loops: its hi-hat counters run through the whole size class the sample lands
// in (2 KB only at exactly 2048, else 4, 8 or 32 KB), with silence after a shorter sample
// (joebritt/luma1 LM_Voices.ino set_voice / needed_hw_len). The previews loop that, so a 10 KB hat
// is heard with its 22 KB of silence, as on the Luma-1. The Luma-Mu plays its slot as it is.
function hhHardwareLoopBytes(bytes) {
  if (!bytes || current_mode !== "luma1") return bytes;
  const n = bytes.length;
  const cls = n === 2048 ? 2048 : n <= 4096 ? 4096 : n <= 8192 ? 8192 : 32768;
  if (cls <= n) return bytes;
  const out = new Uint8Array(cls);          // 0x00 is silence in luma.tools' (inverted) u-law
  out.set(bytes);
  return out;
}

function hhNextStart(length) {
  return hhSettings.randomStart ? Math.floor(Math.random() * length) : 0;
}

// Plays the HIHAT slot as a trigger would; returns the AudioBufferSourceNode
function playHihatHit(rate) {
  const slot = bank[DRUM_HIHAT];
  if (!slot || !slot.sampleData || !slot.sampleLength) return null;
  const x = ulawBytesToFloat(hhHardwareLoopBytes(slot.sampleData.subarray(0, slot.sampleLength)));
  hhLastStart = hhNextStart(x.length);
  let hit = hhRenderHit(x, rate, hhLastStart);

  let bufferRate = rate;
  if (lumaSimOn()) {
    const pitch = document.getElementById("emu_pitch");
    hit = simulate(hit, pitch ? parseFloat(pitch.value) / 100 : 0.49, actx.sampleRate, rate);
    bufferRate = actx.sampleRate;
  }
  const buffer = actx.createBuffer(1, hit.length, bufferRate);
  buffer.copyToChannel(hit, 0);
  const src = actx.createBufferSource();
  src.buffer = buffer;
  src.connect(actx.destination);
  src.start(0);
  drawSlotWaveforms();
  return src;
}

// --- Drawing ---

// Over the HIHAT waveform: the next (or last) hit's envelope from where it
// starts, wrapping round the loop. Outside the envelope is shaded; inside, the
// waveform is drawn as the envelope shapes it.
function drawHihatEnvelope(ctx, w, h, sampleData, sampleLength) {
  if (!sampleData || !sampleLength) return;
  const rate = hhSampleRate();
  const start = Math.min(hhLastStart, sampleLength - 1);
  const gainAt = (s) => hhEnvelope((((s - start) % sampleLength) + sampleLength) % sampleLength / rate);

  ctx.save();
  // Shadow: above and below the envelope
  ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
  for (let x = 0; x < w; x++) {
    const e = gainAt(Math.floor(x * sampleLength / w));
    const gap = e * h / 2;
    ctx.fillRect(x, 0, 1, h / 2 - gap);
    ctx.fillRect(x, h / 2 + gap, 1, h / 2 - gap);
  }

  // The shaped waveform
  ctx.strokeStyle = "rgb(15, 180, 180)";
  ctx.beginPath();
  for (let x = 0; x < w; x++) {
    const s0 = Math.floor(x * sampleLength / w), s1 = Math.max(s0, Math.floor((x + 1) * sampleLength / w) - 1);
    let min = 0, max = 0;
    for (let s = s0; s <= s1; s++) {
      const d = ulaw_to_linear(~sampleData[s] & 0xff) / 32768 * gainAt(s);
      if (d < min) min = d;
      if (d > max) max = d;
    }
    // as drawWaveform: positive values are drawn downward
    ctx.moveTo(x + 0.5, (min + 1) * h / 2);
    ctx.lineTo(x + 0.5, (max + 1) * h / 2 + 1);
  }
  ctx.stroke();

  // The envelope, and where the hit starts
  ctx.strokeStyle = "rgba(15, 220, 220, 0.9)";
  for (const sign of [-1, 1]) {
    ctx.beginPath();
    for (let x = 0; x < w; x++) {
      const y = h / 2 - sign * gainAt(Math.floor(x * sampleLength / w)) * h / 2;
      if (x === 0 || Math.floor(x * sampleLength / w) === start) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const startX = start * w / sampleLength;
  ctx.fillStyle = "rgb(15, 220, 220)";
  ctx.fillRect(startX, 0, 1, h);
  ctx.restore();
}

// Settings that came with a sample (a Drum Synth hi-hat loop): {decayMs, randomStart}
function hhTakeSettings(s) {
  hhSettings.randomStart = s.randomStart;
  if (!s.randomStart) hhLastStart = 0;
  hhSyncDecay(s.decayMs);
  hhShowSettings();
}

// --- Controls (under the HIHAT slot) ---

function hhSyncDecay(ms, from) {
  hhSettings.decayMs = ms;
  const label = document.getElementById("hh_decay_value");
  if (label) label.textContent = ms + " ms";
  const ours = document.getElementById("hh_decay");
  if (ours && from !== ours) ours.value = ms;
  // The Pattern Editor's HH DECAY is the same setting
  if (typeof seqHhDecayMs !== "undefined") seqHhDecayMs = ms;
  const seq = document.getElementById("seqHhDecayR");
  if (seq && from !== seq) seq.value = ms;
  const seqLabel = document.getElementById("seqHhDecayLbl");
  if (seqLabel) seqLabel.textContent = ms + "ms";
  drawSlotWaveforms();
}

// --- Undo (luma_history.js) ---

const HH_FLATTEN_KEYS = ["flatten", "level", "amount", "smoothMs", "loopFadeMs"];

function hhSnapshot() {
  const s = { source: hhSource ? hhSource.slice() : null };
  HH_FLATTEN_KEYS.forEach(k => { s[k] = hhSettings[k]; });
  return s;
}

function hhSnapshotMatches(s) {
  if (!s) return true;
  if (HH_FLATTEN_KEYS.some(k => s[k] !== hhSettings[k])) return false;
  return s.source === hhSource || sameBytes(s.source, hhSource);
}

// After undo has put the slots back
function hhRestore(s) {
  if (!s) return;
  HH_FLATTEN_KEYS.forEach(k => { hhSettings[k] = s[k]; });
  hhSource = s.source ? s.source.slice() : null;
  hhFlattened = bank[DRUM_HIHAT].sampleData;
  hhShowSettings();
}

// --- Controls (under the HIHAT slot) ---

const HH_SLIDERS = [["hh_level", "level", "%"], ["hh_amount", "amount", "%"], ["hh_smooth", "smoothMs", " ms"], ["hh_loopfade", "loopFadeMs", " ms"]];

function hhShowSettings() {
  const el = (id) => document.getElementById(id);
  const flatten = el("hh_flatten");
  if (!flatten) return;
  flatten.value = "Flatten " + (hhSettings.flatten ? "On" : "Off");
  flatten.classList.toggle("loop_active", hhSettings.flatten);
  el("hh_flatten_controls").classList.toggle("hh_inactive", !hhSettings.flatten);
  el("hh_revert").disabled = !hhSettings.flatten;
  HH_SLIDERS.forEach(([id, key, unit]) => {
    el(id).value = hhSettings[key];
    el(id + "_value").textContent = hhSettings[key] + unit;
  });
  // Random Start: a toggle button, "Random Start Off" / "Random Start On"
  el("hh_random").value = "Random Start " + (hhSettings.randomStart ? "On" : "Off");
  el("hh_random").classList.toggle("loop_active", hhSettings.randomStart);
}

function initHihatControls() {
  const el = (id) => document.getElementById(id);
  if (!el("hh_controls")) return;

  el("hh_flatten").onclick = () => {
    hhSettings.flatten = !hhSettings.flatten;
    hhShowSettings();
    hhApply();
  };
  // Back to the sample as it was dropped or loaded into the slot
  el("hh_revert").onclick = () => {
    hhSettings.flatten = false;
    hhShowSettings();
    hhApply();
  };

  // Sliders that re-flatten as they move
  HH_SLIDERS.forEach(([id, key, unit]) => {
    const input = el(id);
    input.oninput = () => {
      hhSettings[key] = +input.value;
      el(id + "_value").textContent = input.value + unit;
      if (hhSettings.flatten) hhApply();
    };
  });

  el("hh_random").onclick = () => {
    hhSettings.randomStart = !hhSettings.randomStart;
    if (!hhSettings.randomStart) hhLastStart = 0;
    hhShowSettings();
    drawSlotWaveforms();
  };

  const decay = el("hh_decay");
  decay.oninput = () => hhSyncDecay(+decay.value, decay);
  el("seqHhDecayR")?.addEventListener("input", (e) => hhSyncDecay(+e.target.value || 250, e.target));
  hhSyncDecay(hhSettings.decayMs);
  hhShowSettings();

  // Show or hide the controls, remembered; hidden, the slot is as tall as the others
  const slot = el("hh_toggle").parentElement;
  const setShown = (shown) => {
    slot.classList.toggle("hh_collapsed", !shown);
    el("hh_toggle").setAttribute("aria-expanded", shown);
    try { localStorage.setItem("hihatControlsHidden", shown ? "" : "1"); } catch (e) { /* private mode */ }
    if (typeof resizeCanvasToParent === "function") resizeCanvasToParent();
    drawSlotWaveforms();
  };
  el("hh_toggle").onclick = (e) => {
    e.stopPropagation(); // not a click on the slot, which plays it
    setShown(slot.classList.contains("hh_collapsed"));
  };
  let hidden = false;
  try { hidden = !!localStorage.getItem("hihatControlsHidden"); } catch (e) { /* private mode */ }
  setShown(!hidden);
}
