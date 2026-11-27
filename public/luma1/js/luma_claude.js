// luma_claude.js — the MCP link: lets Claude (or any app that speaks MCP) make beats and sounds in this page.
//
// The AI app (Claude Code, the Claude app, or another MCP client) runs a small MCP server (mcp/luma-beats) on this computer. When the MCP button in the
// top bar is on, the page connects to it over a local WebSocket (127.0.0.1 only) and carries out
// its requests here: write a pattern into the Pattern Editor, set a chain, make a sound with the
// Drum Synth into a kit slot, play and stop, send the patterns to the Luma-1. Everything it does is
// what the editor's own controls do, so Undo, autosave and Save Patterns work on it the same way.
//
// Off until turned on (remembered). Turning it on is a click, which also lets the page start audio.

const CLAUDE_PORT = window.LUMA_CLAUDE_PORT || 47811;   // (tests use another port)
const CLAUDE_RETRY_MS = 3000;
let claudeWs = null, claudeOn = false, claudeTimer = null, claudeConnected = false;

// Voice names Claude uses for the Pattern Editor's 12 rows (SEQ_VNAME order)
const CLAUDE_VOICES = ['bass','snare','hihat','claps','cabasa','tamb','tom_hi','tom_lo','conga_hi','conga_lo','cowbell','rimshot'];
// Kit slots (luma1_slot_names order)
const CLAUDE_SLOTS = ['bass','snare','hihat','claps','cabasa','tamb','tom','conga','cowbell','rimshot'];

// ─── Pattern notation ────────────────────────────────────────────────────────
// One character per step: . or - off, x soft, X loud, o open (hi-hat only). On/off voices
// (claps, toms, congas, cowbell, rimshot) play any of x X as on. Spaces and | are ignored.

function claudeParseRow(voice, text, steps) {
  const v = CLAUDE_VOICES.indexOf(voice);
  if (v < 0) throw new Error(`unknown voice "${voice}" (voices: ${CLAUDE_VOICES.join(', ')})`);
  const chars = String(text).replace(/[\s|]/g, '');
  if (chars.length > steps) throw new Error(`${voice}: ${chars.length} steps given, the pattern has ${steps}`);
  const row = new Array(32).fill(SEQ_OFF);
  [...chars].forEach((c, s) => {
    let val;
    if (c === '.' || c === '-') val = SEQ_OFF;
    else if (c === 'x') val = SEQ_BIN[v] ? SEQ_LOUD : SEQ_SOFT;
    else if (c === 'X') val = SEQ_LOUD;
    else if (c === 'o' || c === 'O') {
      if (!SEQ_HAS_OPEN[v]) throw new Error(`${voice} step ${s + 1}: only the hi-hat has an open hit (o)`);
      val = SEQ_OPEN;
    } else throw new Error(`${voice} step ${s + 1}: "${c}" isn't a hit (use . x X, or o for an open hi-hat)`);
    row[s] = val;
  });
  return { v, row };
}

function claudeRowText(v, steps, ns) {
  let out = '';
  for (let s = 0; s < ns; s++) {
    const val = steps[v][s];
    out += val === SEQ_OFF ? '.' : val === SEQ_OPEN ? 'o' : SEQ_BIN[v] ? 'X' : val === SEQ_LOUD ? 'X' : 'x';
    if (s % 4 === 3 && s < ns - 1) out += ' ';
  }
  return out;
}

function claudeShuffle(x, what) {
  if (x == null) return null;
  const m = typeof x === 'string' ? x.match(/^(16|8)\s*[:·@ ]\s*(\d+)%?$/) : null;
  const res = m ? +m[1] : x.res, pct = m ? +m[2] : x.pct;
  if (!SEQ_SHUFFLE_RES.includes(res) || !SEQ_SHUFFLE_PCT.includes(pct))
    throw new Error(`${what}: shuffle is "16:NN" or "8:NN", NN one of ${SEQ_SHUFFLE_PCT.join(', ')}`);
  return { res, pct };
}

// A decoded pattern (the grid's arrays) as Claude reads it
function claudeDescribe(d, ns) {
  const rows = {}, ratchets = {}, nudges = {}, shuffle = {};
  for (let v = 0; v < SEQ_NV; v++) {
    if (!d.steps[v].slice(0, ns).some(x => x !== SEQ_OFF)) continue;
    const name = CLAUDE_VOICES[v];
    rows[name] = claudeRowText(v, d.steps, ns);
    for (let s = 0; s < ns; s++) {
      if (d.steps[v][s] === SEQ_OFF) continue;
      if ((d.ratchet[v][s] || 1) > 1) (ratchets[name] ||= {})[s + 1] = d.ratchet[v][s];
      if (d.shifts[v][s]) (nudges[name] ||= {})[s + 1] = d.shifts[v][s];
    }
    if (d.shuffle[v].pct > 50) shuffle[name] = `${d.shuffle[v].res}:${d.shuffle[v].pct}`;
  }
  return { steps: ns, rows, ratchets, nudges, shuffle };
}

