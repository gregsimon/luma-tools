// Auto Chop: finds the separate sounds in a multisample (a sound ROM with
// several drum hits in a row), shows them in the editor, and lets each one be
// selected, played or dragged to a slot on its own.

let chopEnabled = false;
let chopRegions = [];   // [{start, end}] in samples, end inclusive
let chopHover = -1;     // the region under the mouse
let chopKey = null;     // what chopRegions was computed from

const CHOP_FRAME_MS = 2;       // loudness is measured in frames this long
// Silence and Sensitivity (the sliders next to Auto Chop) set the first and these two:
const CHOP_QUIET_DB = 60;      // quieter than the loudest frame by this much is silence (the slider's lowest: a ROM sound's quiet end is kept)
const CHOP_ONSET_DB = 12;      // a jump this big starts a new sound, even without silence before it
const CHOP_MIN_SOUND_MS = 15;  // shorter sounds join the one before
const CHOP_MIN_GAP_MS = 4;     // silence shorter than this doesn't separate sounds
const CHOP_HOLD_MS = 10;       // silence is judged on the loudest frame this close, so low notes don't break up
const CHOP_RISE_DB = 12;       // a sound that has died down this much, then rises this much, is followed by a new one
const CHOP_SMOOTH_MS = 10;     // ...judged on loudness averaged this far each side, so a cymbal's wobble doesn't count
const CHOP_DC_HZ = 20;         // loudness is measured above this, so a constant offset (a ROM's silence a step off zero) is silence
const CHOP_FLAT_RUN = 8;       // this many samples of silence right before a sound: the gap a ROM leaves between sounds...
const CHOP_SILENCE_RUN = 256;  // (silence is zero, or a value held this long somewhere in the file: a ROM's silence a step off zero)
const CHOP_FLAT_JUMP = 4 / 128; // ...when the sound jumps this far (four 8-bit steps) within as many samples, not creeping away as a slow wave does
const CHOP_TAIL_DB = 20;       // a sound after silence this much quieter than the one before...
const CHOP_ATTACK_MS = 5;      // ...that takes longer than this to come up is that one's tail, not a new sound
const CHOP_GRID_MIN = 256;     // every sound starting on a multiple of a power of two at least this big: a ROM's layout
const CHOP_GRID_CHANGE_DB = 10; // ...and where a sound runs over a line of it and its spectrum changes this much, a new one starts

