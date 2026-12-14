// luma_midisync.js — the Pattern Editor following MIDI clock, Start, Stop and Continue.
//
// The Sync menu beside BPM picks where the tempo comes from: "Internal sync" (the BPM slider and the
// sequencer's own timer, as before) or a MIDI input. With an input:
// - MIDI clock (F8, 24 per quarter note) drives the steps: every 6 clocks is one 1/16 step, so the
//   pattern follows the other device's tempo, and the BPM label shows that tempo.
// - Start (FA) plays from step 1 (the pattern in the grid, or the chain that played last);
//   Stop (FC) stops; Continue (FB) plays on from where it stopped, or from a Song Position
//   Pointer (F2), which counts 1/16 steps.
// - Play (or Space) also works: it joins the clock at the step the song is on, and waits if
//   no clock comes.
// Each step is heard SYNC_DELAY after its clock arrives, so the timing is steady.

const SYNC_CLOCKS_PER_STEP = 6;     // 24 PPQN ÷ 4 steps per quarter note
const SYNC_DELAY = 0.03;            // s from a clock's arrival to its step being heard
const SYNC_STORE_KEY = 'seqSyncInput';

let syncInput = null;               // the MIDIInput followed, or null for Internal sync
let syncWanted = '';                // its name (kept, so it's found again when it's plugged in)
let syncClock = 0;                  // clocks since Start (or the Song Position)
let syncRunning = false;            // the other device's transport: after Start/Continue, before Stop
let syncLastTs = 0;                 // when the last clock came (performance.now ms)
let syncDt = 0;                     // smoothed time between clocks, ms
let syncOff = null;                 // audio clock − performance clock, s (smoothed)
let syncChain = 0;                  // the chain to play again on Start/Continue (0: the pattern)
let syncLabelAt = 0;

// ─── For the sequencer ───────────────────────────────────────────────────────

function syncExternal() { return !!syncWanted; }

// The step length the incoming clock gives, or null (Internal sync, or no clock yet)
function syncStepSec() {
  if (!syncExternal() || !syncDt || performance.now() - syncLastTs > 1000) return null;
  return syncDt * SYNC_CLOCKS_PER_STEP / 1000;
}
function syncBpm() { const s = syncStepSec(); return s ? 60 / (s * 4) : null; }

// seqStartPlay calls this instead of starting its timer: the clock moves the steps.
// Joining a running clock: the step the song is on next, so the pattern stays in time with it.
function syncPlayStarted() {
  seqPlayStep = Math.ceil(syncClock / SYNC_CLOCKS_PER_STEP) % Math.max(1, seqNS);
  if (!syncLastTs || performance.now() - syncLastTs > 500)
    seqShowStatus(`Waiting for MIDI clock from ${syncWanted}${syncInput ? '' : ' (not connected)'}`);
}

// ─── Incoming messages ───────────────────────────────────────────────────────

function syncAudioTime(tsMs) {
  const off = actx.currentTime - performance.now() / 1000;
  // currentTime moves in 128-sample blocks: smoothing the offset takes that jitter out
  syncOff = syncOff == null || Math.abs(off - syncOff) > 0.05 ? off : syncOff + (off - syncOff) * 0.05;
  return Math.max(tsMs / 1000 + syncOff + SYNC_DELAY, actx.currentTime + 0.005);
}

function syncOnMessage(e) {
  const d = e.data; if (!d || !d.length) return;
  const ts = e.timeStamp || performance.now();
  switch (d[0]) {
    case 0xF8: syncOnClock(ts); break;
    case 0xFA: syncClock = 0; syncRunning = true; syncStart(true); break;
    case 0xFB: syncRunning = true; syncStart(false); break;
    case 0xFC: syncRunning = false; syncStop(); break;
    case 0xF2: if (d.length >= 3) syncClock = ((d[2] << 7) | d[1]) * SYNC_CLOCKS_PER_STEP; break;
  }
}

function syncOnClock(ts) {
  const dt = ts - syncLastTs;
  if (syncLastTs && dt > 0 && dt < 250) {
    // a jump of more than a third is a new tempo: take it at once; else smooth
    syncDt = !syncDt || Math.abs(dt - syncDt) > syncDt / 3 ? dt : syncDt + (dt - syncDt) * 0.1;
  }
  syncLastTs = ts;
  if (typeof actx !== 'undefined' && actx && seqPlaying && actx.state === 'running' &&
      syncClock % SYNC_CLOCKS_PER_STEP === 0) {
    seqSched(syncAudioTime(ts));
  }
  syncClock++;
  if (ts - syncLabelAt > 250) { syncLabelAt = ts; syncShowTempo(); }
}