// ─── Requests ────────────────────────────────────────────────────────────────

function claudeNeedLuma1() {
  if (current_mode !== 'luma1') throw new Error('LumaTools is in Luma-Mu mode; switch Mode to Luma-1 for the Pattern Editor and kit');
}
function claudeNeedRam() {
  if (!seqCurrentRam) { if (ram_dump) seqOnRamReceived(ram_dump); else seqLoadDefaultRam(); }
  if (!seqCurrentRam) throw new Error('no pattern memory loaded');
}
function claudeShowPatternEditor() {
  const tab = document.getElementById('pattern_editor_tab');
  if (tab && tab.style.display !== 'block') document.getElementById('pattern_editor_tab_button')?.click();
}
// playSlotAudio toggles: a click while a sound plays stops it
function claudePlaySlot(i) {
  if (typeof playingSound !== 'undefined' && playingSound) stopPlayingSound();
  playSlotAudio(i);
}
const claudeSlotNum = (n) => String(n).padStart(2, '0');

const claudeMethods = {
  status() {
    // The patterns as the Pattern Editor would show them (the default bank, until others are loaded)
    if (current_mode === 'luma1') try { claudeNeedRam(); } catch (e) { /* none */ }
    const ram = seqCurrentRam;
    const patterns = ram ? seqAnalyzeRam(ram).filter(s => s.hasData).map(s => s.slot) : [];
    const chains = ram ? seqAnalyzeChains(ram).filter(c => c.hasData).map(c => ({ chain: c.chain, patterns: c.links })) : [];
    return {
      mode: current_mode,
      bpm: seqBpm, playing: seqPlaying, playingChain: seqChainMode ? seqPlayingChain : null,
      patternInEditor: seqActiveSlot >= 0 ? seqActiveSlot : null,
      patternBank: seqRamSource || null,
      patternsWithHits: patterns,
      emptyPatterns: ram ? 100 - patterns.length : null,
      patternMemoryFree: ram ? seqHeapFree(ram) : null,
      chains,
      kit: current_mode === 'luma1' ? CLAUDE_SLOTS.map((slot, i) => ({
        slot, name: bank[i]?.name || '', bytes: bank[i]?.sampleLength || 0, maxBytes: getSlotMaxSize(i) })) : null,
      voices: CLAUDE_VOICES.map((voice, v) => ({ voice, pitch: seqTuneSt[v], volume: Math.round(seqVol[v] * 100) })),
      hiHatDecayMs: seqHhDecayMs,
      luma1Connected: !!midiOut,
    };
  },

  get_pattern({ slot }) {
    claudeNeedLuma1(); claudeNeedRam();
    if (slot == null || slot === seqActiveSlot) {
      return { slot: seqActiveSlot >= 0 ? seqActiveSlot : null, bpm: seqBpm,
        ...claudeDescribe({ steps: seqSteps, ratchet: seqRatchet, shifts: seqShifts, shuffle: seqRowShuffle }, seqNS) };
    }
    if (!(slot >= 0 && slot <= 99)) throw new Error('slot is 0–99');
    if (seqSlotIsEmpty(seqCurrentRam, slot)) return { slot, empty: true };
    const d = seqDecodePatternBytes(seqReadSlot(seqCurrentRam, slot));
    return { slot, ...claudeDescribe({ steps: d.grid, ratchet: d.ratchet, shifts: d.shifts, shuffle: d.shuffle }, d.numSteps) };
  },

  set_pattern(p) {
    claudeNeedLuma1(); claudeNeedRam();
    const ns = Math.round(p.steps ?? 16);
    if (!(ns >= 1 && ns <= 32)) throw new Error('steps is 1–32');
    // Parse everything first, so a mistake changes nothing
    const rows = Object.entries(p.rows || {}).map(([voice, text]) => claudeParseRow(voice, text, ns));
    if (!rows.length) throw new Error('rows is empty: give at least one voice');
    const steps = Array.from({ length: SEQ_NV }, () => new Array(32).fill(SEQ_OFF));
    rows.forEach(({ v, row }) => { steps[v] = row; });
    const ratchet = Array.from({ length: SEQ_NV }, () => new Uint8Array(32).fill(1));
    for (const [voice, m] of Object.entries(p.ratchets || {})) {
      const v = CLAUDE_VOICES.indexOf(voice); if (v < 0) throw new Error(`ratchets: unknown voice "${voice}"`);
      for (const [st, k] of Object.entries(m)) {
        const s = +st - 1;
        if (!SEQ_RATCHETS.includes(+k)) throw new Error(`ratchets ${voice} step ${st}: ${k} isn't one of ${SEQ_RATCHETS.join(', ')}`);
        if (!(s >= 0 && s < ns) || steps[v][s] === SEQ_OFF) throw new Error(`ratchets ${voice} step ${st}: there is no hit there`);
        ratchet[v][s] = +k;
      }
    }
    const shifts = Array.from({ length: SEQ_NV }, () => new Int8Array(32));
    for (const [voice, m] of Object.entries(p.nudges || {})) {
      const v = CLAUDE_VOICES.indexOf(voice); if (v < 0) throw new Error(`nudges: unknown voice "${voice}"`);
      for (const [st, d] of Object.entries(m)) {
        const s = +st - 1;
        if (!(Math.abs(d) <= SEQ_MAX_NUDGE) || !Number.isInteger(+d)) throw new Error(`nudges ${voice} step ${st}: ${d} ticks; nudges are whole ticks from -${SEQ_MAX_NUDGE} to ${SEQ_MAX_NUDGE}`);
        if (!(s >= 0 && s < ns) || steps[v][s] === SEQ_OFF) throw new Error(`nudges ${voice} step ${st}: there is no hit there`);
        shifts[v][s] = +d;
      }
    }
    const all = claudeShuffle(p.shuffle, 'shuffle') || { res: 16, pct: 50 };
    const shuffle = Array.from({ length: SEQ_NV }, () => ({ ...all }));
    for (const [voice, x] of Object.entries(p.voiceShuffle || {})) {
      const v = CLAUDE_VOICES.indexOf(voice); if (v < 0) throw new Error(`voiceShuffle: unknown voice "${voice}"`);
      shuffle[v] = claudeShuffle(x, `voiceShuffle ${voice}`);
    }

    // Where it goes: the slot asked for (one with hits only with overwrite), else the next empty one
    let slot = p.slot;
    if (slot == null) {
      slot = seqNextEmptySlot(seqCurrentRam, 99);   // from 00
      if (slot < 0) throw new Error('every pattern slot has hits; give a slot and overwrite: true');
    } else {
      if (!(Number.isInteger(slot) && slot >= 0 && slot <= 99)) throw new Error('slot is 0–99');
      if (!seqSlotIsEmpty(seqCurrentRam, slot) && !p.overwrite)
        throw new Error(`pattern ${claudeSlotNum(slot)} already has hits; pass overwrite: true to replace it, or leave slot out for the next empty one`);
    }

    // Put it in the editor as one Undo step; refused (and put back) if the Luma-1 couldn't play it
    if (seqActiveSlot !== slot && !seqKeepEdits(false)) throw new Error('the editor has edits it could not keep');
    seqPushUndo(true);
    const snap = seqEditSnapshot(), was = { slot: seqActiveSlot, slotBytes: seqSlotBytes, loaded: seqLoadedBytes, extraE: seqExtraE, long: seqLongPattern };
    for (let v = 0; v < SEQ_NV; v++) for (let s = 0; s < 32; s++) {
      seqSteps[v][s] = steps[v][s]; seqShifts[v][s] = shifts[v][s]; seqRatchet[v][s] = ratchet[v][s];
    }
    seqRowShuffle = shuffle; seqLenAdjust = 0; seqExtraE = new Map(); seqLongPattern = null;
    seqSetStepCount(ns);
    const restore = () => {
      seqEditRestore(snap);
      seqActiveSlot = was.slot; seqSlotBytes = was.slotBytes; seqLoadedBytes = was.loaded; seqExtraE = was.extraE; seqLongPattern = was.long;
      seqUndoStack.pop(); seqUpdateUndoButtons(); seqUpdatePickerStates();
    };
    const clash = seqPitchClashTicks();
    if (clash.length) {
      restore();
      const c = clash[0], at = `step ${Math.floor(c.t / SEQ_AUTO_CORR) + 1}${c.t % SEQ_AUTO_CORR ? ' +' + (c.t % SEQ_AUTO_CORR) + ' ticks' : ''}`;
      throw new Error(c.hi !== undefined
        ? `${c.hi === 6 ? 'tom' : 'conga'} high and low would play on the same tick (${at}); the Luma-1 plays one ${c.hi === 6 ? 'tom' : 'conga'} pitch at a time`
        : `two ${CLAUDE_VOICES[c.v]} hits with different levels would play on the same tick (${at})`);
    }
    if (!seqWriteSlot(slot)) {
      const msg = document.getElementById('seqStatus')?.title || 'it did not fit in pattern memory';
      restore();
      throw new Error(msg);
    }
    seqLoadedBytes = seqSlotBytes; seqUpdateEditNote();
    if (p.bpm != null) seqSetBpm(p.bpm);
    claudeShowPatternEditor();
    seqShowStatus(`MCP wrote pattern ${claudeSlotNum(slot)}${p.name ? ': ' + p.name : ''}`);
    return { slot, steps: ns, bpm: seqBpm, bytes: seqSlotBytes.length, patternMemoryFree: seqHeapFree(seqCurrentRam) };
  },

  set_chain({ chain, patterns }) {
    claudeNeedLuma1(); claudeNeedRam();
    if (!(Number.isInteger(chain) && chain >= 1 && chain <= 8)) throw new Error('chain is 1–8');
    if (!Array.isArray(patterns) || !patterns.length) throw new Error('patterns: give at least one pattern number');
    if (patterns.length > SEQ_CHAIN_MAX) throw new Error(`a chain holds up to ${SEQ_CHAIN_MAX} patterns`);
    patterns.forEach(n => { if (!(Number.isInteger(n) && n >= 0 && n <= 99)) throw new Error(`pattern ${n}: patterns are 0–99`); });
    const empty = [...new Set(patterns)].filter(n => seqSlotIsEmpty(seqCurrentRam, n));
    seqKeepEdits(false);
    seqSelectedChain = chain;
    seqSetChainLinks(patterns.slice());
    claudeShowPatternEditor();
    seqShowStatus(`MCP set chain ${chain}: ${patterns.map(claudeSlotNum).join(' ')}`);
    return { chain, patterns, ...(empty.length ? { warning: `empty patterns in the chain: ${empty.map(claudeSlotNum).join(', ')}` } : {}) };
  },

  play({ slot, chain }) {
    claudeNeedLuma1(); claudeNeedRam();
    claudeShowPatternEditor();
    if (seqPlaying || seqChainMode) seqChainMode ? seqStopChainPlay() : seqStopPlay();
    if (chain != null) {
      if (!(chain >= 1 && chain <= 8)) throw new Error('chain is 1–8');
      if (!seqGetChainLinks(seqCurrentRam, chain).length) throw new Error(`chain ${chain} is empty`);
      seqSelectedChain = chain; seqRenderChainPicker(seqCurrentRam);
      seqStartChainPlay();
      return { playing: `chain ${chain}`, bpm: seqBpm };
    }
    if (slot != null && slot !== seqActiveSlot) {
      if (!(slot >= 0 && slot <= 99)) throw new Error('slot is 0–99');
      if (!seqKeepEdits(false)) throw new Error('the editor has edits it could not keep');
      seqPushUndo();
      seqLoadSlotIntoEditor(seqCurrentRam, slot);
    }
    seqStartPlay();
    if (!seqPlaying) throw new Error('audio could not start; click anywhere in the LumaTools page once, then try again');
    return { playing: `pattern ${claudeSlotNum(seqActiveSlot)}`, bpm: seqBpm };
  },

  stop() {
    if (seqChainMode) seqStopChainPlay(); else if (seqPlaying) seqStopPlay();
    return { playing: false };
  },

  set_playback({ bpm, hiHatDecayMs, voices }) {
    claudeNeedLuma1();
    if (bpm != null) seqSetBpm(bpm);
    if (hiHatDecayMs != null) seqSetHhDecay(hiHatDecayMs);
    for (const [voice, x] of Object.entries(voices || {})) {
      const v = CLAUDE_VOICES.indexOf(voice); if (v < 0) throw new Error(`unknown voice "${voice}"`);
      if (x.pitch != null) seqSetTune(v, x.pitch);
      if (x.volume != null) seqSetVolume(v, Math.max(0, Math.min(150, Math.round(x.volume))));
    }
    return { bpm: seqBpm, hiHatDecayMs: seqHhDecayMs,
      voices: Object.fromEntries(CLAUDE_VOICES.map((n, v) => [n, { pitch: seqTuneSt[v], volume: Math.round(seqVol[v] * 100) }])) };
  },

  synth_info() {
    const controls = {};
    DS_GROUPS.forEach(([group, cs]) => cs.forEach(c => {
      controls[c[0]] = Array.isArray(c[2]) ? { group, label: c[1], choices: c[2] }
        : { group, label: c[1], min: c[2], max: c[3], unit: c[4] || undefined };
    }));
    return { presets: DS_PRESETS, defaults: DS_DEFAULTS, controls,
      notes: 'A sound starts from DS_DEFAULTS, then the preset, then your params. Body = pitched oscillator with a pitch drop (kicks, toms), ' +
        'Metal = inharmonic squares (cymbals, cowbell), Noise = filtered noise (snares, hats, claps via bursts), Click = attack. ' +
        'type "LM-1 hi-hat loop" makes a looping hi-hat (HIHAT slot only). Length is the sample size; longer sounds need longer lengths.' };
  },

  make_sound({ slot, preset, params, name, play }) {
    claudeNeedLuma1();
    const i = CLAUDE_SLOTS.indexOf(slot);
    if (i < 0) throw new Error(`unknown slot "${slot}" (slots: ${CLAUDE_SLOTS.join(', ')})`);
    if (preset != null && !DS_PRESETS[preset]) throw new Error(`unknown preset "${preset}" (presets: ${Object.keys(DS_PRESETS).join(', ')})`);
    const p = { ...DS_DEFAULTS, ...(preset ? DS_PRESETS[preset] : {}) };
    const known = {};
    DS_GROUPS.forEach(([, cs]) => cs.forEach(c => { known[c[0]] = c; }));
    for (const [k, val] of Object.entries(params || {})) {
      const c = known[k];
      if (!c) throw new Error(`unknown synth control "${k}" (see synth_info)`);
      if (Array.isArray(c[2])) {
        if (!c[2].includes(val)) throw new Error(`${k}: "${val}" isn't one of ${c[2].join(', ')}`);
        p[k] = val;
      } else {
        if (typeof val !== 'number' || !isFinite(val)) throw new Error(`${k}: a number from ${c[2]} to ${c[3]}`);
        p[k] = Math.max(c[2], Math.min(c[3], val));
      }
    }
    if (dsIsLoop(p) && i !== DRUM_HIHAT) throw new Error('an LM-1 hi-hat loop goes only in the hihat slot');
    const rate = getSelectedSampleRate();
    const samples = dsRender(p, rate, getSlotMaxSize(i));
    const bytes = floatToUlawBytes(samples);
    bank[i].sampleData = fitToSlot(i, bytes);
    bank[i].sampleLength = bank[i].sampleData.length;
    bank[i].name = String(name || preset || slot).slice(0, 24);
    bank[i].original_binary = bytes.slice().buffer;
    bank[i].sample_rate = rate;
    if (i === DRUM_HIHAT && typeof hhTakeSettings === 'function' && dsIsLoop(p))
      hhTakeSettings({ decayMs: p.hhDecay, randomStart: p.hhRandom === 'on' });
    if (typeof redrawAllWaveforms === 'function') redrawAllWaveforms();
    if (typeof seqRefreshVoiceBuffers === 'function') seqRefreshVoiceBuffers();
    if (play) claudePlaySlot(i);
    return { slot, name: bank[i].name, bytes: bank[i].sampleLength, rate };
  },

  // A sound file from the server (a free sample it downloaded), decoded, changed as asked, and put
  // in a kit slot (or the Sample Editor, to work on by hand). Its source (title, author, license,
  // link) is kept with the slot, for the credits.
  async load_audio({ slot, to = 'slot', name, source, audioBase64, edits = {}, play }) {
    claudeNeedLuma1();
    const i = CLAUDE_SLOTS.indexOf(slot);
    if (to === 'slot' && i < 0) throw new Error(`unknown slot "${slot}" (slots: ${CLAUDE_SLOTS.join(', ')})`);
    if (to !== 'slot' && to !== 'editor') throw new Error('to is "slot" or "editor"');
    const rate = getSelectedSampleRate();
    const bytes = Uint8Array.from(atob(audioBase64), c => c.charCodeAt(0));
    let buf;
    try { buf = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes.buffer); }
    catch (e) { throw new Error('the file could not be decoded as audio'); }
    let x = claudeEditAudio(buf, rate, edits);
    if (!x.length) throw new Error('nothing left after trimming (check start_ms / length_ms)');
    const label = String(name || source?.title || 'sample').slice(0, 24);
    if (to === 'editor') {
      if (typeof stopPlayingSound === 'function' && playingSound) stopPlayingSound();
      editorSampleData = floatToUlawBytes(x);
      editorSampleLength = editorSampleData.length;
      binaryFileRaw = null;
      sampleName = label;
      const nameInput = document.getElementById('sample_name'); if (nameInput) nameInput.value = sampleName;
      currentDropZone = null;
      resetRange(); updateBinaryFileOriginal();
      if (typeof switchTab === 'function') switchTab(TAB_SAMPLE_EDITOR);
      if (source) claudeSources.set(editorSampleData, source);
      return { to: 'editor', name: label, samples: x.length, seconds: +(x.length / rate).toFixed(3), rate };
    }
    const max = getSlotMaxSize(i), cut = x.length > max;
    if (cut) x = claudeFadeOut(x.slice(0, max), rate, 15);
    const u = floatToUlawBytes(x);
    bank[i].sampleData = fitToSlot(i, u);
    bank[i].sampleLength = bank[i].sampleData.length;
    bank[i].name = label;
    bank[i].original_binary = u.slice().buffer;
    bank[i].sample_rate = rate;
    if (source) claudeSources.set(bank[i].sampleData, source);
    if (typeof redrawAllWaveforms === 'function') redrawAllWaveforms();
    if (typeof seqRefreshVoiceBuffers === 'function') seqRefreshVoiceBuffers();
    if (play) claudePlaySlot(i);
    return { slot, name: label, bytes: bank[i].sampleLength, seconds: +(x.length / rate).toFixed(3), rate,
      ...(cut ? { note: `cut to the ${slot} slot's ${max} bytes (${(max / rate).toFixed(2)} s), with a short fade` } : {}) };
  },

  // Where the kit's sounds came from, for crediting them
  sample_credits() {
    return CLAUDE_SLOTS.map((slot, i) => ({ slot, name: bank[i]?.name || '', source: claudeSourceOf(bank[i]?.sampleData) }))
      .filter(x => x.source);
  },

  play_sound({ slot }) {
    const i = CLAUDE_SLOTS.indexOf(slot);
    if (i < 0) throw new Error(`unknown slot "${slot}"`);
    if (!bank[i]?.sampleLength) throw new Error(`the ${slot} slot is empty`);
    claudePlaySlot(i);
    return { played: slot };
  },

  // The kit and the patterns as one bank zip (what Save Bank writes, with the patterns), for the
  // server to keep on disk before Claude replaces them
  async backup() {
    claudeNeedLuma1();
    if (seqCurrentRam && !ram_dump) ram_dump = seqCurrentRam;
    const name = (document.getElementById('bank_name')?.value || bank_name || 'Untitled').trim() || 'Untitled';
    const zip = luma1BankZip(name, { patterns: !!ram_dump });
    return { name, patternsFrom: seqRamSource || null, zipBase64: await zip.generateAsync({ type: 'base64' }) };
  },

  // A new pattern bank with nothing in it: every pattern empty (no bytes, as an unused slot in a
  // factory bank), no chains. The Luma-1's own variables (below the pattern table) are kept from the
  // patterns loaded now. The kit and the playback controls stay as they are.
  new_pattern_bank({ name }) {
    claudeNeedLuma1(); claudeNeedRam();
    if (seqChainMode) seqStopChainPlay(); else if (seqPlaying) seqStopPlay();
    const ram = seqFullRam(seqCurrentRam).slice();
    for (let k = 0; k <= 100; k++) {                       // 100 starts and the heap end
      ram[SEQ_TABLE_OFF + 2 * k] = SEQ_HEAP_BASE & 0xff;
      ram[SEQ_TABLE_OFF + 2 * k + 1] = SEQ_HEAP_BASE >> 8;
    }
    ram.fill(0, SEQ_CHAIN_BASE);                           // chains, then pattern memory
    const label = String(name || 'New Bank').slice(0, 40);
    ram_dump = ram;
    if (typeof ram_file_name !== 'undefined') ram_file_name = '';
    if (typeof ramSetNameField === 'function') ramSetNameField(label.replace(/\s+/g, ''));
    seqOnRamReceived(ram, label);
    claudeShowPatternEditor();
    return { name: label, patterns: 0, chains: 0, patternMemoryFree: seqHeapFree(ram) };
  },

  send_patterns_to_luma1() {
    claudeNeedLuma1(); claudeNeedRam();
    if (!midiOut) throw new Error('no Luma-1 connected: pick it under MIDI Device in the top bar');
    // Always the Luma-1's active patterns, never an SD card bank
    const sel = document.getElementById('ram_bankId'), was = sel?.value;
    if (sel) sel.value = '255';
    try { writeRAMToDevice(); } finally { if (sel) sel.value = was; }
    return { sent: 'all 100 patterns and 8 chains to the Luma-1\'s active pattern memory (its sequencer restarts)' };
  },
};