// samples: Float32Array in [-1, 1]. Returns [{start, end}], end inclusive.
// options: {quietDb, onsetDb, riseDb}; see chopOptions()
function findChopRegions(samples, rate, options = {}) {
  const quietDb = options.quietDb || CHOP_QUIET_DB;
  const onsetDb = options.onsetDb || CHOP_ONSET_DB, riseDb = options.riseDb || CHOP_RISE_DB;
  const n = samples.length;
  const hop = Math.max(1, Math.round(rate * CHOP_FRAME_MS / 1000));
  const frames = Math.ceil(n / hop);
  if (frames < 2) return n ? [{ start: 0, end: n - 1 }] : [];

  // Loudness is measured without any constant offset: a ROM's silence may sit a step off zero
  const x = new Float32Array(n);
  const pole = Math.exp(-2 * Math.PI * CHOP_DC_HZ / rate);
  for (let i = 0, last = samples[0], out = 0; i < n; i++) {
    out = samples[i] - last + pole * out;
    last = samples[i];
    x[i] = out;
  }
  const rms = new Float32Array(frames);
  let peak = 0;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const end = Math.min(n, (f + 1) * hop);
    for (let i = f * hop; i < end; i++) sum += x[i] * x[i];
    rms[f] = Math.sqrt(sum / (end - f * hop));
    peak = Math.max(peak, rms[f]);
  }
  if (peak === 0) return [];
  const quiet = peak * Math.pow(10, -quietDb / 20);
  const onsetRatio = Math.pow(10, onsetDb / 20);
  const minGap = Math.max(1, Math.round(CHOP_MIN_GAP_MS / CHOP_FRAME_MS));
  const minSound = Math.max(1, Math.round(CHOP_MIN_SOUND_MS / CHOP_FRAME_MS));

  // Loudness held over nearby frames: a slow wave's zero crossings aren't silence
  const holdFrames = Math.round(CHOP_HOLD_MS / CHOP_FRAME_MS);
  const held = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let m = 0;
    for (let k = Math.max(0, f - holdFrames); k <= Math.min(frames - 1, f + holdFrames); k++) m = Math.max(m, rms[k]);
    held[f] = m;
  }

  // Where sounds start: after enough silence, or at a sudden jump
  const starts = [];
  const afterSilence = new Set(); // starts found after silence (not at a jump)
  const exact = new Map();        // frame -> the sample a sound starts on, where that's known exactly
  let quietRun = minGap;
  for (let f = 0; f < frames; f++) {
    if (held[f] < quiet) {
      quietRun++;
      continue;
    }
    let before = 0;
    for (let k = Math.max(0, f - 5); k < f; k++) before = Math.max(before, rms[k]);
    // A jump over the last 10 ms; the rest of the same attack is too close to count again
    const jump = before > 0 && rms[f] > before * onsetRatio;
    if (quietRun >= minGap || jump) {
      // The held loudness rises early; the sound starts at its first loud frame
      let g = f;
      while (!jump && g < frames - 1 && rms[g] < quiet) g++;
      if (!starts.length || g - starts[starts.length - 1] >= minSound) {
        starts.push(g);
        if (!jump) afterSilence.add(g);
      }
    }
    quietRun = 0;
  }

  // A run of silence, however short, right before a sound that jumps straight
  // away from it: a ROM's gap between sounds. (A slow, quiet wave stays on one
  // value for a while too, but creeps away from it.) The sound starts on its
  // first sample, in place of a start found nearby by loudness.
  const silent = new Set([0]);
  for (let i = 1, run = 1; i <= n; i++) {
    if (i < n && samples[i] === samples[i - 1]) run++;
    else { if (run >= CHOP_SILENCE_RUN) silent.add(samples[i - 1]); run = 1; }
  }
  const attackFrames = Math.max(1, Math.round(CHOP_ATTACK_MS / CHOP_FRAME_MS));
  const most = (a, b, v) => { let m = 0; for (let k = Math.max(0, a); k < Math.min(n, b); k++) m = Math.max(m, Math.abs(samples[k] - v)); return m; };
  for (let i = 1, run = 1; i < n; i++) {
    if (samples[i] === samples[i - 1]) { run++; continue; }
    if (run >= CHOP_FLAT_RUN && silent.has(samples[i - 1])) {
      const v = samples[i - 1], g = Math.floor(i / hop);
      const after = most(i, i + CHOP_FLAT_RUN, v), before = most(i - run - CHOP_FLAT_RUN, i - run, v);
      let loud = false;
      for (let k = g; k <= Math.min(frames - 1, g + attackFrames); k++) if (rms[k] >= quiet) loud = true;
      if (loud && after >= CHOP_FLAT_JUMP && after >= 3 * before) {
        for (let k = starts.length - 1; k >= 0; k--) if (Math.abs(starts[k] - g) < minSound && !exact.has(starts[k])) starts.splice(k, 1);
        if (!starts.includes(g)) starts.push(g);
        exact.set(g, i);
      }
    }
    run = 1;
  }
  starts.sort((a, b) => a - b);

  // A sound that swells up out of the last one's tail, with no silence or
  // sudden jump between: it starts at the low point between them
  const smoothFrames = Math.round(CHOP_SMOOTH_MS / CHOP_FRAME_MS);
  const smooth = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0, count = 0;
    for (let k = Math.max(0, f - smoothFrames); k <= Math.min(frames - 1, f + smoothFrames); k++, count++) sum += rms[k] * rms[k];
    smooth[f] = Math.sqrt(sum / count);
  }
  const rise = Math.pow(10, riseDb / 20);
  const swells = [];
  starts.forEach((s, i) => {
    const next = i + 1 < starts.length ? starts[i + 1] : frames;
    let current = s, peakLevel = smooth[s], low = smooth[s], lowAt = s;
    for (let f = s + 1; f < next; f++) {
      const e = smooth[f];
      if (low * rise <= peakLevel && e >= low * rise && lowAt - current >= minSound && next - lowAt >= minSound) {
        // The quietest frame near the low point
        let g = lowAt;
        for (let k = Math.max(current + 1, lowAt - smoothFrames); k <= Math.min(f, lowAt + smoothFrames); k++) if (rms[k] < rms[g]) g = k;
        swells.push(g);
        current = g;
        peakLevel = low = e;
        lowAt = f;
        continue;
      }
      if (e > peakLevel) { peakLevel = low = e; lowAt = f; }
      else if (e < low) { low = e; lowAt = f; }
    }
  });
  if (swells.length) {
    const all = [...starts, ...swells].sort((a, b) => a - b);
    starts.length = 0;
    all.forEach(f => { if (!starts.length || f - starts[starts.length - 1] >= minSound) starts.push(f); });
  }

  // A quiet sound that comes up slowly after a moment's silence is the last
  // sound's tail coming back (a kick's low wobble), not a new one
  const tailRatio = Math.pow(10, -CHOP_TAIL_DB / 20);
  const loudest = (a, b) => {
    let level = 0, at = a;
    for (let f = a; f < b; f++) if (rms[f] > level) { level = rms[f]; at = f; }
    return [level, at];
  };
  for (let i = 1; i < starts.length; i++) {
    const s = starts[i];
    if (!afterSilence.has(s) || exact.has(s)) continue;
    const [level, at] = loudest(s, i + 1 < starts.length ? starts[i + 1] : frames);
    const [before] = loudest(starts[i - 1], s);
    if (level < before * tailRatio && at - s > attackFrames) starts.splice(i--, 1);
  }

  // Each sound runs to the next one, less the silence at its end
  const regions = [];
  starts.forEach((f, i) => {
    const next = i + 1 < starts.length ? starts[i + 1] : frames;
    let last = next - 1;
    while (last > f && rms[last] < quiet) last--;
    // The first audible sample in the frame, then back to the zero crossing
    // before it, so the hit starts cleanly
    let start = f * hop;
    const frameEnd = Math.min(n, (f + 1) * hop);
    while (start < frameEnd - 1 && Math.abs(samples[start]) < quiet / 4) start++;
    const limit = Math.max(0, (f - 1) * hop);
    while (start > limit && samples[start - 1] !== 0 && Math.sign(samples[start - 1]) === Math.sign(samples[start])) start--;
    if (start > limit && samples[start - 1] === 0) start--; // start on the zero itself
    if (exact.has(f)) start = exact.get(f);
    let end = Math.min(n - 1, (last + 1) * hop - 1);
    // Not the silence after it
    const after = samples[end];
    if (silent.has(after)) while (end > start && samples[end] === after) end--;
    regions.push({ start, end });
    // The next sound may have backed up into this one
    if (regions.length > 1) {
      const prev = regions[regions.length - 2];
      prev.end = Math.min(prev.end, start - 1);
    }
  });
  // A ROM's layout: every sound starts on a multiple of the same power of two.
  // A sound that runs over a line of that grid is two if what it sounds like
  // changes sharply there (a table of values, then a kick, with no gap).
  const firsts = regions.map(r => r.start).filter(s => s > 0);
  let split = regions;
  if (firsts.length >= 2) {
    let grid = 1 << 20;
    while (grid >= CHOP_GRID_MIN && firsts.some(s => s % grid)) grid >>= 1;
    if (grid >= CHOP_GRID_MIN) {
      const win = 1 << Math.ceil(Math.log2(rate * 0.01));
      const room = Math.max(win, minSound * hop);
      const loudAround = (at) => [at - win, at].every(a => {
        let sum = 0;
        for (let i = a; i < a + win; i++) sum += x[i] * x[i];
        return Math.sqrt(sum / win) >= quiet;
      });
      split = [];
      regions.forEach(r => {
        let start = r.start;
        for (let g = Math.ceil((start + room) / grid) * grid; g <= r.end - room; g += grid) {
          if (loudAround(g) && chopSpectrumChange(samples, g, win) >= CHOP_GRID_CHANGE_DB) {
            split.push({ start, end: g - 1 });
            start = g;
          }
        }
        split.push({ start, end: r.end });
      });
    }
  }

  // A blip of a few samples isn't a sound
  const shortest = rate * 0.005;
  return split.filter(r => r.end - r.start + 1 >= shortest);
}