// Start: from step 1; Continue: from where the clock is
function syncStart(fromTop) {
  if (typeof seqStartPlay !== 'function') return;
  if (typeof audio_init === 'function') audio_init();
  if (typeof actx !== 'undefined' && actx && actx.state !== 'running') actx.resume().catch(() => {});
  const chain = seqChainMode ? seqPlayingChain : syncChain;
  if (fromTop || !seqPlaying) {
    if (chain > 0 && seqCurrentRam && seqGetChainLinks(seqCurrentRam, chain).length) {
      if (fromTop || !seqChainMode) { seqSelectedChain = chain; seqStartChainPlay(); }
    } else if (!seqPlaying) {
      seqStartPlay();
    }
  }
  seqPlayStep = fromTop ? 0 : Math.ceil(syncClock / SYNC_CLOCKS_PER_STEP) % Math.max(1, seqNS);
  if (fromTop && seqChainMode) seqChainLinkIdx = 0;
}

function syncStop() {
  if (!seqPlaying && !seqChainMode) return;
  syncChain = seqChainMode ? seqPlayingChain : 0;
  if (seqChainMode) seqStopChainPlay(); else seqStopPlay();
}

// ─── The Sync menu ───────────────────────────────────────────────────────────

function syncShowTempo() {
  const sl = document.getElementById('seqBpmIn'), lbl = document.getElementById('seqBpmLbl');
  const ext = syncExternal();
  if (sl) { sl.disabled = ext; sl.title = ext ? 'The tempo comes from MIDI clock (Sync)' : ''; }
  if (!lbl) return;
  const bpm = syncBpm();
  lbl.textContent = !ext ? String(seqBpm) : bpm ? bpm.toFixed(1) : '--';
  lbl.classList.toggle('seq-bpm-ext', ext);
}

// Follow the input with this name ('' for Internal sync)
function syncUse(name) {
  if (syncInput) { syncInput.removeEventListener('midimessage', syncOnMessage); syncInput = null; }
  syncWanted = name || '';
  syncDt = 0; syncLastTs = 0; syncClock = 0; syncRunning = false; syncOff = null;
  if (syncWanted && typeof midiAccess !== 'undefined' && midiAccess) {
    midiAccess.inputs.forEach((port) => { if (!syncInput && port.name === syncWanted && port.state !== 'disconnected') syncInput = port; });
    if (syncInput) syncInput.addEventListener('midimessage', syncOnMessage);
  }
  syncShowTempo();
}

// The menu: Internal sync, then every MIDI input (a saved one that isn't plugged in stays listed)
function syncRefreshInputs() {
  const sel = document.getElementById('seqSyncSel');
  if (!sel) return;
  const names = [];
  if (typeof midiAccess !== 'undefined' && midiAccess)
    midiAccess.inputs.forEach((port) => { if (port.state !== 'disconnected' && !names.includes(port.name)) names.push(port.name); });
  sel.innerHTML = '';
  sel.options.add(new Option('Internal sync', ''));
  for (const n of names) sel.options.add(new Option(n, n));
  if (syncWanted && !names.includes(syncWanted)) sel.options.add(new Option(syncWanted + ' (not connected)', syncWanted));
  sel.value = syncWanted;
  // The port may have come or gone: follow it again
  const live = names.includes(syncWanted);
  if (syncWanted && (!syncInput || !live || syncInput.state === 'disconnected')) syncUse(syncWanted);
}

function syncInit() {
  const sel = document.getElementById('seqSyncSel');
  if (!sel) return;
  try { syncWanted = localStorage.getItem(SYNC_STORE_KEY) || ''; } catch (e) { /* private mode */ }
  sel.addEventListener('change', () => {
    // Changing where the tempo comes from stops what's playing
    if (seqChainMode) seqStopChainPlay(); else if (seqPlaying) seqStopPlay();
    try { localStorage.setItem(SYNC_STORE_KEY, sel.value); } catch (e) { /* private mode */ }
    // a click: the browser lets sound start, so MIDI Start can play
    if (typeof audio_init === 'function') audio_init();
    if (typeof actx !== 'undefined' && actx && actx.state !== 'running') actx.resume().catch(() => {});
    syncUse(sel.value);
    seqShowStatus(sel.value ? `Sync: MIDI clock, Start and Stop from ${sel.value}` : 'Sync: internal (BPM slider)');
  });
  syncRefreshInputs();
  syncUse(syncWanted);
  // the label shows "--" when the clock stops
  setInterval(() => { if (syncExternal()) syncShowTempo(); }, 1000);
}