// ─── Changing a loaded sample ────────────────────────────────────────────────

// Where a downloaded sample came from, keyed by its sound data: a credit stays with that sound, and is
// gone once the slot holds another (a drop, a copy, a Drum Synth sound). Copying the Sample Editor into a
// slot takes it along (copyWaveFormBetweenSlots).
const claudeSources = new WeakMap();
function claudeSourceOf(data) { return (data && claudeSources.get(data)) || null; }
function claudeKeepSource(from, to) { const s = claudeSourceOf(from); if (s && to) claudeSources.set(to, s); }

// The kit's credits as text, for a bank zip's CREDITS.txt (empty when no sound has a source)
function claudeCreditsText() {
  const lines = [];
  CLAUDE_SLOTS.forEach((slot, i) => {
    const s = claudeSourceOf(bank[i]?.sampleData);
    if (s) lines.push(`${slot.toUpperCase()}: "${s.title}" by ${s.author}${s.license ? ', ' + s.license : ''}${s.url ? ' (' + s.url + ')' : ''}${s.modified ? ' (modified)' : ''}`);
  });
  return lines.length ? 'Sounds used in this bank\n\n' + lines.join('\n') + '\n' : '';
}

function claudeFadeOut(x, rate, ms) {
  const n = Math.min(x.length, Math.round(rate * ms / 1000));
  for (let k = 0; k < n; k++) x[x.length - 1 - k] *= k / n;
  return x;
}