// How much the shape of the spectrum (not its loudness) changes at sample at:
// the average difference in dB, over a dozen bands, between the win samples
// before and the win after (win a power of two). Each window's own offset is
// taken out first.
function chopSpectrumChange(samples, at, win) {
  const edges = [];
  for (let i = 0; i <= 12; i++) {
    const e = Math.max(1, Math.round(win / 2 * Math.pow(2, (i - 12) * 0.62)));
    if (!edges.length || e > edges[edges.length - 1]) edges.push(e);
  }
  const shape = (from) => {
    const re = new Float64Array(win), im = new Float64Array(win);
    let mean = 0;
    for (let i = 0; i < win; i++) mean += samples[from + i] / win;
    for (let i = 0; i < win; i++) re[i] = (samples[from + i] - mean) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / win));
    chopFft(re, im);
    const bands = [];
    let total = 0;
    for (let b = 0; b + 1 < edges.length; b++) {
      let e = 0;
      for (let k = edges[b]; k < edges[b + 1]; k++) e += re[k] * re[k] + im[k] * im[k];
      bands.push(e);
      total += e;
    }
    return bands.map(e => e / (total || 1));
  };
  const a = shape(at - win), b = shape(at);
  let change = 0;
  for (let k = 0; k < a.length; k++) change += Math.abs(10 * Math.log10((b[k] + 1e-3) / (a[k] + 1e-3)));
  return change / a.length;
}