// buf (an AudioBuffer at `rate`) → mono Float32Array with the edits applied, in this order:
// trim silence, start/length, reverse, pitch, filters, Drum Synth effects (distortion, echoes),
// drive, normalize or gain, gate (cut after the effects, as a gated reverb is), fades
function claudeEditAudio(buf, rate, e) {
  const num = (v, lo, hi, name) => {
    if (v == null) return null;
    if (typeof v !== 'number' || !isFinite(v) || v < lo || v > hi) throw new Error(`${name}: a number from ${lo} to ${hi}`);
    return v;
  };
  let x = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let k = 0; k < d.length; k++) x[k] += d[k] / buf.numberOfChannels;
  }
  // Leading silence (below -40 dB of the peak) goes, so the hit starts at once
  if (e.trim_silence !== false) {
    let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
    const th = peak * 0.01; let k = 0;
    while (k < x.length && Math.abs(x[k]) < th) k++;
    x = x.slice(Math.max(0, k - Math.round(rate * 0.001)));
  }
  const start = num(e.start_ms, 0, 60000, 'start_ms'), len = num(e.length_ms, 1, 60000, 'length_ms');
  if (start) x = x.slice(Math.round(rate * start / 1000));
  if (len) x = x.slice(0, Math.round(rate * len / 1000));
  if (e.reverse) x.reverse();
  // Pitch, as a sampler does it: higher is shorter
  const st = num(e.pitch, -24, 24, 'pitch');
  if (st) {
    const r = Math.pow(2, st / 12), n = Math.max(1, Math.floor(x.length / r)), y = new Float32Array(n);
    for (let k = 0; k < n; k++) { const t = k * r, a = Math.floor(t), f = t - a; y[k] = (x[a] || 0) * (1 - f) + (x[a + 1] || 0) * f; }
    x = y;
  }
  const hp = num(e.highpass_hz, 20, 11000, 'highpass_hz'), lp = num(e.lowpass_hz, 100, 11000, 'lowpass_hz');
  if (hp) { const f = dsBiquad('high pass', hp, 0.7, rate); for (let k = 0; k < x.length; k++) x[k] = f(x[k]); }
  if (lp) { const f = dsBiquad('low pass', lp, 0.7, rate); for (let k = 0; k < x.length; k++) x[k] = f(x[k]); }
  const fx = {
    distortion: e.distortion || 'off', distortionAmount: num(e.distortion_amount, 0, 100, 'distortion_amount') ?? 50,
    echoes: num(e.echoes, 0, 8, 'echoes') ?? 0, echoDelay: num(e.echo_delay_ms, 5, 300, 'echo_delay_ms') ?? 60,
    echoFade: num(e.echo_fade, 0, 95, 'echo_fade') ?? 50,
  };
  if (!['off', 'hard clip', 'fold', 'crush'].includes(fx.distortion)) throw new Error('distortion: off, hard clip, fold or crush');
  if (fx.echoes > 0) {   // room for the echoes to ring
    const y = new Float32Array(x.length + fx.echoes * Math.round(rate * fx.echoDelay / 1000)); y.set(x); x = y;
  }
  dsEffects(x, fx, rate);
  const drive = num(e.drive, 0, 100, 'drive');
  if (drive) { const k = 1 + drive / 100 * 9; for (let j = 0; j < x.length; j++) x[j] = Math.tanh(k * x[j]) / Math.tanh(k); }
  let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
  const gain = num(e.gain_db, -24, 12, 'gain_db');
  const g = e.normalize === false ? Math.pow(10, (gain || 0) / 20) : (peak ? 0.95 / peak : 1) * Math.pow(10, Math.min(0, gain || 0) / 20);
  for (let j = 0; j < x.length; j++) x[j] = Math.max(-1, Math.min(1, x[j] * g));
  const gate = num(e.gate_ms, 5, 60000, 'gate_ms');
  if (gate && x.length > Math.round(rate * gate / 1000)) x = claudeFadeOut(x.slice(0, Math.round(rate * gate / 1000)), rate, 8);
  const fi = num(e.fade_in_ms, 0, 5000, 'fade_in_ms'), fo = num(e.fade_out_ms, 0, 5000, 'fade_out_ms');
  if (fi) { const n = Math.min(x.length, Math.round(rate * fi / 1000)); for (let k = 0; k < n; k++) x[k] *= k / n; }
  if (fo) claudeFadeOut(x, rate, fo);
  else if (start || len) claudeFadeOut(x, rate, 5);   // a cut end clicks without one
  return x;
}