// In-place radix-2 FFT; re.length a power of two
function chopFft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const step = -2 * Math.PI / len, half = len / 2;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const c = Math.cos(step * k), s = Math.sin(step * k);
        const xr = re[i + k + half] * c - im[i + k + half] * s, xi = re[i + k + half] * s + im[i + k + half] * c;
        re[i + k + half] = re[i + k] - xr;
        im[i + k + half] = im[i + k] - xi;
        re[i + k] += xr;
        im[i + k] += xi;
      }
    }
  }
}

// The sliders: Sensitivity 1..10 (5 is the default) sets how big a jump or a
// swell starts a new sound, 18 dB down to 4 dB; Silence is how far below the
// loudest point counts as a gap
let chopSensitivity = 5;
let chopSilenceDb = CHOP_QUIET_DB;

function chopOptions() {
  const db = 20 - 1.6 * chopSensitivity;
  return { quietDb: chopSilenceDb, onsetDb: db, riseDb: db };
}

// What the regions were found in: the sample's contents, the rate and the sliders
function chopCurrentKey() {
  let sum = 0;
  for (let i = 0; i < editorSampleLength; i++) sum = (sum * 31 + editorSampleData[i]) | 0;
  return `${editorSampleLength}:${sum}:${getSelectedSampleRate()}:${chopSensitivity}:${chopSilenceDb}`;
}

// The regions for the sample in the editor, found again when it changes.
// Regions moved, split or joined by hand stay until the sample changes.
function editorChopRegions() {
  if (!chopEnabled || !editorSampleData || !editorSampleLength) return [];
  const key = chopCurrentKey();
  if (key !== chopKey) {
    const samples = new Float32Array(editorSampleLength);
    for (let i = 0; i < editorSampleLength; i++) samples[i] = ulaw_to_linear(~editorSampleData[i] & 0xff) / 32768;
    chopRegions = findChopRegions(samples, getSelectedSampleRate(), chopOptions());
    chopKey = key;
    chopHover = -1;
  }
  return chopRegions;
}

function chopRegionAt(sample) {
  return editorChopRegions().findIndex(r => sample >= r.start && sample <= r.end);
}

// The selection is exactly one of the regions: its index, else -1
function chopSelectedRegion() {
  return editorChopRegions().findIndex(r => r.start === editor_in_point && r.end === editor_out_point);
}

// How many sounds it found: a toast on the Luma-1 editor, the status line on the Luma-Mu one
function chopAnnounce() {
  const count = editorChopRegions().length;
  const text = count === 1 ? "Found 1 sound" : `Found ${count} sounds`;
  if (typeof showDriveToast === "function") showDriveToast(text);
  else if (typeof showMessage === "function") showMessage(text + ".");
}

function toggleAutoChop() {
  chopEnabled = !chopEnabled;
  chopShowButton();
  // Off: the selection was a chop; it goes back to the whole sound
  if (!chopEnabled && editorSampleData && editorSampleLength > 0) {
    editor_in_point = 0;
    editor_out_point = editorSampleLength - 1;
    if (typeof updateStatusBar === "function") updateStatusBar();
  }
  chopHover = -1;
  chopKey = null;
  drawEditorCanvas();
  if (chopEnabled && editorSampleData) chopAnnounce();
  if (typeof historyNoteChange === "function") historyNoteChange();
}

// Called by drawEditorCanvas, under the endpoints
function drawChopRegions(ctx, w, h, sampleToX) {
  const regions = editorChopRegions();
  if (!regions.length) return;
  const selected = chopSelectedRegion();
  ctx.save();
  ctx.font = "bold 12px InterstateRegular, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  regions.forEach((r, i) => {
    const x0 = sampleToX(r.start), x1 = sampleToX(r.end + 1);
    if (x1 < 0 || x0 > w) return;
    const hot = i === chopHover || i === selected;
    const color = i % 2 ? "255, 170, 40" : "40, 200, 255";
    ctx.fillStyle = `rgba(${color}, ${hot ? 0.28 : 0.1})`;
    ctx.fillRect(x0, 0, x1 - x0, h);
    if (hot) {
      ctx.strokeStyle = `rgba(${color}, 0.9)`;
      ctx.lineWidth = 2;
      ctx.strokeRect(x0 + 1, 1, x1 - x0 - 2, h - 2);
    }
    // Edges: brighter, and wider under the mouse or while dragged
    ctx.fillStyle = `rgba(${color}, ${hot ? 1 : 0.7})`;
    const edgeHot = (edge) => (chopEdgeHover && chopEdgeHover.i === i && chopEdgeHover.edge === edge) ||
      (chopEdgeDrag && chopEdgeDrag.i === i && chopEdgeDrag.edge === edge);
    ctx.fillRect(x0 - (edgeHot("start") ? 1 : 0), 0, edgeHot("start") ? 3 : 1, h);
    if (edgeHot("end")) ctx.fillRect(x1 - 2, 0, 3, h);
    if (x1 - x0 > 14) ctx.fillText(String(i + 1), x0 + 4, 18);
  });
  // While the mouse is over the waveform: the keys
  if (editorMouseX >= 0) {
    ctx.font = "12px InterstateRegular, sans-serif";
    ctx.textBaseline = "bottom";
    const width = ctx.measureText(CHOP_KEYS_HINT).width;
    ctx.fillStyle = "rgba(15, 15, 15, 0.75)";
    ctx.fillRect(20, h - 22, width + 12, 18);
    ctx.fillStyle = "rgb(214, 214, 214)";
    ctx.fillText(CHOP_KEYS_HINT, 26, h - 6);
  }
  ctx.restore();
}