// ─── Connection ──────────────────────────────────────────────────────────────

function claudeShow() {
  const b = document.getElementById('claude_link');
  if (!b) return;
  b.classList.toggle('loop_active', claudeOn);
  b.classList.toggle('claude-connected', claudeConnected);
  b.value = !claudeOn ? 'MCP Off' : claudeConnected ? 'MCP On' : 'MCP…';
  claudeTipStatus();
}

// ─── The button's hover card: what the link is, its state, how to set it up ──

const CLAUDE_TIP_DELAY_MS = 350;
let claudeTipTimer = null;

function claudeTipStatus() {
  const st = document.querySelector('#mcp_tip .mcp-tip-status');
  if (!st) return;
  const [cls, text] = !claudeOn ? ['off', 'Off. Click the button to turn the link on.']
    : claudeConnected ? ['on', 'Connected. Your AI assistant can make beats here now.']
    : location.protocol === 'file:'
      ? ['wait', 'Waiting… This copy is opened from a file, which the luma-beats helper doesn\'t let in unless allowed: ' +
          'open LumaTools from luma.tools or a local web server, or turn on "Allow LumaTools opened from a file" in its settings.']
      : ['wait', `Waiting for the luma-beats server on port ${CLAUDE_PORT}. Start your AI app (or reconnect its luma-beats server).`];
  st.className = 'mcp-tip-status mcp-tip-' + cls;
  st.textContent = text;
}

function claudeTipInit(b) {
  const tip = document.createElement('div');
  tip.id = 'mcp_tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  tip.innerHTML = `
    <div class="mcp-tip-title">MCP link: make beats with an AI assistant</div>
    <div class="mcp-tip-status"></div>
    <p>Lets an AI assistant write patterns and chains, make drum sounds with the Drum Synth, and play them
      here. Ask in words: "an electro beat at 120 with a tom fill", "a Miami freestyle chain",
      "a dirtier kick".</p>
    <p>It works with the Claude desktop app, Claude Code, and other apps that run local MCP servers. They talk
      to LumaTools through <b>luma-beats</b>, a small helper on this computer that your AI app starts by itself.</p>
    <div class="mcp-tip-head">How to use it</div>
    <ol>
      <li>Once: install the helper. Claude desktop app: the <b>LumaTools Beats</b> extension. Claude Code:
        <code>claude mcp add --scope user luma-beats -- npx -y luma-beats-mcp@latest</code> (from npm). Downloads and steps: <b>Make beats with AI</b>
        at the bottom of this page.</li>
      <li>Click this button so it reads <b>MCP On</b>. It turns green when your AI app connects, and it stays on
        next time.</li>
      <li>Ask your AI app for a beat.</li>
    </ol>
    <div class="mcp-tip-head">Your work is safe</div>
    <ul>
      <li>New patterns go into empty slots unless you ask it to replace one.</li>
      <li>Undo takes back its changes, and it can save a backup of your kit and patterns first.</li>
      <li>Only the helper on this computer can link, and only one LumaTools tab at a time.</li>
    </ul>`;
  document.body.appendChild(tip);
  b.setAttribute('aria-describedby', 'mcp_tip');
  const place = () => {
    const r = b.getBoundingClientRect(), w = tip.offsetWidth;
    tip.style.top = (r.bottom + window.scrollY + 8) + 'px';
    tip.style.left = Math.max(8, Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - w - 8)) + 'px';
  };
  const show = () => { claudeTipStatus(); tip.hidden = false; place(); };
  const hide = () => { clearTimeout(claudeTipTimer); tip.hidden = true; };
  b.addEventListener('mouseenter', () => { clearTimeout(claudeTipTimer); claudeTipTimer = setTimeout(show, CLAUDE_TIP_DELAY_MS); });
  b.addEventListener('mouseleave', hide);
  b.addEventListener('focus', show);
  b.addEventListener('blur', hide);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
  claudeTipStatus();
}

function claudeConnect() {
  clearTimeout(claudeTimer);
  if (!claudeOn || claudeWs) return;
  let ws;
  try { ws = new WebSocket(`ws://127.0.0.1:${CLAUDE_PORT}`); } catch (e) { claudeTimer = setTimeout(claudeConnect, CLAUDE_RETRY_MS); return; }
  claudeWs = ws;
  ws.onopen = () => {
    claudeConnected = true; claudeShow();
    ws.send(JSON.stringify({ hello: { app: 'LumaTools', mode: current_mode } }));
  };
  ws.onmessage = async (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
    // Another LumaTools tab took the link: this one stops (and doesn't try again until clicked)
    if (msg.replaced) { claudeOn = false; claudeWs = null; claudeConnected = false; clearTimeout(claudeTimer); claudeShow(); return; }
    const { id, method, params } = msg;
    const fn = Object.prototype.hasOwnProperty.call(claudeMethods, method) ? claudeMethods[method] : null;
    let reply;
    try {
      if (!fn) throw new Error(`unknown request "${method}"`);
      reply = { id, ok: true, result: await fn(params || {}) };
    } catch (e) {
      reply = { id, ok: false, error: e.message || String(e) };
    }
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(reply));
  };
  ws.onclose = () => {
    if (claudeWs === ws) claudeWs = null;
    claudeConnected = false; claudeShow();
    if (claudeOn) claudeTimer = setTimeout(claudeConnect, CLAUDE_RETRY_MS);
  };
  ws.onerror = () => { /* onclose follows */ };
}

function claudeSetOn(on) {
  claudeOn = !!on;
  try { localStorage.setItem('claudeLink', claudeOn ? '1' : ''); } catch (e) { /* private mode */ }
  if (claudeOn) { if (typeof audio_init === 'function') audio_init(); claudeConnect(); }
  else { clearTimeout(claudeTimer); if (claudeWs) { const ws = claudeWs; claudeWs = null; ws.close(); } claudeConnected = false; }
  claudeShow();
}

function claudeInit() {
  const b = document.getElementById('claude_link');
  if (!b) return;
  b.onclick = () => claudeSetOn(!claudeOn);
  claudeTipInit(b);
  let on = false;
  try { on = !!localStorage.getItem('claudeLink'); } catch (e) { /* private mode */ }
  claudeOn = on; claudeShow();
  if (on) claudeConnect();
}