// Called by drawEditorCanvas, last: while a chop is dragged, where it would go
function drawChopMoveMarker(ctx, w, h, sampleToX) {
  const regions = chopRegions;
  if (chopMoveFrom < 0 || chopMoveTo < 0 || !regions.length) return;
  ctx.save();
  const s = chopMoveTo < regions.length ? regions[chopMoveTo].start : regions[regions.length - 1].end + 1;
  const x = Math.max(2, Math.min(w - 2, Math.round(sampleToX(s))));
  ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
  ctx.fillRect(x - 3, 0, 6, h);
  ctx.fillStyle = "rgb(255, 255, 255)";
  ctx.fillRect(x - 2, 0, 4, h);
  ctx.beginPath();
  ctx.moveTo(x - 9, 0); ctx.lineTo(x + 9, 0); ctx.lineTo(x, 12); ctx.closePath();
  ctx.moveTo(x - 9, h); ctx.lineTo(x + 9, h); ctx.lineTo(x, h - 12); ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// --- Editing the regions ---

const CHOP_EDGE_PX = 5; // how close the mouse has to be to grab an edge
let chopEdgeDrag = null;  // {i, edge: "start" | "end"} while an edge is dragged
let chopEdgeHover = null;
let chopMouseInside = false;

const chopSampleAtX = (x, w) => editorViewStart + (editorSampleLength / editorZoomLevel) * x / w;
const chopXOfSample = (s, w) => (s - editorViewStart) * w / (editorSampleLength / editorZoomLevel);

// The region edge near x: {i, edge}. Where two regions touch, it's the start of the later one.
function chopEdgeAt(x, w) {
  let best = null, bestDist = CHOP_EDGE_PX + 1;
  editorChopRegions().forEach((r, i) => {
    [["start", r.start], ["end", r.end + 1]].forEach(([edge, s]) => {
      const d = Math.abs(chopXOfSample(s, w) - x);
      if (d < bestDist || (d === bestDist && edge === "start")) { best = { i, edge }; bestDist = d; }
    });
  });
  return best;
}

// Moves an edge to sample s (the first sample of the region, or one past its
// last). An edge two regions share moves both; regions keep at least 1 ms.
function chopMoveEdge(i, edge, s) {
  const regions = chopRegions, r = regions[i];
  const min = Math.max(1, Math.round(getSelectedSampleRate() / 1000));
  const prev = regions[i - 1], next = regions[i + 1];
  if (edge === "start") {
    const shared = prev && prev.end + 1 === r.start;
    const lo = prev ? (shared ? prev.start + min : prev.end + 1) : 0;
    r.start = Math.max(lo, Math.min(r.end + 1 - min, Math.round(s)));
    if (shared) prev.end = r.start - 1;
  } else {
    const shared = next && next.start === r.end + 1;
    const hi = next ? (shared ? next.end + 1 - min : next.start) : editorSampleLength;
    r.end = Math.min(hi, Math.max(r.start + min, Math.round(s))) - 1;
    if (shared) next.start = r.end + 1;
  }
}

function chopSnap(s) {
  if (typeof snapToZeroCrossing !== "undefined" && snapToZeroCrossing && typeof findNearestZeroCrossing === "function") {
    return findNearestZeroCrossing(s, getSampleSlope(Math.max(0, Math.min(editorSampleLength - 1, Math.round(s)))));
  }
  return s;
}

// The selection follows a region whose edges change under it
function chopSelectRegion(i) {
  const r = chopRegions[i];
  if (!r) return;
  editor_in_point = r.start;
  editor_out_point = r.end;
  if (typeof updateStatusBar === "function") updateStatusBar();
}

function chopEdited() {
  drawEditorCanvas();
  if (typeof historyNoteChange === "function") historyNoteChange();
}

// Joins region i and the one after it (and any silence between them)
function chopJoin(i) {
  const r = chopRegions[i], next = chopRegions[i + 1];
  if (!r || !next) return false;
  r.end = next.end;
  chopRegions.splice(i + 1, 1);
  chopSelectRegion(i);
  chopEdited();
  return true;
}

// Splits the region at sample s, if both parts are at least 1 ms
function chopSplitAt(s) {
  s = Math.round(chopSnap(s));
  const i = chopRegionAt(s);
  if (i < 0) return false;
  const r = chopRegions[i];
  const min = Math.max(1, Math.round(getSelectedSampleRate() / 1000));
  if (s - r.start < min || r.end + 1 - s < min) return false;
  chopRegions.splice(i, 1, { start: r.start, end: s - 1 }, { start: s, end: r.end });
  chopSelectRegion(i + 1); // the new sound
  chopEdited();
  return true;
}

// Double-click: inside a region, splits it there; on an edge two regions
// share, joins them
function chopDoubleClick(x, w) {
  if (!chopEnabled || !editorSampleData) return false;
  const edge = chopEdgeAt(x, w);
  if (edge && edge.edge === "start" && edge.i > 0 && chopRegions[edge.i - 1].end + 1 === chopRegions[edge.i].start) {
    return chopJoin(edge.i - 1);
  }
  return chopSplitAt(chopSampleAtX(x, w));
}

// Keys while the mouse is over the waveform with Auto Chop on.
// Returns true if the key was one of them.
const CHOP_KEYS_HINT = "Drag to move · S split · J join with next · [ ] start/end here · Space play · Delete forget · R find again";

function chopHandleKey(e) {
  if (!chopEnabled || !editorSampleData || editorMouseX < 0 || e.metaKey || e.ctrlKey || e.altKey) return false;
  const canvas = document.getElementById("editor_canvas");
  const s = chopSampleAtX(editorMouseX, canvas.width);
  const i = chopRegionAt(s);
  const key = e.key.toLowerCase();
  if (key === "s") chopSplitAt(s);
  else if (key === "j") { if (i >= 0) chopJoin(i); }
  else if (key === "[" || key === "]") {
    // The sound under the mouse, or else the nearest one on the side being moved
    let j = i;
    if (j < 0) j = key === "[" ? chopRegions.findIndex(r => r.start > s) : chopRegions.length - 1 - [...chopRegions].reverse().findIndex(r => r.end < s);
    if (j < 0 || j >= chopRegions.length) return true;
    const selected = chopSelectedRegion() === j;
    chopMoveEdge(j, key === "[" ? "start" : "end", chopSnap(key === "[" ? s : s + 1));
    if (selected) chopSelectRegion(j);
    chopEdited();
  }
  else if (key === " ") {
    if (i < 0) return false; // not over a sound: Space plays the selection as usual
    chopSelectRegion(i);
    drawEditorCanvas();
    if (typeof playAudio === "function") playAudio();
  }
  else if (key === "delete" || key === "backspace") {
    if (i < 0) return true;
    chopRegions.splice(i, 1);
    chopHover = -1;
    chopEdited();
  }
  else if (key === "r") {
    chopKey = null;
    chopHover = -1;
    chopAnnounce();
    chopEdited();
  }
  else return false;
  e.preventDefault();
  return true;
}

// Mouse down in the waveform. On an edge: starts moving it (returns "edge").
// In a region: selects it, and a drag then carries it to a slot (returns "region").
function chopMouseDown(x, w) {
  if (!chopEnabled) return null;
  const edge = chopEdgeAt(x, w);
  if (edge) {
    chopEdgeDrag = edge;
    chopEdgeDrag.wasSelected = chopSelectedRegion() === edge.i;
    return "edge";
  }
  const i = chopRegionAt(chopSampleAtX(x, w));
  if (i < 0) return null;
  chopSelectRegion(i);
  drawEditorCanvas();
  return "region";
}

function chopMouseMove(x, w) {
  if (!chopEnabled || !editorSampleData) return;
  const canvas = document.getElementById("editor_canvas");
  if (chopEdgeDrag) {
    if (x < 0) return; // left the editor; the edge stays where it was
    chopMoveEdge(chopEdgeDrag.i, chopEdgeDrag.edge, chopSnap(chopSampleAtX(Math.max(0, Math.min(w, x)), w)));
    if (chopEdgeDrag.wasSelected) chopSelectRegion(chopEdgeDrag.i);
    drawEditorCanvas();
    return;
  }
  const edge = x < 0 ? null : chopEdgeAt(x, w);
  const i = x < 0 ? -1 : chopRegionAt(chopSampleAtX(x, w));
  if (canvas && !isDraggingSelection) canvas.style.cursor = edge ? "ew-resize" : i >= 0 ? "grab" : "default";
  const edgeChanged = JSON.stringify(edge) !== JSON.stringify(chopEdgeHover);
  const inside = x >= 0, entered = inside !== chopMouseInside; // the keys hint comes and goes
  chopMouseInside = inside;
  if (i !== chopHover || edgeChanged || entered) {
    chopHover = i;
    chopEdgeHover = edge;
    drawEditorCanvas();
  }
}

function chopMouseUp() {
  if (!chopEdgeDrag) return;
  chopEdgeDrag = null;
  chopEdited();
}

// --- Adding a sound as a chop, and moving chops ---

// Puts sound (u-law bytes at rate; null for the editor's rate) after what's in the editor
// as a chop of its own, and turns Auto Chop on. The sounds already there keep their chops,
// as Auto Chop finds them or as they were edited. The new chop is selected.
// Returns whether there was a sound to add it to (if not, it's the only chop).
function chopAddSound(sound, rate) {
  const had = !!editorSampleData && editorSampleLength > 0;
  let regions = [];
  if (had) {
    chopEnabled = true; // so the chops are found, if Auto Chop was off
    regions = editorChopRegions().map(r => ({ start: r.start, end: r.end }));
    if (!regions.length) regions = [{ start: 0, end: editorSampleLength - 1 }];
    // At the editor's rate, so it plays at its own pitch
    const editorRate = getSelectedSampleRate();
    if (rate && rate !== editorRate && typeof stretchULawBuffer === "function") {
      sound = stretchULawBuffer(sound, Math.max(1, Math.round(sound.length * editorRate / rate)));
    }
  }
  const at = had ? editorSampleLength : 0;
  const data = new Uint8Array(at + sound.length);
  if (had) data.set(editorSampleData.subarray(0, at));
  data.set(sound, at);
  editorSampleData = data;
  editorSampleLength = data.length;
  regions.push({ start: at, end: data.length - 1 });
  chopEnabled = true;
  chopRegions = regions;
  chopKey = chopCurrentKey(); // these are the chops now, not what Auto Chop would find
  chopHover = -1;
  chopEdgeDrag = null;
  chopShowButton();
  editor_in_point = at;
  editor_out_point = data.length - 1;
  return had;
}

// Dragging a chop along the waveform moves it: the others close up behind it and make
// room where it's dropped. Dragging it out of the editor to a slot copies it, as before.
let chopMoveFrom = -1; // the chop being dragged
let chopMoveTo = -1;   // where it would go (0..n: before that chop, n: after the last), -1 nowhere new

// The drag started: the selection is the chop being dragged, if it's one
function chopDragStart() {
  chopMoveFrom = chopEnabled && editorSampleData ? chopSelectedRegion() : -1;
  chopMoveTo = -1;
}

// Where in the order a chop dropped at x goes: after every chop whose middle is left of it
function chopInsertAt(x, w) {
  const s = chopSampleAtX(x, w);
  let k = 0;
  chopRegions.forEach((r, i) => { if ((r.start + r.end) / 2 < s) k = i + 1; });
  return k;
}

// Over the waveform while dragging: returns whether it's a chop being moved
function chopDragOver(x, w) {
  if (chopMoveFrom < 0) return false;
  let k = chopInsertAt(x, w);
  if (k === chopMoveFrom || k === chopMoveFrom + 1) k = -1; // where it already is
  if (k !== chopMoveTo) {
    chopMoveTo = k;
    drawEditorCanvas();
  }
  return true;
}

// Left the waveform (it may come back): no marker
function chopDragLeave() {
  if (chopMoveTo < 0) return;
  chopMoveTo = -1;
  drawEditorCanvas();
}

function chopDragEnd() {
  if (chopMoveFrom < 0 && chopMoveTo < 0) return;
  chopMoveFrom = chopMoveTo = -1;
  drawEditorCanvas();
}

// Dropped on the waveform: returns whether it was a chop being moved
function chopDrop(x, w) {
  if (chopMoveFrom < 0) return false;
  const from = chopMoveFrom, k = chopInsertAt(x, w);
  chopMoveFrom = chopMoveTo = -1;
  if (!chopMove(from, k)) drawEditorCanvas();
  return true;
}

// Moves chop `from` (its sound) to before chop k, or after the last one when k is their
// count. The silence around the others stays where it is. Returns whether it moved.
function chopMove(from, k) {
  const regions = chopRegions, n = regions.length, r = regions[from];
  if (!r || !editorSampleData || k < 0 || k > n || k === from || k === from + 1) return false;
  const len = r.end - r.start + 1;
  const sound = editorSampleData.slice(r.start, r.end + 1);
  const rest = new Uint8Array(editorSampleLength - len);
  rest.set(editorSampleData.subarray(0, r.start));
  rest.set(editorSampleData.subarray(r.end + 1, editorSampleLength), r.start);
  // Where it goes, in the sound without it
  let at = k < n ? regions[k].start : regions[n - 1].end + 1;
  if (at > r.end) at -= len;
  const data = new Uint8Array(editorSampleLength);
  data.set(rest.subarray(0, at));
  data.set(sound, at);
  data.set(rest.subarray(at), at + len);
  const moved = regions.filter((_, i) => i !== from).map(q => {
    let start = q.start > r.end ? q.start - len : q.start;
    let end = q.end > r.end ? q.end - len : q.end;
    if (start >= at) { start += len; end += len; }
    return { start, end };
  });
  const to = k > from ? k - 1 : k;
  moved.splice(to, 0, { start: at, end: at + len - 1 });
  editorSampleData = data;
  chopRegions = moved;
  chopKey = chopCurrentKey();
  chopHover = -1;
  chopSelectRegion(to);
  if (typeof updateBinaryFileOriginal === "function") updateBinaryFileOriginal();
  chopEdited();
  return true;
}

// --- Undo (luma_history.js) ---

// Whether Auto Chop is on, and its regions as they are now (edits included)
function chopSnapshot() {
  return chopEnabled ? JSON.stringify({ regions: editorChopRegions(), sensitivity: chopSensitivity, silence: chopSilenceDb }) : "off";
}

function chopSnapshotMatches(s) {
  return s === undefined || s === null || s === chopSnapshot();
}

function chopShowButton() {
  const btn = document.getElementById("auto_chop_button");
  if (!btn) return;
  btn.value = "Auto Chop " + (chopEnabled ? "On" : "Off");
  btn.classList.toggle("loop_active", chopEnabled);
  const sliders = document.getElementById("chop_sliders");
  if (sliders) sliders.hidden = !chopEnabled;
}

// Moving a slider finds the sounds again (edits made by hand are replaced)
function initChopControls() {
  const sens = document.getElementById("chop_sensitivity"), silence = document.getElementById("chop_silence");
  if (!sens) return;
  const show = () => {
    document.getElementById("chop_sensitivity_value").textContent = chopSensitivity;
    document.getElementById("chop_silence_value").textContent = "-" + chopSilenceDb + " dB";
  };
  sens.value = chopSensitivity;
  silence.value = chopSilenceDb;
  sens.oninput = () => { chopSensitivity = +sens.value; show(); drawEditorCanvas(); };
  silence.oninput = () => { chopSilenceDb = +silence.value; show(); drawEditorCanvas(); };
  // One undo step per slider move, and how many it found
  const done = () => {
    if (editorSampleData) chopAnnounce();
    if (typeof historyNoteChange === "function") historyNoteChange();
  };
  sens.onchange = done;
  silence.onchange = done;
  show();
  chopShowButton();
}

// After undo has put the editor sample back: Auto Chop as it was then
function chopRestore(s) {
  if (s === undefined || s === null) return;
  chopEnabled = s !== "off";
  chopShowButton();
  chopHover = -1;
  chopEdgeDrag = null;
  if (chopEnabled) {
    const { regions, sensitivity, silence } = JSON.parse(s);
    chopSensitivity = sensitivity;
    chopSilenceDb = silence;
    const sens = document.getElementById("chop_sensitivity");
    if (sens) { sens.value = sensitivity; document.getElementById("chop_silence").value = silence; initChopControls(); }
    if (editorSampleData) {
      chopRegions = regions;
      chopKey = chopCurrentKey();
    }
  }
}

// A slot name for the selection: "Kit 3" when it's region 3 of "Kit"
function chopSlotName(name) {
  const i = chopEnabled ? chopSelectedRegion() : -1;
  return i >= 0 ? `${name} ${i + 1}` : name;
}
