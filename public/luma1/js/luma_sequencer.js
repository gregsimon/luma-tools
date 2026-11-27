// luma_sequencer.js — LM-1 Step Sequencer for luma.tools
// Integrates with luma_core.js (actx, bank[]), luma_audio.js (createAudioBufferFromBytes),
// luma_midi.js (writeRAMToDevice, ram_dump).

// Key-to-voice mapping
const SEQ_VKEYS=['q','w','e','r','t','y','u','i','o','p','[',']'];
const SEQ_VKEY_MAP={q:0,w:1,e:2,r:3,t:4,y:5,u:6,i:7,o:8,p:9,'[':10,']':11};

// ─── CONSTANTS ────────────────────────────────────────────────────────────────

const SEQ_NV = 12;           // number of voice rows
const SEQ_OFF = 0, SEQ_SOFT = 1, SEQ_LOUD = 2, SEQ_OPEN = 3;
const SEQ_AUTO_CORR = 12;    // LM-1 1/16th = 12 hardware ticks

// Voice row → bank[] slot mapping + playback rate
// Tom Hi/Lo and Conga Hi/Lo share one sample but play at different pitches
const SEQ_VOICE_BANK = [0,1,2,3,4,5, 6,   6,    7,   7,    8,  9];
const SEQ_VOICE_RATE = [1,1,1,1,1,1, 1.0, 0.72, 1.0, 0.72, 1,  1];

const SEQ_VLBL  = ['BAS','SNR','HH ','CLP','CBS','TMB','T.HI','T.LO','C.HI','C.LO','CWB','RS '];
const SEQ_VNAME = ['Bass','Snare','Hi-Hat','Claps','Cabasa','Tamb',
                   'Tom Hi','Tom Lo','Conga Hi','Conga Lo','Cowbell','Rimshot'];
const SEQ_BIN      = [0,0,0,1,0,0,1,1,1,1,1,1]; // binary (on/off) voices
const SEQ_HAS_OPEN = [0,0,1,0,0,0,0,0,0,0,0,0]; // voices with open state

const SEQ_CHAIN_BASE = 0x148; // A148h - A000h
const SEQ_TABLE_OFF  = 0x07E;
const SEQ_RAM_BASE   = 0xA000;
const SEQ_HEAP_BASE  = 0xA468;

const SEQ_SHUFFLE_PCT = [50,54,58,62,66,70]; // LM-1 ADJ SHFL LEDs
// LM-1 shuffle (manual: AUTO-CORRECT → Shuffle Settings). With AUTO CORR at 16, the odd-numbered
// 1/16 notes get X% of each 1/8 note, i.e. every second 1/16 is late by (X−50)% of a 1/8 note.
// With AUTO CORR at 8, the same applies to the 1/8 notes as a share of each 1/4 note.
// In ticks (12 per 1/16): 16 → 54%..70% = 1..5 ticks; 8 → 54%..70% = 2..10 ticks.
const SEQ_SHUFFLE_RES = [16, 8];
// Ratchet: repeats within one step. A step is 12 ticks, so only counts that divide 12 are exact.
const SEQ_RATCHETS = [1, 2, 3, 4, 6, 12];
const SEQ_MAX_NUDGE = 5;     // micro-offset range in ticks (±5/12 of a step)
const SEQ_HH_CODE = [0,1,2,3]; // SEQ value → D-register hi-hat bits (soft=1, loud=2, open=3; ROM 924F/9295)

// ─── STATE ───────────────────────────────────────────────────────────────────

let seqNS     = 16;           // pattern length in steps (1–32); steps beyond are inactive
let seqPitchMult = new Array(SEQ_NV).fill(1.0); // playback-rate factor, = 2^(seqTuneSt/12)
let seqTuneSt    = new Array(SEQ_NV).fill(0);   // per-voice tuning in semitones (±SEQ_TUNE_RANGE)
let seqVol       = new Array(SEQ_NV).fill(1.0); // per-voice volume 0..1.5 (editor playback only)
let seqVoiceBus  = new Array(SEQ_NV).fill(null); // per-voice GainNode → destination
let seqSynthOut  = null;                       // where the synth fallback of the current voice plays
const SEQ_TUNE_RANGE = 24;
let seqBpm    = 120;
let seqHhDecayMs = 250;  // HiHat decay ms (slider default)
let seqPlaying = false;
let seqPlayStep = 0;
let seqNextT   = 0;
let seqTimer   = null;
let seqSteps   = Array.from({length:SEQ_NV}, () => new Array(32).fill(0));
let seqShifts  = Array.from({length:SEQ_NV}, () => new Int8Array(32));
let seqRatchet = Array.from({length:SEQ_NV}, () => new Uint8Array(32).fill(1)); // repeats per hit
let seqActiveSlot  = -1;
let seqSlotBytes   = null; // the active slot's grid as loaded or written, to spot edits not yet written
let seqLoadedBytes = null; // the active slot's grid as loaded, to light the note under the grid once edited
let seqPlayingSlot = -1;
let seqQueuedSlot  = -1;
let seqChainMode      = false;
let seqSelectedChain  = -1;
let seqChainLinks     = [];
let seqChainLinkIdx   = 0;
let seqPlayingChain   = -1;   // the chain playing (it can be another than the one picked)
let seqChainNextIdx   = -1;   // the link to play next, when the one playing was deleted (else the one after)
let seqChainEditing   = false; // its links open under the Chains row
let seqChainSel       = -1;    // the link clicked while editing (Delete removes it)
let seqCurrentRam     = null; // Uint8Array copy of the current RAM
let seqEmuEnabled     = true;  // Luma-Sim: play voices through the hardware emulation (on to start)
let seqEmuKnob        = 0.49;  // Luma-Sim pitch knob 0..1 (0.49 = noon)
let seqEmuCache       = {};    // bank slot → {data, rate, knob, buf}; rendering is slow, so reuse
let seqHoverCell      = null; // {v,s} of the step under the mouse (target for ←/→ nudge)
let seqPaint          = null; // drag-painting along a row: {v, val, last}
let seqLenAdjust      = 0;    // ticks beyond seqNS*12 (−6..+5) for patterns that aren't whole steps
let seqExtraE         = new Map(); // abs tick → E-register bit 7 (meaning unknown; kept as found)
let seqLongPattern    = null; // {slot, steps} when the loaded pattern is longer than 32 steps
let seqRamSource      = '';   // shown next to the pattern count, e.g. the default bank's name
// Pattern bank used until RAM is read from the Luma-1 or loaded from a file: data/default_ram.js
// (Joe's card RAMBANKS/00/RAM_IMAGE_0F27.bin, "Pseudo-Factory Patts")
let seqRowShuffle     = Array.from({length:SEQ_NV}, () => ({res:16, pct:50})); // per instrument

// ─── AUDIO ───────────────────────────────────────────────────────────────────

// Pre-decode bank samples into AudioBuffers for zero-latency playback
// We create one buffer per voice row (Tom Hi/Lo at different rates)
let seqVoiceBuffers = new Array(SEQ_NV).fill(null);

// Pre-cache decoded AudioBuffers for each voice row from luma.tools bank[]
// Called by seqOnTabShown() and before first play so we always have fresh buffers.
function seqRefreshVoiceBuffers() {
  // actx lives in luma_core.js; if it hasn't been initialised yet (no user gesture)
  // just clear the cache — it will be rebuilt on the next play.
  seqVoiceBuffers = new Array(SEQ_NV).fill(null);
  if (typeof actx === 'undefined' || !actx) return;
  if (typeof bank === 'undefined' || !bank) return;

  for (let v = 0; v < SEQ_NV; v++) {
    const slot = SEQ_VOICE_BANK[v];
    const b = bank[slot];
    if (!b || !b.sampleData || b.sampleData.length === 0) continue;
    try {
      // createAudioBufferFromBytes is from luma_audio.js — decodes uLaw to float32 AudioBuffer
      const sampleRate = b.sample_rate || 12000;
      // The hi-hat loops as the Luma-1 loops it: through its whole size class (see luma_hihat.js)
      const data = (slot === DRUM_HIHAT && typeof hhHardwareLoopBytes === 'function') ? hhHardwareLoopBytes(b.sampleData) : b.sampleData;
      const buf = seqEmuEnabled ? seqEmulatedBuffer(slot, data, sampleRate)
                                : createAudioBufferFromBytes(data, sampleRate);
      if (buf) seqVoiceBuffers[v] = { buf, rate: SEQ_VOICE_RATE[v] };
    } catch (e) {
      // slot not loaded yet — synthesis fallback will be used
    }
  }
}

// Ticks the row's LM-1 shuffle adds to step s (0 for steps it doesn't move)
function seqShuffleTicks(v, s) { return seqShuffleTicksFor(seqRowShuffle[v], s); }
function seqShuffleTicksFor(sh, s) {
  const {res,pct}=sh;
  if(pct<=50) return 0;
  if(res===16) return s%2===1 ? Math.round((pct-50)/100*2*SEQ_AUTO_CORR) : 0;
  return s%4===2 ? Math.round((pct-50)/100*4*SEQ_AUTO_CORR) : 0;
}
// Where a hit actually plays, in ticks from its grid step: row shuffle + micro offset
function seqHitOffset(v, s) {
  return seqShuffleTicks(v,s)+((seqShifts[v]&&seqShifts[v][s])||0);
}
// Tick offsets (from the grid step) of every repeat of a hit: the burst starts where the hit
// plays (shuffle + micro offset) and spreads its repeats evenly over one step.
function seqHitTimes(v, s) {
  const off=seqHitOffset(v,s), k=seqRatchet[v][s]||1, d=SEQ_AUTO_CORR/k;
  return Array.from({length:k},(_,j)=>off+j*d);
}

function seqShuffleLabel(sh) {
  return sh.pct<=50 ? '50%' : `${sh.res} · ${sh.pct}%`;
}

// Luma-Sim render of one bank slot (luma_audio.js), cached until the sample, rate or knob changes.
// Tom/Conga Hi and Lo share a slot, so they share one render.
function seqEmulatedBuffer(slot, data, rate) {
  const c=seqEmuCache[slot];
  if(c&&c.data===data&&c.rate===rate&&c.knob===seqEmuKnob) return c.buf;
  const buf=createEmulatedAudioBufferFromBytes(data, rate, seqEmuKnob);
  seqEmuCache[slot]={data,rate,knob:seqEmuKnob,buf};
  return buf;
}

function seqUpdateEmuLabel() {
  const lbl=document.getElementById('seqEmuPitchVal');
  if(!lbl) return;
  const st=knobToNoonSemitones(seqEmuKnob);
  lbl.textContent=`${(seqEmuKnob*100).toFixed(0)}% · ${st>=0?'+':''}${st.toFixed(1)} st`;
}

// Each voice plays through its own gain node, so its volume can change while a pattern plays
function seqVoiceOut(v) {
  let g=seqVoiceBus[v];
  if(!g||g.context!==actx){
    g=actx.createGain(); g.gain.value=seqVol[v]; g.connect(actx.destination);
    seqVoiceBus[v]=g;
  }
  return g;
}

// Play one voice hit.  Uses the pre-cached AudioBuffer if available; falls back to synthesis.
// The hi-hat as the Sample Editor and the Luma-1 play it (luma_hihat.js): the sample loops, and
// a hit opens an envelope over it — starting where Random Start says, a fast attack, then the
// decay to −43 dB at HH Decay (twice that open). There is one hi-hat VCA, so a hit cuts off the last.
let seqHhLast = null; // {src, gain} of the hit still sounding
function seqPlayHihat(vb, val, when) {
  const buf = vb.buf, decayMs = val === SEQ_OPEN ? seqHhDecayMs*2 : seqHhDecayMs;
  const attack = (typeof HH_ATTACK_MS !== 'undefined' ? HH_ATTACK_MS : 1)/1000;
  const random = typeof hhSettings !== 'undefined' && hhSettings.randomStart;
  if (seqHhLast) {
    const g = seqHhLast.gain.gain;
    g.cancelScheduledValues(when); g.setTargetAtTime(0, when, 0.002);
    try { seqHhLast.src.stop(when + 0.02); } catch(e) {}
  }
  const src = actx.createBufferSource();
  src.buffer = buf; src.loop = true;
  src.playbackRate.value = vb.rate * seqPitchMult[2];
  const gain = actx.createGain();
  const amp = val === SEQ_SOFT ? 0.55 : 1.0;
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(amp, when + attack);
  gain.gain.setTargetAtTime(0, when + attack, decayMs/5000);
  src.connect(gain);
  gain.connect(seqVoiceOut(2));
  src.start(when, random ? Math.random()*buf.duration : 0);
  src.stop(when + attack + decayMs*1.6/1000);
  seqHhLast = {src, gain};
}

function seqPlayVoice(v, val, when) {
  // actx is owned by luma.tools — ensure it's running
  if (typeof actx === 'undefined' || !actx) return;
  if (actx.state === 'suspended') actx.resume();

  const vb = seqVoiceBuffers[v];
  if (vb && vb.buf && v === 2) { seqPlayHihat(vb, val, when); return; }
  if (vb && vb.buf) {
    const src = actx.createBufferSource();
    src.buffer = vb.buf;
    src.playbackRate.value = vb.rate * seqPitchMult[v];
    const gain = actx.createGain();
    const baseAmp = (val === SEQ_SOFT) ? 0.55 : 1.0;
    gain.gain.value = baseAmp;
    src.connect(gain);
    gain.connect(seqVoiceOut(v));
    src.start(when);
  } else {
    // No sample loaded in this Voice Bank slot — use WebAudio synthesis
    seqSynthVoice(v, val, when);
  }
}

// WebAudio synthesis fallback (used when a Voice Bank slot has no sample loaded)
function seqSynthOsc(freq, type, when, dur, amp, glide) {
  if (typeof actx === 'undefined' || !actx) return;
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type; o.frequency.value = freq;
  if (glide) o.frequency.exponentialRampToValueAtTime(glide, when + dur);
  g.gain.setValueAtTime(amp, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + dur);
  o.connect(g); g.connect(seqSynthOut||actx.destination);
  o.start(when); o.stop(when + dur + 0.01);
}
function seqSynthNz(when, dur, amp, hp, decay) {
  if (typeof actx === 'undefined' || !actx) return;
  const buf = actx.createBuffer(1, actx.sampleRate * dur, actx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = actx.createBufferSource(); src.buffer = buf;
  const filt = actx.createBiquadFilter(); filt.type = 'highpass'; filt.frequency.value = hp || 2000;
  const g = actx.createGain();
  g.gain.setValueAtTime(amp, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + (decay || dur));
  src.connect(filt); filt.connect(g); g.connect(seqSynthOut||actx.destination);
  src.start(when);
}
function seqSynthVoice(v, val, when) {
  seqSynthOut=seqVoiceOut(v);
  const a = val === SEQ_LOUD ? 1.0 : 0.55;
  switch (v) {
    case  0: seqSynthOsc(90*seqPitchMult[0],'sine',when,.4,a,42*seqPitchMult[0]); seqSynthNz(when,.04,a*.2,200,.5); break;
    case  1: seqSynthNz(when,.14,a*.7,1200,1); seqSynthOsc(200,'sine',when,.06,a*.3); break;
    case  2: {
      // HiHat: exponential decay baked into PCM samples — no AudioParam scheduling.
      const decaySec = val===SEQ_OPEN ? (seqHhDecayMs*2)/1000 : seqHhDecayMs/1000;
      const amp = val===SEQ_SOFT ? 0.28 : 0.50;
      const sr = actx.sampleRate;
      const nSamples = Math.ceil(sr * decaySec);
      const nb = actx.createBuffer(1, nSamples, sr);
      const nd = nb.getChannelData(0);
      const tau = nSamples / 6;
      let prev = 0;
      for(let i=0;i<nSamples;i++){
        const raw = Math.random()*2-1;
        prev = raw - 0.85*prev;
        nd[i] = prev * amp * Math.exp(-i/tau);
      }
      const nsrc=actx.createBufferSource(); nsrc.buffer=nb;
      nsrc.connect(seqSynthOut||actx.destination);
      nsrc.start(when);
      break;
    }
        case  3: for(let i=0;i<3;i++) seqSynthNz(when+i*.009,.07,.5,1400,1.5); break;
    case  4: seqSynthNz(when,.04,a*.5,3500); break;
    case  5: seqSynthNz(when,.09,a*.5,4500); seqSynthOsc(2200,'sine',when,.03,a*.12); break;
    case  6: seqSynthOsc(115*seqPitchMult[6],'sine',when,.28,a,50*seqPitchMult[6]); break;  // Tom Hi
    case  7: seqSynthOsc(78*seqPitchMult[7],'sine',when,.30,a,35*seqPitchMult[7]); break;   // Tom Lo
    case  8: seqSynthOsc(220*seqPitchMult[8],'sine',when,.18,a,90*seqPitchMult[8]); break;  // Conga Hi
    case  9: seqSynthOsc(140*seqPitchMult[9],'sine',when,.20,a,65*seqPitchMult[9]); break;  // Conga Lo
    case 10: seqSynthOsc(562*seqPitchMult[10],'square',when,.35,a); seqSynthOsc(845*seqPitchMult[10],'square',when,.35,a*.7); break;
    case 11: seqSynthNz(when,.045,.7,1100,2); seqSynthOsc(280,'sine',when,.03,.4); break; // Rimshot
  }
}

// ─── SEQUENCER SCHEDULER ──────────────────────────────────────────────────────

// Look-ahead scheduler: a short timer schedules every step that starts within SEQ_LOOKAHEAD of the
// audio clock, at its exact audio time. Each step's length is read from seqBpm when it is scheduled,
// so moving the BPM slider while playing changes the speed from the next step on.
// With MIDI sync (luma_midisync.js) there's no timer: each incoming step's worth of clocks calls seqSched,
// and the step length comes from the clock's tempo.
const SEQ_TIMER_MS = 25, SEQ_LOOKAHEAD = 0.1;
function seqStepSec(){
  const ext = typeof syncStepSec === 'function' ? syncStepSec() : null;
  return ext || 60/seqBpm/4;
}
function seqTick(){
  if(!seqPlaying || typeof actx==='undefined' || !actx) return;
  if(seqNextT < actx.currentTime) seqNextT = actx.currentTime + 0.01;   // fell behind (tab in background): resync
  while(seqPlaying && seqNextT < actx.currentTime + SEQ_LOOKAHEAD){
    const when = seqNextT;
    seqSched(when);
    seqNextT = when + seqStepSec();
  }
}

function seqSched(when){
  if(!seqPlaying || typeof actx==='undefined' || !actx) return;
  const s = seqPlayStep;
  const stepSec = seqStepSec(), tickSec = stepSec/SEQ_AUTO_CORR;
  // On-grid and late hits of this step
  for(let v=0;v<SEQ_NV;v++){
    const val=seqSteps[v][s]; if(val===SEQ_OFF) continue;
    for(const t of seqHitTimes(v,s)) if(t>=0) seqPlayVoice(v, val, when+t*tickSec);
  }
  // move the playhead when the step is heard, not when it is scheduled (up to 0.1 s earlier)
  const lead = Math.max(0, (when - actx.currentTime) * 1000);
  setTimeout(() => { if(seqPlaying) seqSetCur(s); }, lead);
  seqPlayStep=(seqPlayStep+1)%seqNS;
  if(seqPlayStep===0){
    if(seqChainMode&&seqChainLinks.length>0&&seqCurrentRam){
      seqLoadSlotAtBoundary(seqChainAdvance());
      seqUpdateChainProgress();
    } else if(seqQueuedSlot>=0&&seqCurrentRam){
      const slot=seqQueuedSlot;seqQueuedSlot=-1;
      seqLoadSlotAtBoundary(slot);
    }
  }
  // Early hits of the next step fall inside this step — schedule them now
  // (after any boundary load, so they come from the pattern that will play next)
  const n = seqPlayStep;
  for(let v=0;v<SEQ_NV;v++){
    const val=seqSteps[v][n]; if(val===SEQ_OFF) continue;
    for(const t of seqHitTimes(v,n)) if(t<0) seqPlayVoice(v, val, when+stepSec+t*tickSec);
  }
}

// A Play button: ▶ Play, or ■ Stop while it plays (the icon is drawn in CSS from seq-play-on)
function seqShowPlaying(btn, on) {
  if(!btn) return;
  btn.classList.toggle('seq-play-on',on);
  const lbl=btn.querySelector('.seq-play-lbl'); if(lbl) lbl.textContent=on?'Stop':'Play';
}

function seqSetCur(s) {
  document.querySelectorAll('.seq-st.seq-cur').forEach(e => e.classList.remove('seq-cur'));
  for (let v = 0; v < SEQ_NV; v++) {
    const el = document.getElementById('seqc_' + v + '_' + s);
    if (el) el.classList.add('seq-cur');
  }
  seqChainCursor(s);
}

// While a chain plays, a line on its playing link's picture where the grid is (the picture's
// columns are the pattern's steps, 32 at most)
function seqChainCursor(s) {
  const link=document.querySelector('#seqChLinks .seq-chain-link.playing');
  const cur=link?.querySelector('.seq-ch-cursor'); if(!cur) return;
  const ns=+link.dataset.ns||16;
  cur.style.left=(Math.min(s,ns-1)/ns*100)+'%';
}

function seqStartPlay() {
  if (typeof audio_init === 'function') audio_init();
  if (typeof actx === 'undefined' || !actx) return;
  seqRefreshVoiceBuffers();
  seqPlaying = true;
  seqPlayStep = 0;
  seqQueuedSlot = -1;
  seqPlayingSlot = seqActiveSlot;
  seqUpdatePickerStates();
  const btn = document.getElementById('seqPlayBtn');
  seqShowPlaying(btn, true);
  // Await context running before reading currentTime — Chrome auto-suspends after inactivity
  const doStart = () => {
    clearInterval(seqTimer);
    // MIDI sync: the incoming clock moves the steps (luma_midisync.js)
    if (typeof syncExternal === 'function' && syncExternal()) { if (seqPlaying) syncPlayStarted(); return; }
    seqNextT = actx.currentTime + 0.05;
    clearInterval(seqTimer);
    seqTimer = setInterval(seqTick, SEQ_TIMER_MS);
    seqTick();
  };
  if (actx.state === 'running') {
    doStart();
  } else {
    actx.resume().then(doStart);
  }
}

function seqStopPlay() {
  seqPlaying = false;
  clearInterval(seqTimer);
  seqQueuedSlot = -1;
  seqPlayingSlot = -1;
  // existing sounds die naturally (max ~400ms)

  if (seqChainMode) {
    seqChainMode = false; seqChainLinks = []; seqChainLinkIdx = 0; seqChainNextIdx = -1; seqPlayingChain = -1;
    seqUpdateChainStates(); seqUpdateChainProgress();
    seqSetChainEditing(false); // Space or the grid's Play stopped the chain: its links close too
  }
  document.querySelectorAll('.seq-st.seq-cur').forEach(e => e.classList.remove('seq-cur'));
  const btn = document.getElementById('seqPlayBtn');
  seqShowPlaying(btn, false);
  seqUpdatePickerStates();
}

// ─── PATTERN ENCODING / DECODING ─────────────────────────────────────────────

// col = value of each voice (SEQ_OFF..SEQ_OPEN) at one tick
function seqBuildD(col) {
  const hv=SEQ_HH_CODE[col[2]]||0, ba=col[0], sn=col[1], cb=col[4];
  const cl=col[11]>0?1:0;
  const bv=ba?ba===SEQ_LOUD?2:1:0, sv=sn?sn===SEQ_LOUD?2:1:0, cv=cb?cb===SEQ_LOUD?2:1:0;
  const bsc=bv+sv*3+cv*9;
  if(!hv&&!cl&&!bsc) return 0;
  return(cl?0x80:0)|(hv<<5)|bsc;
}

function seqBuildE(col) {
  const cl=col[3]>0?1:0, cw=col[10]>0?1:0, tm=col[5];
  const tomHi=col[6]>0, tomLo=col[7]>0;
  const cgaHi=col[8]>0, cgaLo=col[9]>0;
  const tv=tomHi?2:tomLo?1:0, cv=cgaHi?2:cgaLo?1:0;
  const bv=tm?tm===SEQ_LOUD?2:1:0;
  const tct=tv+cv*3+bv*9;
  if(!cl&&!cw&&!tct) return 0;
  return(cl<<6)|(cw<<5)|tct;
}

// Each event fires its voices at the current tick, then advances delta+1 ticks.
// The LM-1 player (ROM 8D48-8D5C) steps 3 bytes when both flag bits are set and 2 otherwise, so
// there are no 1-byte events: a rest is written as delta|0x40 with an empty E byte.
// Hits are placed at step*12 + micro-offset; early hits on step 1 wrap to the pattern end.
function seqEncodePattern() {
  const total=seqNS*SEQ_AUTO_CORR+seqLenAdjust;
  const ticks=new Map(); // abs tick → column of voice values
  for(let v=0;v<SEQ_NV;v++) for(let s=0;s<seqNS;s++){
    const val=seqSteps[v][s]; if(val===SEQ_OFF) continue;
    for(const t of seqHitTimes(v,s)){
      const abs=((s*SEQ_AUTO_CORR+t)%total+total)%total;
      if(!ticks.has(abs)) ticks.set(abs,new Array(SEQ_NV).fill(SEQ_OFF));
      ticks.get(abs)[v]=val;
    }
  }
  for(const t of seqExtraE.keys()) if(t<total&&!ticks.has(t)) ticks.set(t,new Array(SEQ_NV).fill(SEQ_OFF));
  const active=[...ticks.keys()].sort((x,y)=>x-y).map(t=>{
    const col=ticks.get(t), e=seqBuildE(col)|(seqExtraE.get(t)||0);
    return{t,d:seqBuildD(col),e};
  }).filter(({t,d,e})=>t===0||d||e);
  if(!active.length||active[0].t>0) active.unshift({t:0,d:0,e:0}); // leading rest
  const evts=[];
  active.forEach(({t,d,e},K)=>{
    let gap=(K+1<active.length?active[K+1].t:total)-t;
    let delta=Math.min(gap,64)-1;
    const b0=delta|(e||!d?0x40:0)|(d?0x80:0);
    const bts=[b0]; if(e||!d)bts.push(e); if(d)bts.push(d);
    evts.push({bytes:bts,d,e,delta});
    gap-=delta+1;
    while(gap>0){delta=Math.min(gap,64)-1;evts.push({bytes:[delta|0x40,0],d:0,e:0,delta});gap-=delta+1;}
  });
  return evts;
}

function seqGetPatternBytes() {
  const evts=seqEncodePattern();
  const out=[];
  evts.forEach(ev=>ev.bytes.forEach(b=>out.push(b)));
  return new Uint8Array(out);
}

// The voices one event plays: set(voice, SEQ_SOFT | SEQ_LOUD | SEQ_OPEN) for each
function seqEventHits(ER, DR, set) {
  if(DR){
    const hf=(DR>>5)&3,cl=(DR>>7)&1,bsc=DR&0x1F;
    const bv=bsc%3,sv=Math.floor(bsc/3)%3,cv=Math.floor(bsc/9)%3;
    const hh=[SEQ_OFF,SEQ_SOFT,SEQ_LOUD,SEQ_OPEN][hf]??SEQ_OFF;   // ROM 924F/9295: 1 soft, 2 loud, 3 open
    if(bv) set(0,bv===2?SEQ_LOUD:SEQ_SOFT);
    if(sv) set(1,sv===2?SEQ_LOUD:SEQ_SOFT);
    if(hh) set(2,hh);
    if(cl) set(11,SEQ_LOUD);
    if(cv) set(4,cv===2?SEQ_LOUD:SEQ_SOFT);
  }
  if(ER){
    const clp=(ER>>6)&1,cw=(ER>>5)&1,tct=ER&0x1F;
    const tv=tct%3,cgv=Math.floor(tct/3)%3,tmv=Math.floor(tct/9)%3;
    if(clp) set(3,SEQ_LOUD);
    if(cw)  set(10,SEQ_LOUD);
    if(tv===2)  set(6,SEQ_LOUD);
    else if(tv===1) set(7,SEQ_LOUD);
    if(cgv===2) set(8,SEQ_LOUD);
    else if(cgv===1) set(9,SEQ_LOUD);
    if(tmv) set(5,tmv===2?SEQ_LOUD:SEQ_SOFT);
  }
}

// What the pattern picker's tip and the overwrite dialog say about a pattern:
// its length (all of it, even past the editor's 32 steps), size and the voices it plays
function seqPatternInfo(bytes) {
  const used=new Set();
  let i=0;
  while(bytes&&i<bytes.length){
    const b0=bytes[i++];
    let ER=0,DR=0;
    if(!(b0&0xC0)) i++;                 // ROM stride: a flag-less event is 2 bytes, its 2nd skipped
    if(b0&0x40&&i<bytes.length) ER=bytes[i++];
    if(b0&0x80&&i<bytes.length) DR=bytes[i++];
    seqEventHits(ER,DR,v=>used.add(v));
  }
  const voices=[...used].sort((a,b)=>a-b);
  const steps=bytes&&bytes.length?Math.round(seqPatternTicks(bytes)/SEQ_AUTO_CORR):0;
  return {size:bytes?bytes.length:0, steps, voices, empty:!voices.length};
}

function seqDecodePatternBytes(bytes) {
  const grid=Array.from({length:SEQ_NV},()=>new Array(32).fill(0));
  const shiftArr=Array.from({length:SEQ_NV},()=>new Int8Array(32));
  const shuffle=Array.from({length:SEQ_NV},()=>({res:16,pct:50}));
  const ratchet=Array.from({length:SEQ_NV},()=>new Uint8Array(32).fill(1));
  const extraE=new Map();
  if(!bytes||!bytes.length) return{grid,shifts:shiftArr,shuffle,ratchet,extraE,numSteps:null,lenAdjust:0,fullSteps:0};
  const ns=seqPatternSteps(bytes), ticksTotal=seqPatternTicks(bytes);
  const hits=Array.from({length:SEQ_NV},()=>[]); // per voice: {val, abs}
  let abs_tick=0, i=0;
  const set=(v,val)=>hits[v].push({val,abs:abs_tick});
  while(i<bytes.length){
    const b0=bytes[i++];
    const hasE=(b0&0x40)!==0, hasD=(b0&0x80)!==0, delta=b0&0x3F;
    let ER=0,DR=0;
    if(!hasE&&!hasD) i++;   // the ROM skips the second byte of a flag-less event
    if(hasE&&i<bytes.length){ER=bytes[i++];}
    if(hasD&&i<bytes.length){DR=bytes[i++];}
    seqEventHits(ER,DR,set);
    if(ER&0x80) extraE.set(abs_tick,0x80);
    abs_tick+=delta+1;
  }
  // The RAM only holds times. For each row, pick the LM-1 shuffle setting that puts its hits
  // closest to the shuffled grid (straight wins ties; a shuffle needs two shuffled hits); what is
  // left over becomes the micro offset. Without this, an 8-note 70% shuffle (+10 ticks) would
  // land on the wrong step.
  // A pattern longer than the editor's 32 steps is shown cut at step 32 (hits after it are dropped)
  const total=ticksTotal>32*SEQ_AUTO_CORR?32*SEQ_AUTO_CORR:ticksTotal;
  if(ticksTotal>total) for(let v=0;v<SEQ_NV;v++) hits[v]=hits[v].filter(h=>h.abs<total-SEQ_AUTO_CORR/2);
  const rawHits=hits.map(l=>l.slice().sort((a,b)=>a.abs-b.abs));
  let inexact=0;   // hits that can't be shown exactly in the grid (they move when written back)
  // Ratchets: k hits of the same level spaced exactly 12/k ticks apart (largest k first)
  for(let v=0;v<SEQ_NV;v++){
    const list=hits[v].slice().sort((a,b)=>a.abs-b.abs), at=new Map(list.map(h=>[h.abs,h]));
    const used=new Set(), out=[];
    for(const h of list){
      if(used.has(h)) continue;
      let k=1;
      for(const kk of SEQ_RATCHETS.slice(1).reverse()){
        const d=SEQ_AUTO_CORR/kk, run=[];
        for(let j=0;j<kk;j++){ const o=at.get(h.abs+j*d); if(!o||used.has(o)||o.val!==h.val) break; run.push(o); }
        if(run.length===kk){ k=kk; run.forEach(o=>used.add(o)); break; }
      }
      used.add(h);
      out.push({...h,k});
    }
    hits[v]=out;
  }
  const candidates=[{res:16,pct:50}];
  SEQ_SHUFFLE_RES.forEach(res=>SEQ_SHUFFLE_PCT.slice(1).forEach(pct=>candidates.push({res,pct})));
  const saved=seqRowShuffle;
  for(let v=0;v<SEQ_NV;v++){
    if(!hits[v].length) continue;
    let best=null;
    for(const c of candidates){
      seqRowShuffle=saved.map((x,k)=>k===v?c:x); // seqShuffleTicks reads the row setting
      let cost=c.pct>50?0.5:0, evidence=0; const placed=[], taken=new Set();
      for(const h of hits[v].slice().sort((a,b)=>a.abs-b.abs)){
        // nearest free step; a step already holding a hit is only reused if nothing is free
        let bs=0,bd=Infinity,free=false;
        for(let st=0;st<ns;st++) for(const k of [-1,0,1]){
          const d=h.abs+k*total-(st*SEQ_AUTO_CORR+seqShuffleTicks(v,st)), f=!taken.has(st);
          if((f&&!free)||(f===free&&Math.abs(d)<Math.abs(bd))){bd=d;bs=st;free=f;}
        }
        taken.add(bs);
        cost+=Math.abs(bd)+(Math.abs(bd)>6?100:0);
        if(seqShuffleTicks(v,bs)>0) evidence++;
        placed.push({st:bs,d:bd,val:h.val,k:h.k});
      }
      // One late hit is a nudge, not a shuffle: a shuffle needs at least two shuffled hits
      if(c.pct>50&&evidence<2) continue;
      if(!best||cost<best.cost) best={cost,c,placed};
    }
    seqRowShuffle=saved;
    // The heuristic above suits normal patterns. When its result would not write back the same hit
    // times (dense ratchets + shuffle + offsets, bursts wrapping past the end, a lone shuffled hit),
    // search for steps/offsets/ratchets/shuffle that reproduce the row exactly.
    if(ticksTotal===total&&!seqRowIsExact(rawHits[v],best,total)){
      const exact=seqSolveRow(rawHits[v],ns,total,candidates);
      if(exact) best=exact; else inexact+=seqRowMismatch(rawHits[v],best,total);
    }
    shuffle[v]=best.c;
    for(const {st,d,val,k} of best.placed){
      grid[v][st]=val;
      shiftArr[v][st]=Math.max(-6,Math.min(6,Math.round(d)));
      ratchet[v][st]=k;
    }
  }
  return{grid,shifts:shiftArr,shuffle,ratchet,extraE,numSteps:ns,inexact,
    lenAdjust:ticksTotal>32*SEQ_AUTO_CORR?0:ticksTotal-ns*SEQ_AUTO_CORR,
    fullSteps:Math.round(ticksTotal/SEQ_AUTO_CORR)};
}

// Hit times (tick → value) that a decoded row writes back, with shifts clamped as stored
function seqRowTimes(row,total) {
  const m=new Map(), kept=new Map();
  for(const p of row.placed) kept.set(p.st,p);   // the grid holds one hit per step: the last one wins
  for(const {st,d,val,k} of kept.values()){
    const sh=Math.max(-6,Math.min(6,Math.round(d))), base=st*SEQ_AUTO_CORR+seqShuffleTicksFor(row.c,st)+sh;
    for(let j=0;j<k;j++) m.set(((base+j*SEQ_AUTO_CORR/k)%total+total)%total,val);
  }
  return m;
}
function seqRowMismatch(raw,row,total) {
  const m=seqRowTimes(row,total); let n=0;
  for(const h of raw){ if(m.get(h.abs)!==h.val) n++; m.delete(h.abs); }
  return n+m.size;
}
function seqRowIsExact(raw,row,total) { return seqRowMismatch(raw,row,total)===0; }

// Exact search: give every hit of one row a step (one hit per step), an offset of up to ±6 ticks
// and a ratchet, under one shuffle setting, so that writing the row back gives the same times.
// Depth-first from the earliest unplaced hit, cheapest choices first; the cheapest result over all
// shuffle settings wins. Returns null when nothing exact is found within the search budget.
function seqSolveRow(raw,ns,total,candidates) {
  if(!raw.length) return null;
  const at=new Map(raw.map((h,i)=>[h.abs,i])), A=SEQ_AUTO_CORR;
  let best=null;
  for(const c of candidates){
    const used=new Uint8Array(raw.length), stepUsed=new Uint8Array(ns), placed=[];
    let nodes=0, found=null, cost=0;
    const rec=()=>{
      if(++nodes>4000) return false;
      let i=0; while(i<raw.length&&used[i]) i++;
      if(i===raw.length){ found={placed:placed.slice(),cost}; return true; }
      const h=raw[i], opts=[];
      for(let st=0;st<ns;st++){
        if(stepUsed[st]) continue;
        const base=st*A+seqShuffleTicksFor(c,st);
        for(const k of SEQ_RATCHETS){
          const d=A/k;
          for(let j=0;j<k;j++){
            let o=h.abs-base-j*d;
            o-=Math.round(o/total)*total;              // nearest copy (patterns wrap)
            if(Math.abs(o)>6) continue;
            const idx=[]; let ok=true, shared=0;
            for(let jj=0;jj<k&&ok;jj++){
              const t=((base+o+jj*d)%total+total)%total, x=at.get(t);
              if(x===undefined||raw[x].val!==h.val) ok=false;
              else if(used[x]||idx.includes(x)) shared++;   // tick already taken by the same level: written once
              else idx.push(x);
            }
            if(ok) opts.push({st,k,o,idx,w:Math.abs(o)+(Math.abs(o)>SEQ_MAX_NUDGE?3:0)+(k>1?0.5:0)+2*shared});
          }
        }
      }
      opts.sort((a,b)=>a.w-b.w);
      for(const p of opts){
        p.idx.forEach(x=>used[x]=1); stepUsed[p.st]=1; placed.push({st:p.st,d:p.o,val:h.val,k:p.k}); cost+=p.w;
        if(rec()) return true;
        p.idx.forEach(x=>used[x]=0); stepUsed[p.st]=0; placed.pop(); cost-=p.w;
        if(nodes>4000) return false;
      }
      return false;
    };
    rec();
    if(found){
      const total_=found.cost+(c.pct>50?1:0);
      if(!best||total_<best.cost) best={cost:total_,c,placed:found.placed};
    }
  }
  return best;
}

// Pattern length = sum of all event deltas (each event advances delta+1 ticks)
function seqPatternTicks(bytes) {
  let t=0, i=0;
  while(i<bytes.length){
    const b0=bytes[i++];
    i+=(b0&0xC0)===0xC0?2:1;   // ROM 8D48: 3-byte event if both flags, else 2
    t+=(b0&0x3F)+1;
  }
  return t;
}
function seqPatternSteps(bytes) {
  return Math.max(1,Math.min(32,Math.round(seqPatternTicks(bytes)/SEQ_AUTO_CORR)));
}

// ─── RAM ANALYSIS ────────────────────────────────────────────────────────────

function seqR16(ram, off) { return ram[off]|(ram[off+1]<<8); }

function seqAnalyzeRam(ram) {
  return Array.from({length:100},(_,slot)=>{
    const off=SEQ_TABLE_OFF+slot*2;
    const start=seqR16(ram,off), end=seqR16(ram,off+2);
    const size=end-start;
    const bytes=size>0?ram.slice(start-SEQ_RAM_BASE,end-SEQ_RAM_BASE):new Uint8Array(0);
    return{slot,size,hasData:size>0&&bytes.length>0&&bytes.some(b=>b!==0),bytes};
  });
}

// A chain is 100 bytes, but its links are bytes 1–99: the Luma-1 never plays byte 0 (it moves
// to the next link before storing a pattern number, and wraps back to link 1; update_disp_1,
// reset_counter_pointers_on_play). ABh ends the chain; a number over 99 plays as pattern 0.
// A chain all zeros is empty, as in a new bank.
const SEQ_CHAIN_MAX=99;
function seqGetChainLinks(ram, chainNum) {
  const off=SEQ_CHAIN_BASE+(chainNum-1)*100;
  const raw=Array.from(ram.slice(off+1,off+100));
  if(raw.every(b=>b===0)) return [];
  const links=[];
  for(const b of raw){ if(b===0xAB) break; links.push(b>99?0:b); }
  return links;
}
// The patterns with a chain's links set (byte 0 as it was), ABh after the last. (No links: all
// zeros, as a new bank has; the editor never leaves a chain without one, see seqChainDeleteSel)
function seqRamWithChain(ram, chainNum, links) {
  const r=new Uint8Array(ram), off=SEQ_CHAIN_BASE+(chainNum-1)*100;
  for(let i=1;i<100;i++) r[off+i]=!links.length?0:i<=links.length?links[i-1]:0xAB;
  return r;
}

function seqAnalyzeChains(ram) {
  return Array.from({length:8},(_,i)=>{
    const n=i+1, links=seqGetChainLinks(ram,n);
    return{chain:n,links,hasData:links.length>0};
  });
}

function seqParseRamFile(bytes) {
  if(bytes.length===8192||seqShortRam(bytes)) return seqFullRam(bytes);
  // A file LumaTools saved: the 8 KB, then the magic number and the settings (it loads even
  // when the settings can't be read)
  if(seqIsPatternsFile(bytes)) return seqFullRam(bytes.slice(0,8192));
  // SYX: F0 69 ... F7 with 8-to-7 packing (32-byte header + 8192 data)
  if(bytes[0]===0xF0&&bytes[1]===0x69){
    const packed=bytes.slice(2,bytes.length-1);
    const unpacked=unpack_sysex(packed); // from codecs.mjs
    if(unpacked.length>=32+8192) return new Uint8Array(unpacked.slice(32,32+8192));
    if(unpacked.length===8192) return new Uint8Array(unpacked);
    if(seqShortRam(unpacked.slice(32))) return seqFullRam(unpacked.slice(32));
    if(seqShortRam(unpacked)) return seqFullRam(unpacked);
  }
  throw new Error('Expected an 8 KB patterns file (.bin) or .syx');
}

// ─── PATTERNS FILE ───────────────────────────────────────────────────────────
// What Save Patterns writes: the Luma-1's 8 KB as it is, so a tool that reads the first 8 KB still
// can, then the Pattern Editor's playback controls the 8 KB doesn't hold (BPM, HH Decay, Luma-Sim
// and its knob, each voice's Pitch and Volume; each instrument's shuffle is in its pattern):
//   the 8 KB · 69 69 80 08 · a version byte (1) · 3 zero bytes · the JSON's length (4 bytes,
//   little endian) · the JSON (UTF-8)
// A file with no magic number at 8 KB is a raw RAM image (from the Luma-1, or another tool): it
// loads with every playback control at its default. The Luma-1 only ever gets the 8 KB.
const SEQ_FILE_MAGIC=[0x69,0x69,0x80,0x08];
const SEQ_FILE_VERSION=1;
const SEQ_FILE_MAGIC_AT=8192;          // just past the 8 KB
const SEQ_FILE_SETTINGS_AT=8192+8;     // where the settings' length is
function seqIsPatternsFile(bytes) {
  return bytes.length>=SEQ_FILE_SETTINGS_AT&&SEQ_FILE_MAGIC.every((x,i)=>bytes[SEQ_FILE_MAGIC_AT+i]===x);
}
function seqPlaybackSettings() {
  return {
    bpm: seqBpm, hhDecayMs: seqHhDecayMs,
    lumaSim: { on: seqEmuEnabled, knob: seqEmuKnob },
    voices: SEQ_VNAME.map((name,v)=>({ name, pitch: seqTuneSt[v], volume: Math.round(seqVol[v]*100) })),
  };
}
// As a new page starts
function seqPlaybackDefaults() {
  return {
    bpm: 120, hhDecayMs: 250, lumaSim: { on: true, knob: 0.49 },
    voices: SEQ_VNAME.map(name=>({ name, pitch: 0, volume: 100 })),
  };
}
// The file Save Patterns writes, for the RAM given (the editor's patterns)
function seqPatternsFile(ram=ram_dump) {
  const json=new TextEncoder().encode(JSON.stringify(seqPlaybackSettings()));
  const f=new Uint8Array(SEQ_FILE_SETTINGS_AT+4+json.length);
  f.set(seqFullRam(ram),0);
  f.set(SEQ_FILE_MAGIC,SEQ_FILE_MAGIC_AT); f[SEQ_FILE_MAGIC_AT+4]=SEQ_FILE_VERSION;
  new DataView(f.buffer).setUint32(SEQ_FILE_SETTINGS_AT,json.length,true);
  f.set(json,SEQ_FILE_SETTINGS_AT+4);
  return f;
}
// A patterns file's settings, or null when it has none it can read
function seqReadPlaybackBlock(bytes) {
  if(!seqIsPatternsFile(bytes)||bytes.length<SEQ_FILE_SETTINGS_AT+4) return null;
  const n=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(SEQ_FILE_SETTINGS_AT,true);
  if(SEQ_FILE_SETTINGS_AT+4+n>bytes.length) return null;
  try { return JSON.parse(new TextDecoder().decode(bytes.subarray(SEQ_FILE_SETTINGS_AT+4,SEQ_FILE_SETTINGS_AT+4+n))); }
  catch(e) { return null; }
}
// Loading a file: every playback control to its default, then each setting the file has (one it
// lacks, or can't be read, stays at its default; one from a later version is passed over)
function seqApplyFileSettings(bytes) {
  seqApplyPlaybackSettings(seqPlaybackDefaults());
  seqApplyPlaybackSettings(seqReadPlaybackBlock(bytes));
}
// Sets each setting p has
function seqApplyPlaybackSettings(p) {
  if(!p||typeof p!=='object') return;
  const num=(x)=>typeof x==='number'&&isFinite(x);
  if(num(p.bpm)) seqSetBpm(p.bpm);
  if(num(p.hhDecayMs)) seqSetHhDecay(p.hhDecayMs);
  if(p.lumaSim&&typeof p.lumaSim==='object') seqSetEmu(p.lumaSim.on, p.lumaSim.knob);
  if(Array.isArray(p.voices)) p.voices.forEach((x,i)=>{
    // by name where it has one, else by place
    const v=x&&typeof x.name==='string'&&SEQ_VNAME.includes(x.name)?SEQ_VNAME.indexOf(x.name):i;
    if(!x||v>=SEQ_NV) return;
    if(num(x.pitch)) seqSetTune(v,x.pitch);
    if(num(x.volume)) seqSetVolume(v,Math.max(0,Math.min(150,Math.round(x.volume))));
  });
}

// ─── SLOT LOADING ────────────────────────────────────────────────────────────

function seqLoadSlotIntoEditor(ram, slot) {
  if(!ram) return;
  const analysis=seqAnalyzeRam(ram);
  const info=analysis[slot];
  if(!info) return;
  const decoded=seqDecodePatternBytes(info.bytes);
  const {grid,numSteps}=decoded;
  for(let v=0;v<SEQ_NV;v++) for(let s=0;s<32;s++){
    seqSteps[v][s]=grid[v][s];
    if(decoded.shifts) seqShifts[v][s]=decoded.shifts[v]?.[s]||0;
    seqRatchet[v][s]=decoded.ratchet?.[v]?.[s]||1;
  }
  if(decoded.numSteps){
    seqRowShuffle=decoded.shuffle.map(x=>({...x}));
    seqExtraE=new Map(decoded.extraE);
  }
  seqActiveSlot=slot;
  if(!seqPlaying) seqPlayingSlot=-1;
  seqUpdatePickerStates();
  if(numSteps) seqSetStepCount(numSteps); else seqBuildGrid();
  seqLenAdjust=numSteps?decoded.lenAdjust:0;
  seqLongPattern=decoded.fullSteps>32?{slot,steps:decoded.fullSteps}:null;
  seqEncodeAndShow(ram, slot, info.bytes);
  seqSlotBytes=seqLoadedBytes=seqGetPatternBytes();
  seqUpdateEditNote();
  if(decoded.inexact&&!seqLongPattern) seqShowStatus(`Pattern ${String(slot).padStart(2,'0')}: ${decoded.inexact} hit(s) can't be shown exactly `+
    'on the grid (one hit per step, offsets up to ±6 ticks); writing it back would move them.',true);
  if(seqLongPattern) seqShowStatus(`Pattern ${String(slot).padStart(2,'0')} is ${seqLongPattern.steps} steps long; `+
    'the editor shows the first 32. Writing it back would shorten it.',true);
}

function seqLoadSlotAtBoundary(slot) {
  if(!seqCurrentRam) return;
  seqKeepEdits(false);
  const analysis=seqAnalyzeRam(seqCurrentRam);
  const info=analysis[slot];
  if(!info) return;
  const decoded=seqDecodePatternBytes(info.bytes);
  const {grid,numSteps}=decoded;
  for(let v=0;v<SEQ_NV;v++) for(let s=0;s<32;s++){
    seqSteps[v][s]=grid[v][s];
    if(decoded.shifts) seqShifts[v][s]=decoded.shifts[v]?.[s]||0;
    seqRatchet[v][s]=decoded.ratchet?.[v]?.[s]||1;
  }
  if(decoded.numSteps){
    seqRowShuffle=decoded.shuffle.map(x=>({...x}));
    seqExtraE=new Map(decoded.extraE);
  }
  seqPlayingSlot=slot; seqActiveSlot=slot;
  if(numSteps) seqSetStepCount(numSteps); else seqBuildGrid();
  seqLenAdjust=numSteps?decoded.lenAdjust:0;
  seqSlotBytes=seqLoadedBytes=seqGetPatternBytes();
  seqUpdateEditNote();
  seqUpdatePickerStates();
}

function seqSetHhDecay(ms) {
  seqHhDecayMs=Math.max(30,Math.min(2000,Math.round(ms)||250));
  const sl=document.getElementById('seqHhDecayR'); if(sl) sl.value=seqHhDecayMs;
  const lbl=document.getElementById('seqHhDecayLbl'); if(lbl) lbl.textContent=seqHhDecayMs+'ms';
}
// Luma-Sim on or off, and its pitch knob (0..1, 0.49 = noon)
function seqSetEmu(on, knob) {
  const was=[seqEmuEnabled,seqEmuKnob];
  seqEmuEnabled=!!on;
  if(typeof knob==='number'&&isFinite(knob)) seqEmuKnob=Math.max(0,Math.min(1,knob));
  const btn=document.getElementById('seqEmuEnable');
  if(btn){ btn.classList.toggle('loop_active',seqEmuEnabled); btn.value=seqEmuEnabled?'Luma-Sim On':'Luma-Sim Off'; }
  const ctl=document.getElementById('seqEmuControls'); if(ctl) ctl.style.display=seqEmuEnabled?'inline-flex':'none';
  const kn=document.getElementById('seqEmuPitch'); if(kn) kn.value=String(Math.round(seqEmuKnob*200)/2);
  seqUpdateEmuLabel();
  if(was[0]!==seqEmuEnabled||was[1]!==seqEmuKnob) seqRefreshVoiceBuffers();
}

function seqSetBpm(bpm) {
  seqBpm=Math.max(40,Math.min(250,Math.round(bpm)||120));
  const sl=document.getElementById('seqBpmIn'); if(sl) sl.value=seqBpm;
  const lbl=document.getElementById('seqBpmLbl');
  if(lbl && !(typeof syncExternal==='function' && syncExternal())) lbl.textContent=seqBpm;  // else the clock's tempo
}

function seqSetStepCount(n) {
  seqNS=Math.max(1,Math.min(32,Math.round(n)||16));
  const sel=document.getElementById('seqLenSel');
  if(sel) sel.value=seqNS;
  if(seqPlayStep>=seqNS) seqPlayStep=0;
  seqBuildGrid();
}

// Number of hits in steps beyond the pattern length (kept in memory, not played/written)
function seqHiddenHits() {
  let n=0;
  for(let v=0;v<SEQ_NV;v++) for(let s=seqNS;s<32;s++) if(seqSteps[v][s]!==SEQ_OFF) n++;
  return n;
}

// ─── GRID UI ─────────────────────────────────────────────────────────────────

function seqStCls(v, val, s) {
  if(!val) return '';
  if(val===SEQ_OPEN) return ' seq-open';
  const off=s!==undefined?seqHitOffset(v,s):0, sh=Math.abs(off);
  if(off<0) return SEQ_BIN[v]?' seq-on seq-early':(val===SEQ_LOUD?' seq-loud seq-early':' seq-soft seq-early');
  if(sh>=4) return SEQ_BIN[v]?' seq-on seq-shuf4':(val===SEQ_LOUD?' seq-loud seq-shuf4':' seq-soft seq-shuf4');
  if(sh>=1) return SEQ_BIN[v]?' seq-on seq-shuf1':(val===SEQ_LOUD?' seq-loud seq-shuf1':' seq-soft seq-shuf1');
  if(SEQ_BIN[v]) return ' seq-on';
  return val===SEQ_LOUD?' seq-loud':' seq-soft';
}

// Inner HTML of a step cell: offset marker + label, and ‹ › nudge handles on active hits
function seqCellInner(v,s){
  if(seqSteps[v][s]===SEQ_OFF) return '';
  const sh=(seqShifts[v]&&seqShifts[v][s])||0, tot=seqHitOffset(v,s);
  let html='';
  if(tot){
    // marker = where the hit plays (shuffle + micro offset); label = the micro offset you set
    const pos=Math.max(4,Math.min(96,50+tot/SEQ_AUTO_CORR*100));
    html+=`<span class="seq-off-mark" style="left:${pos}%"></span>`;
    if(sh) html+=`<span class="seq-shuf-lbl">${sh>0?'+':''}${sh}</span>`;
  }
  const k=seqRatchet[v][s]||1;
  if(k>1) html+=`<span class="seq-ratchet" style="--k:${k}"></span><span class="seq-ratchet-lbl">x${k}</span>`;
  return html+'<span class="seq-nudge seq-nudge-l" data-d="-1">&#8249;</span>'+
              '<span class="seq-nudge seq-nudge-r" data-d="1">&#8250;</span>';
}

function seqShuffleOptions(cur) {
  const opt=(res,pct,label)=>{
    const on=pct===50?cur.pct<=50:(cur.res===res&&cur.pct===pct);
    return `<option value="${res}:${pct}"${on?' selected':''}>${label}</option>`;
  };
  let html=opt(16,50,'50%');
  SEQ_SHUFFLE_RES.forEach(res=>{
    html+=`<optgroup label="AUTO CORR ${res}">`;
    SEQ_SHUFFLE_PCT.slice(1).forEach(pct=>html+=opt(res,pct,`${res}·${pct}%`));
    html+='</optgroup>';
  });
  return html;
}

function seqSetRowShuffle(v, res, pct) {
  seqPushUndo();
  if(!seqGuardPitch(()=>{ seqRowShuffle[v]={res,pct}; })) return;
  for(let s=0;s<32;s++) seqUpdStep(v,s);
  const sel=document.querySelector(`.seq-shuf-sel[data-v="${v}"]`);
  if(sel) sel.classList.toggle('seq-shuf-on',pct>50);
  seqShowStatus(`${SEQ_VNAME[v]}: shuffle ${seqShuffleLabel(seqRowShuffle[v])}`+
    (pct>50?` — every 2nd 1/${res} note plays ${Math.round((pct-50)/100*(res===16?2:4)*SEQ_AUTO_CORR)} ticks late`:''));
}

// LM-1 AUTO-CORRECT without shuffle: every hit back on its 1/16 step, all shuffle set to 50%
function seqQuantize() {
  let moved=0;
  for(let v=0;v<SEQ_NV;v++) for(let s=0;s<32;s++)
    if(seqSteps[v][s]!==SEQ_OFF&&seqHitOffset(v,s)!==0) moved++;
  const shuffled=seqRowShuffle.filter(x=>x.pct>50).length;
  if(!moved&&!shuffled){ seqShowStatus('Already quantized — every hit is on the grid'); return; }
  if(!confirm(`Quantize: move ${moved} hit(s) back onto the 1/16 grid and set every instrument's shuffle to 50%?`)) return;
  seqPushUndo();
  for(let v=0;v<SEQ_NV;v++){ seqRowShuffle[v]={res:16,pct:50}; seqShifts[v].fill(0); }
  seqBuildGrid();
  seqShowStatus(`Quantized ${moved} hit(s) to the 1/16 grid; all shuffle set to 50%`);
}

function seqFmtSt(st){ return `${st>0?'+':''}${(+st).toFixed(1)} st`; }

function seqSetVolume(v, pct) {
  seqVol[v]=pct/100;
  const g=seqVoiceBus[v];
  if(g&&actx) g.gain.setTargetAtTime(seqVol[v], actx.currentTime, 0.01);
  const sl=document.querySelector(`.seq-vol-sl[data-v="${v}"]`);
  if(sl){ sl.value=pct; sl.title=`Volume ${pct}%`; }
  seqShowStatus(`${SEQ_VNAME[v]}: volume ${pct}%`);
}
function seqSetTune(v, st) {
  st=Math.max(-SEQ_TUNE_RANGE,Math.min(SEQ_TUNE_RANGE,Math.round(st*10)/10));
  seqTuneSt[v]=st; seqPitchMult[v]=Math.pow(2,st/12);
  const sl=document.querySelector(`.seq-pitch-sl[data-v="${v}"]`);
  if(sl){ sl.value=st; sl.title=`Pitch ${seqFmtSt(st)}`; }
  seqShowStatus(`${SEQ_VNAME[v]}: pitch ${seqFmtSt(st)} (×${seqPitchMult[v].toFixed(3)})`);
}

function seqUpdShiftLegend(){
  const anyShift=seqShifts.some(row=>row&&Array.from(row).some(v=>v!==0))||seqRowShuffle.some(x=>x.pct>50);
  const leg=document.getElementById('seqShufLegend');
  if(leg) leg.style.display=anyShift?'':'none';
}

function seqBuildGrid(){
  let html='<div class="seq-vrow seq-vrow-nums"><div class="seq-pitch-cell"><span class="seq-vlbl"></span>'+
    '<span class="seq-col-hdr seq-col-vol">VOL</span><span class="seq-col-hdr seq-col-pitch">PITCH</span>'+
    '<span class="seq-col-hdr seq-col-key"></span><span class="seq-col-hdr seq-col-shuf">SHUFFLE</span></div>';
  for(let s=0;s<32;s++){
    const bar=(s%16===0),beat=(s>0&&s%4===0&&!bar);
    const nStyle=bar?'border-left:2px solid rgba(255,255,255,.3);color:rgb(200,160,60);'
                :beat?'border-left:1px solid rgba(255,255,255,.12);':'';
    html+=`<div class="seq-sn${bar?' seq-bt':''}${s>=seqNS?' seq-st-x':''}" style="${nStyle}">${s+1}</div>`;
  }
  html+='</div>';
  for(let v=0;v<SEQ_NV;v++){
    html+=`<div class="seq-vrow"><div class="seq-pitch-cell">` +
      `<span class="seq-vlbl">${SEQ_VLBL[v]}</span>` +
      `<input type="range" class="seq-vol-sl" min="0" max="150" step="1" value="${Math.round(seqVol[v]*100)}" data-v="${v}" title="Volume ${Math.round(seqVol[v]*100)}%" data-tip="${SEQ_VNAME[v]} volume 0–150% (editor playback)\nDouble-click to reset to 100%">` +
      `<input type="range" class="seq-pitch-sl" min="${-SEQ_TUNE_RANGE}" max="${SEQ_TUNE_RANGE}" step="0.1" value="${seqTuneSt[v]}" data-v="${v}" title="Pitch ${seqFmtSt(seqTuneSt[v])}" data-tip="${SEQ_VNAME[v]} tuning ±${SEQ_TUNE_RANGE} semitones\nDouble-click to reset to 0">` +
      `<span class="seq-vkey-lbl">${SEQ_VKEYS[v]}</span>` +
      `<select class="seq-shuf-sel${seqRowShuffle[v].pct>50?' seq-shuf-on':''}" data-v="${v}" data-tip="${SEQ_VNAME[v]} shuffle (LM-1 ADJ SHFL)\n16: every 2nd 1/16 note gets late\n8: every 2nd 1/8 note gets late\n50% = straight">${seqShuffleOptions(seqRowShuffle[v])}</select>` +
      `</div>`;
    for(let s=0;s<32;s++){
      const val=seqSteps[v][s];
      const bst=s%16===0?'border-left:2px solid rgba(255,255,255,.18);':s%4===0&&s>0?'border-left:1px solid rgba(255,255,255,.08);':'';
      html+=`<div class="seq-st${seqStCls(v,val,s)}${s>=seqNS?' seq-st-x':''}" id="seqc_${v}_${s}" data-v="${v}" data-s="${s}" style="${bst}">${seqCellInner(v,s)}</div>`;
    }
    html+='</div>';
  }
  document.getElementById('seqGrid').innerHTML=html;
  seqUpdShiftLegend();
}
function seqUpdStep(v,s) {
  const el=document.getElementById('seqc_'+v+'_'+s);
  if(el){
    el.className='seq-st'+seqStCls(v,seqSteps[v][s],s)+(s>=seqNS?' seq-st-x':'');
    el.innerHTML=seqCellInner(v,s);
  }
  seqUpdShiftLegend();
}

// ─── TOM / CONGA PITCH CLASHES ───────────────────────────────────────────────
// Tom and conga each have a high and a low row, but on the Luma-1 they are one voice: an event
// stores one tom pitch and one conga pitch (E register), so high + low on the same tick keeps only
// the high one. Likewise one voice has one level per tick, so a soft and a loud hit of the same row
// on one tick keep only one level. The same step can hold only one tom/conga pitch, and an edit that
// would make two such hits meet on a tick (offset, ratchet, shuffle, length) is refused.
const SEQ_PITCH_PAIR = {6:7, 7:6, 8:9, 9:8};
function seqPitchClashTicks() {
  const total=seqNS*SEQ_AUTO_CORR+seqLenAdjust, out=[];
  const ticks=v=>{ const m=new Set();
    for(let s=0;s<seqNS;s++) if(seqSteps[v][s]!==SEQ_OFF)
      for(const t of seqHitTimes(v,s)) m.add(((s*SEQ_AUTO_CORR+t)%total+total)%total);
    return m; };
  for(const [hi,lo] of [[6,7],[8,9]]){ const a=ticks(hi); for(const t of ticks(lo)) if(a.has(t)) out.push({hi,lo,t}); }
  for(let v=0;v<SEQ_NV;v++){ const lv=new Map();
    for(let s=0;s<seqNS;s++){ const val=seqSteps[v][s]; if(val===SEQ_OFF) continue;
      for(const t of seqHitTimes(v,s)){ const a=((s*SEQ_AUTO_CORR+t)%total+total)%total;
        if(lv.has(a)&&lv.get(a)!==val) out.push({v,t:a}); lv.set(a,val); } } }
  return out;
}
function seqEditSnapshot() {
  return {steps:seqSteps.map(r=>r.slice()), shifts:seqShifts.map(r=>Int8Array.from(r)),
    ratchet:seqRatchet.map(r=>Uint8Array.from(r)), shuffle:seqRowShuffle.map(x=>({...x})), ns:seqNS, lenAdjust:seqLenAdjust};
}
function seqEditRestore(snap) {
  for(let v=0;v<SEQ_NV;v++) for(let s=0;s<32;s++){
    seqSteps[v][s]=snap.steps[v][s]; seqShifts[v][s]=snap.shifts[v][s]; seqRatchet[v][s]=snap.ratchet[v][s]; }
  seqRowShuffle=snap.shuffle.map(x=>({...x})); seqLenAdjust=snap.lenAdjust;
  seqSetStepCount(snap.ns);   // also rebuilds the grid and the shuffle menus
}
// Run an edit; undo it if it makes a tom or conga high and low hit meet on one tick
function seqGuardPitch(edit) {
  const before=seqPitchClashTicks().length, snap=seqEditSnapshot();
  edit();
  const clash=seqPitchClashTicks();
  if(clash.length<=before) return true;
  seqEditRestore(snap);
  seqDropNoopUndo();
  const c=clash[clash.length-1], st=Math.floor(c.t/SEQ_AUTO_CORR)+1, off=c.t%SEQ_AUTO_CORR, at=`step ${st}${off?' +'+off:''}`;
  seqShowStatus(c.hi!==undefined
    ?`Not changed: ${c.hi===6?'tom':'conga'} high and low would play on the same tick (${at}). The Luma-1 can play only one ${c.hi===6?'tom':'conga'} pitch at a time.`
    :`Not changed: two ${SEQ_VNAME[c.v]} hits with different levels would play on the same tick (${at}). The Luma-1 keeps one level per tick.`,true);
  return false;
}
// After a refused edit: an Undo step pushed for it (Undo is pushed before the edit) that holds
// the same grid as now would undo nothing, so it is taken off again
function seqDropNoopUndo() {
  if(typeof seqUndoStack==='undefined'||!seqUndoStack.length) return;
  const top=seqUndoStack[seqUndoStack.length-1];
  if(!top||!top.steps||top.ram) return;
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  if(top.ns===seqNS&&top.lenAdjust===seqLenAdjust&&same(top.steps,seqSteps.map(r=>Array.from(r)))&&
     same(top.shifts.map(r=>Array.from(r)),seqShifts.map(r=>Array.from(r)))&&
     same(top.ratchet.map(r=>Array.from(r)),seqRatchet.map(r=>Array.from(r)))&&same(top.shuffle,seqRowShuffle)){
    seqUndoStack.pop();
    if(typeof seqUpdateUndoButtons==='function') seqUpdateUndoButtons();
  }
}

// Setting a tom/conga pitch on a step replaces the other pitch on that step
function seqClearOtherPitch(v,s) {
  const o=SEQ_PITCH_PAIR[v]; if(o===undefined||seqSteps[o][s]===SEQ_OFF) return;
  seqSteps[o][s]=SEQ_OFF; seqShifts[o][s]=0; seqRatchet[o][s]=1; seqUpdStep(o,s);
}

// Move a hit off the grid by d ticks (1 tick = 1/12 step), clamped to ±SEQ_MAX_NUDGE
function seqNudgeStep(v,s,d) {
  if(seqSteps[v][s]===SEQ_OFF) return;
  const cur=seqShifts[v][s]||0;
  const nxt=cur+d;
  if(nxt===cur||(Math.abs(nxt)>SEQ_MAX_NUDGE&&Math.abs(nxt)>Math.abs(cur))) return;
  seqPushUndo();
  if(!seqGuardPitch(()=>{ seqShifts[v][s]=nxt; })) return;
  seqUpdStep(v,s);
  const ms=nxt*60000/seqBpm/4/SEQ_AUTO_CORR;
  const shuf=seqShuffleTicks(v,s);
  const pct=shuf?` · plus ${seqShuffleLabel(seqRowShuffle[v])} shuffle (+${shuf})`:'';
  seqShowStatus(`${SEQ_VNAME[v]} step ${s+1}: `+
    (nxt?`${nxt>0?'+':''}${nxt}/12 step (${nxt>0?'late':'early'} ${Math.abs(ms).toFixed(0)} ms @ ${seqBpm} BPM)${pct}`:'on grid'));
}

function seqClickStep(v,s,shiftKey,altKey) {
  const ok=seqGuardPitch(()=>{
    if(shiftKey){
      seqSteps[v][s]=SEQ_OFF; seqShifts[v][s]=0; seqRatchet[v][s]=1;
    } else if(altKey){
      if(seqSteps[v][s]!==SEQ_OFF){const sh=seqShifts[v][s]||0;seqShifts[v][s]=sh<0||sh>=5?0:sh+1;}
    } else {
      const c=seqSteps[v][s];
      seqSteps[v][s]=SEQ_HAS_OPEN[v]?[SEQ_SOFT,SEQ_LOUD,SEQ_OPEN,SEQ_OFF][c]??SEQ_OFF
        :SEQ_BIN[v]?c>0?SEQ_OFF:SEQ_LOUD
        :[SEQ_SOFT,SEQ_LOUD,SEQ_OFF][c]??SEQ_OFF;
      if(seqSteps[v][s]===SEQ_OFF){ seqShifts[v][s]=0; seqRatchet[v][s]=1; }
      else seqClearOtherPitch(v,s);
    }
  });
  if(!ok) return;
  seqUpdStep(v,s);
  if(!actx&&typeof audio_init==='function') audio_init();
  seqRefreshVoiceBuffers();
  const val=seqSteps[v][s];
  if(val!==SEQ_OFF) seqPlayVoice(v,val,actx?actx.currentTime+0.01:0);
}

// Repeats within the step (1 = a single hit)
function seqSetRatchet(v,s,k) {
  if(seqSteps[v][s]===SEQ_OFF||!SEQ_RATCHETS.includes(k)||seqRatchet[v][s]===k) return;
  seqPushUndo();
  if(!seqGuardPitch(()=>{ seqRatchet[v][s]=k; })) return;
  seqUpdStep(v,s);
  const ms=60000/seqBpm/4/k;
  seqShowStatus(`${SEQ_VNAME[v]} step ${s+1}: `+(k>1?`ratchet x${k} — every ${SEQ_AUTO_CORR/k} tick(s), ${ms.toFixed(0)} ms @ ${seqBpm} BPM`:'single hit'));
  if(actx){ const now=actx.currentTime+0.02, tick=60/seqBpm/4/SEQ_AUTO_CORR;
    seqHitTimes(v,s).forEach(t=>seqPlayVoice(v,seqSteps[v][s],now+(t-seqHitOffset(v,s))*tick)); }
}
function seqStepRatchet(v,s,dir) {
  const i=SEQ_RATCHETS.indexOf(seqRatchet[v][s]||1);
  seqSetRatchet(v,s,SEQ_RATCHETS[Math.max(0,Math.min(SEQ_RATCHETS.length-1,i+dir))]);
}

// Right-click menu on a hit: ratchet count + put back on the grid
function seqCloseHitMenu() { document.getElementById('seqHitMenu')?.remove(); }
function seqOpenHitMenu(v,s,x,y) {
  seqCloseHitMenu();
  const m=document.createElement('div'); m.id='seqHitMenu';
  const cur=seqRatchet[v][s]||1, off=seqShifts[v][s]||0;
  m.innerHTML=`<div class="seq-hm-title">${SEQ_VNAME[v]} · step ${s+1}</div>`+
    `<div class="seq-hm-row"><span>Ratchet</span>`+SEQ_RATCHETS.map(k=>
      `<button data-k="${k}" class="${k===cur?'on':''}">${k===1?'off':'x'+k}</button>`).join('')+`</div>`+
    `<div class="seq-hm-row"><span>Offset ${off>0?'+':''}${off}</span><button data-reset="1"${off?'':' disabled'}>back on grid</button></div>`;
  m.style.left=Math.min(x,window.innerWidth-260)+'px'; m.style.top=(y+8)+'px';
  m.addEventListener('pointerdown',e=>e.stopPropagation());
  m.addEventListener('click',e=>{
    const b=e.target.closest('button'); if(!b) return;
    if(b.dataset.k) seqSetRatchet(v,s,+b.dataset.k);
    else if(b.dataset.reset) seqNudgeStep(v,s,-(seqShifts[v][s]||0));
    seqCloseHitMenu();
  });
  document.body.appendChild(m);
  const tip=document.getElementById('seq-tip'); if(tip) tip.style.display='none';
}

// Drag-paint: the pressed step's new value is copied to every step the mouse passes over in
// that row (so a press that turned a step off erases). Skipped steps are filled in between.
function seqPaintTo(s) {
  const p=seqPaint; if(!p||s===p.last||s>=seqNS) return;
  const dir=s>p.last?1:-1;
  for(let t=p.last+dir;;t+=dir){
    if(seqSteps[p.v][t]!==p.val||(p.val!==SEQ_OFF&&seqRatchet[p.v][t]!==p.k)){
      const ok=seqGuardPitch(()=>{
        seqSteps[p.v][t]=p.val;
        seqRatchet[p.v][t]=p.val===SEQ_OFF?1:p.k;
        if(p.val===SEQ_OFF) seqShifts[p.v][t]=0; else seqClearOtherPitch(p.v,t);
      });
      if(ok){
        seqUpdStep(p.v,t);
        if(p.val!==SEQ_OFF&&actx) seqPlayVoice(p.v,p.val,actx.currentTime+0.01);
      }
    }
    if(t===s) break;
  }
  p.last=s;
}

// ─── PATTERN PICKER ──────────────────────────────────────────────────────────

// What the tip over a pattern's button says
function seqPatternTip(slot, info) {
  const name='Pattern '+String(slot).padStart(2,'0');
  if(!info.size) return name+'\nEmpty';
  const len=`${info.steps} step${info.steps===1?'':'s'} · ${info.size} bytes`;
  if(info.empty) return `${name}\n${len}\nEmpty: no hits`;
  const names=info.voices.map(v=>SEQ_VNAME[v]);
  return `${name}\n${len}\n${names.length} voice${names.length===1?'':'s'}: ${names.join(', ')}`;
}

function seqRenderPatternPicker(ram) {
  const analysis=seqAnalyzeRam(ram);
  const nonEmpty=analysis.filter(s=>s.hasData);
  const info=document.getElementById('seqPpInfo');
  if(info) info.textContent=nonEmpty.length+' patterns'+(seqRamSource?' · '+seqRamSource:'');
  const heap=document.getElementById('seqHeapInfo');
  if(heap) heap.textContent='heap end '+seqH4(seqHeapEnd(ram))+'h · '+seqHeapFree(ram)+' bytes free';
  let html='';
  analysis.forEach(({slot,size,hasData,bytes})=>{
    let cls='seq-pp-btn';
    if(hasData||size>0) cls+=' seq-pp-has';
    const lbl=slot.toString().padStart(2,'0');
    const tip=seqPatternTip(slot,seqPatternInfo(bytes)).replace(/&/g,'&amp;').replace(/"/g,'&quot;');
    html+=`<button class="${cls}" data-slot="${slot}" data-tip="${tip}"${seqChainEditing?' draggable="true"':''}>${lbl}</button>`;
  });
  const grid=document.getElementById('seqPpGrid');
  if(grid){
    grid.innerHTML=html;
    seqUpdatePickerStates();
  }
  const copy=document.getElementById('seqCopyBtn');
  if(copy) copy.disabled=!ram;
}

function seqUpdatePickerStates() {
  document.querySelectorAll('.seq-pp-btn').forEach(b=>{
    const s=+b.dataset.slot;
    b.classList.remove('seq-pp-playing','seq-pp-queued','seq-pp-active');
    if(seqPlaying&&s===seqPlayingSlot) b.classList.add('seq-pp-playing');
    else if(seqPlaying&&s===seqQueuedSlot) b.classList.add('seq-pp-queued');
    else if(!seqPlaying&&s===seqActiveSlot) b.classList.add('seq-pp-active');
  });
}

// ─── WRITE GRID TO OTHER PATTERN ─────────────────────────────────────────────
// The button asks for a target; clicking a pattern then writes the grid there (an empty one
// at once; one with hits after a dialog that shows it, and can first copy it to the next
// empty pattern). Escape, the button again, or the grid's own pattern cancels.

let seqCopyPicking=false;
let seqCopyTarget=-1, seqCopyMoveTo=-1; // while the dialog shows

const seqPatName=slot=>'pattern '+String(slot).padStart(2,'0');

function seqStartCopyPick() {
  if(!seqCurrentRam) return;
  seqCopyPicking=true;
  const btn=document.getElementById('seqCopyBtn'); if(btn) btn.classList.add('loop_active');
  document.getElementById('seqPpGrid')?.classList.add('seq-pp-picking');
  const st=document.getElementById('seqStatus'); if(st) st.textContent=st.title=''; // the prompt alone
  const p=document.getElementById('seqCopyPrompt');
  if(p) p.textContent=`Click the pattern to write ${seqActiveSlot>=0?seqPatName(seqActiveSlot)+'\'s ':'the '}grid into · Esc cancels`;
}
function seqEndCopyPick() {
  if(!seqCopyPicking) return;
  seqCopyPicking=false;
  document.getElementById('seqCopyBtn')?.classList.remove('loop_active');
  document.getElementById('seqPpGrid')?.classList.remove('seq-pp-picking');
  const p=document.getElementById('seqCopyPrompt'); if(p) p.textContent='';
}

// A pattern was clicked while picking
function seqCopyPick(slot) {
  seqEndCopyPick();
  if(!seqCurrentRam||slot===seqActiveSlot) return; // its own pattern: cancel
  if(seqSlotIsEmpty(seqCurrentRam,slot)) seqCopyGridTo(slot);
  else seqShowCopyDialog(slot);
}

// Writes the grid into target (first copying target into moveTo, if ≥ 0); one Undo step,
// which puts the patterns back as they were. The editor stays on its own pattern.
function seqCopyGridTo(target, moveTo=-1) {
  if(!seqKeepEdits()) return false; // the grid's own pattern keeps its edits too
  const res=seqRamWithCopy(seqCurrentRam,seqGetPatternBytes(),target,moveTo);
  if(res.error){ seqShowStatus(res.error,true); return false; }
  seqPushUndo(true);
  seqCurrentRam=res.ram; ram_dump=res.ram;
  seqRenderPatternPicker(seqCurrentRam);
  seqShowStatus('Wrote the grid into '+seqPatName(target)+
    (moveTo>=0?`, after copying what was there to ${seqPatName(moveTo)}`:''));
  return true;
}

// Small picture of a pattern's grid, like the editor's (rows: voices, columns: steps)
function seqThumbHtml(bytes) {
  const d=seqDecodePatternBytes(bytes), ns=Math.min(32,d.numSteps||16);
  let html=`<div class="seq-thumb" style="grid-template-columns:auto repeat(${ns},1fr)">`;
  for(let v=0;v<SEQ_NV;v++){
    html+=`<span class="seq-thumb-lbl">${SEQ_VLBL[v].trim()}</span>`;
    for(let s=0;s<ns;s++){
      const val=d.grid[v][s];
      const cls=val===SEQ_LOUD?' loud':val===SEQ_SOFT?' soft':val===SEQ_OPEN?' open':'';
      html+=`<span class="seq-thumb-cell${cls}${s%4===0?' beat':''}"></span>`;
    }
  }
  return html+'</div>';
}

// The tip over a pattern's button also shows its grid, as the overwrite dialog does
function seqTipExtra(el) {
  const ch=el.closest('.seq-ch-btn');
  if(ch&&seqCurrentRam){
    const links=seqGetChainLinks(seqCurrentRam,+ch.dataset.chain);
    return links.length?seqChainStripHtml(links):'';
  }
  const btn=el.closest('.seq-pp-btn');
  if(!btn||!seqCurrentRam) return '';
  const bytes=seqReadSlot(seqCurrentRam,+btn.dataset.slot);
  return bytes.length&&!seqPatternInfo(bytes).empty?seqThumbHtml(bytes):'';
}

function seqShowCopyDialog(target) {
  const dialog=document.getElementById('seq_copy_dialog'); if(!dialog) return;
  const bytes=seqReadSlot(seqCurrentRam,target), info=seqPatternInfo(bytes);
  seqCopyTarget=target;
  seqCopyMoveTo=seqNextEmptySlot(seqCurrentRam,target,[seqActiveSlot]);
  const Name=seqPatName(target).replace('p','P');
  document.getElementById('seq_copy_title').textContent=`Overwrite ${Name}?`;
  const names=info.voices.map(v=>SEQ_VNAME[v]);
  document.getElementById('seq_copy_text').textContent=
    `${Name} has ${info.steps} steps of ${names.length>1?names.slice(0,-1).join(', ')+' and '+names.at(-1):names[0]}. `+
    `Writing ${seqActiveSlot>=0?seqPatName(seqActiveSlot)+'\'s':'the'} grid there replaces it`+
    (seqCopyMoveTo>=0?`, unless you copy it to ${seqPatName(seqCopyMoveTo)}, the next empty pattern, first.`:'. There is no empty pattern to copy it to.');
  document.getElementById('seq_copy_thumb').innerHTML=seqThumbHtml(bytes);
  const move=document.getElementById('seq_copy_move');
  move.disabled=seqCopyMoveTo<0;
  move.value=seqCopyMoveTo>=0?`Copy to ${String(seqCopyMoveTo).padStart(2,'0')}, Then Overwrite`:'No Empty Pattern';
  dialog.hidden=false;
  document.getElementById('seq_copy_cancel').focus(); // Return doesn't overwrite by accident
  document.addEventListener('keydown',seqCopyDialogKey,true);
}
function seqHideCopyDialog() {
  const dialog=document.getElementById('seq_copy_dialog'); if(dialog) dialog.hidden=true;
  document.removeEventListener('keydown',seqCopyDialogKey,true);
  seqCopyTarget=seqCopyMoveTo=-1;
}
const seqCopyDialogOpen=()=>{ const d=document.getElementById('seq_copy_dialog'); return !!d&&!d.hidden; };
// While the dialog shows, keys are its own (none reach the page's shortcuts): Escape cancels,
// Tab moves between its buttons, Return or Space presses the focused one
function seqCopyDialogKey(e) {
  e.stopPropagation();
  const buttons=[...document.querySelectorAll('#seq_copy_dialog input[type=button]:not(:disabled)')];
  const at=buttons.indexOf(document.activeElement);
  if(e.key==='Escape') seqHideCopyDialog();
  else if(e.key==='Tab') buttons[(at+(e.shiftKey?-1:1)+buttons.length)%buttons.length].focus();
  else if(e.key==='Enter'||e.key===' ') (buttons[at]||buttons[0]).click();
  else return;
  e.preventDefault();
}
function seqCopyDialogChoose(move) {
  const target=seqCopyTarget, moveTo=move?seqCopyMoveTo:-1;
  seqHideCopyDialog();
  if(target>=0) seqCopyGridTo(target,moveTo);
}

// ─── CHAIN PICKER ────────────────────────────────────────────────────────────

// What the tip over a chain's button says; seqTipExtra adds its patterns' grids
function seqChainTip(chain, links, hasData) {
  return hasData?`Chain ${chain} · ${links.length} link${links.length===1?'':'s'}`:`Chain ${chain}\nEmpty`;
}

// A chain's patterns in the order it plays them, each a small grid over its number, with
// arrows between: left to right, a row after another. As many a row as keeps the whole
// about as wide as a screen, and smaller if it still wouldn't fit in the window.
const SEQ_MINI_W=96, SEQ_MINI_ROW=3; // 32 steps of 3px (16 of 6px); 13 voices of 3px
// k: canvas pixels per CSS pixel at the tip's size (the chain editor shows them twice as big).
// The pictures are kept by pattern bytes, so redrawing the chain's links only draws new ones.
const seqMiniThumbCache=new Map();
function seqMiniThumbSrc(bytes, k=2) {
  const key=k+':'+bytes.join(',');
  let src=seqMiniThumbCache.get(key);
  if(!src){
    src=seqMiniThumbDraw(bytes,k);
    if(seqMiniThumbCache.size>400) seqMiniThumbCache.clear();
    seqMiniThumbCache.set(key,src);
  }
  return src;
}
// The picture's colors, from the stylesheet (--thumb-*), the same as the overwrite dialog's
function seqThumbColors() {
  if(!seqThumbColors.c){
    const cs=getComputedStyle(document.documentElement), c={};
    for(const k of ['off','beat','soft','loud','open']) c[k]=cs.getPropertyValue('--thumb-'+k).trim();
    seqThumbColors.c=c;
  }
  return seqThumbColors.c;
}
function seqMiniThumbDraw(bytes, k) {
  const col=seqThumbColors();
  const d=seqDecodePatternBytes(bytes), ns=Math.min(32,d.numSteps||16), sw=SEQ_MINI_W/ns;
  const c=document.createElement('canvas');
  c.width=SEQ_MINI_W*k; c.height=(SEQ_NV*SEQ_MINI_ROW-1)*k;
  const g=c.getContext('2d');
  for(let v=0;v<SEQ_NV;v++) for(let st=0;st<ns;st++){
    const val=d.grid[v][st];
    g.fillStyle=val===SEQ_LOUD?col.loud:val===SEQ_SOFT?col.soft:val===SEQ_OPEN?col.open:st%4===0?col.beat:col.off;
    g.fillRect(st*sw*k,v*SEQ_MINI_ROW*k,(sw-1)*k,(SEQ_MINI_ROW-1)*k);
  }
  return c.toDataURL();
}
function seqChainStripHtml(links) {
  const srcs={}, empty={};
  const cols=Math.max(1,Math.min(links.length,Math.ceil(Math.sqrt(links.length*0.95))));
  const w=cols*(SEQ_MINI_W+20), h=Math.ceil(links.length/cols)*(SEQ_NV*SEQ_MINI_ROW+26);
  const zoom=Math.min(1,(window.innerWidth-40)/w,(window.innerHeight-60)/h);
  let html=`<div class="seq-chain-strip" style="grid-template-columns:repeat(${cols},auto 20px);zoom:${zoom.toFixed(3)}">`;
  links.forEach((p,i)=>{
    if(!(p in srcs)){
      const bytes=p<100?seqReadSlot(seqCurrentRam,p):new Uint8Array();
      srcs[p]=seqMiniThumbSrc(bytes); empty[p]=seqPatternInfo(bytes).empty;
    }
    html+=`<div class="seq-chain-link"><img src="${srcs[p]}" alt=""><span class="seq-chain-num${empty[p]?' empty':''}">${String(p).padStart(2,'0')}</span></div>`+
      `<span class="seq-chain-arrow">${i<links.length-1?'→':''}</span>`;
  });
  return html+'</div>';
}

function seqRenderChainPicker(ram) {
  const chains=seqAnalyzeChains(ram);
  const info=document.getElementById('seqChInfo');
  if(info) info.dataset.base=chains.filter(c=>c.hasData).length+' with data';
  let html='';
  chains.forEach(({chain,links,hasData})=>{
    const lnkStr=hasData?links.length+' link'+(links.length===1?'':'s'):'—';
    html+=`<button class="seq-ch-btn${hasData?' seq-ch-has':''}" data-chain="${chain}" data-tip="${seqChainTip(chain,links,hasData)}"><span>${chain}</span><span>${lnkStr}</span></button>`;
  });
  const grid=document.getElementById('seqChGrid');
  if(grid) grid.innerHTML=html;
  seqUpdateChainStates(); seqUpdateChainProgress(); seqRenderChainEdit();
}

// The chain picked is lit; the one playing glows; Play and Edit act on the one picked
function seqUpdateChainStates() {
  document.querySelectorAll('.seq-ch-btn').forEach(b=>{
    const n=+b.dataset.chain;
    b.classList.toggle('seq-ch-active',n===seqSelectedChain&&n!==seqPlayingChain);
    b.classList.toggle('seq-ch-playing',n===seqPlayingChain);
  });
  const play=document.getElementById('seqPlayChainBtn'), edit=document.getElementById('seqEditChainBtn');
  const links=seqCurrentRam&&seqSelectedChain>0?seqGetChainLinks(seqCurrentRam,seqSelectedChain):[];
  if(play){
    seqShowPlaying(play,seqChainMode);
    play.disabled=!seqChainMode&&!links.length;
  }
  if(edit){
    edit.value=seqChainEditing?'Done':'Edit';
    edit.classList.toggle('loop_active',seqChainEditing);
    edit.disabled=!seqCurrentRam||seqSelectedChain<1;
  }
}

// Beside the heading: how many chains have links, and where the one playing is
function seqUpdateChainProgress() {
  const el=document.getElementById('seqChInfo');
  if(el) el.textContent=el.dataset.base||'';
  // Where the chain playing is: in the links' panel (Play opens it), after the count
  const pr=document.getElementById('seqChProgress');
  if(pr) pr.textContent=!(seqChainMode&&seqChainLinks.length>0)?'':
    seqChainLinkIdx>=0?`Playing chain ${seqPlayingChain}: link ${seqChainLinkIdx+1} of ${seqChainLinks.length}, ${seqPatName(seqChainLinks[seqChainLinkIdx])}.`
      :`Playing chain ${seqPlayingChain}: its link playing was removed; link ${seqChainNextIdx+1} of ${seqChainLinks.length} is next.`;
  const playingHere=seqChainMode&&seqPlayingChain===seqSelectedChain;
  document.querySelectorAll('#seqChLinks .seq-chain-link[data-i]').forEach(l=>
    l.classList.toggle('playing',playingHere&&+l.dataset.i===seqChainLinkIdx));
  if(playingHere) seqChainCursor(seqPlayStep);
}

// The chain playing moves on a link at the end of a pattern (after the last, the first, as
// the Luma-1 does); returns the pattern to play
function seqChainAdvance() {
  const n=seqChainLinks.length;
  seqChainLinkIdx=seqChainNextIdx>=0?seqChainNextIdx%n:(seqChainLinkIdx+1)%n;
  seqChainNextIdx=-1;
  return seqChainLinks[seqChainLinkIdx];
}

function seqStartChainPlay() {
  if(!seqCurrentRam||seqSelectedChain<1) return;
  const links=seqGetChainLinks(seqCurrentRam,seqSelectedChain);
  if(!links.length){seqShowStatus('Chain '+seqSelectedChain+' is empty');return;}
  if(seqPlaying) seqStopPlay();
  if(!seqKeepEdits()) return;
  seqChainMode=true; seqChainLinks=links; seqChainLinkIdx=0; seqChainNextIdx=-1; seqPlayingChain=seqSelectedChain;
  seqLoadSlotIntoEditor(seqCurrentRam,links[0]);
  seqStartPlay();
  seqUpdateChainStates(); seqUpdateChainProgress();
  if(!seqChainEditing) seqSetChainEditing(true,false); // its links open, the playing one lit; the page stays put
}

function seqStopChainPlay() {
  seqChainMode=false; seqChainLinks=[]; seqChainLinkIdx=0; seqChainNextIdx=-1; seqPlayingChain=-1;
  if(seqPlaying) seqStopPlay();
  seqUpdateChainStates(); seqUpdateChainProgress();
  seqSetChainEditing(false); // stopping a chain closes its links
}

// ─── EDITING A CHAIN ─────────────────────────────────────────────────────────
// Edit opens the picked chain's links under the Chains row: a picture of each link's pattern
// over its number, then empty links to drop onto. Patterns are dragged up from Pattern
// Selection; links are dragged to move them; Delete removes the one clicked. Each change is
// one Undo step (it puts the patterns back, as Write Grid to Other Pattern's does).

// scroll: bring the Chains row up near the top (Edit does; Play doesn't, so the grid stays in view)
function seqSetChainEditing(on, scroll=true) {
  seqChainEditing=!!on&&!!seqCurrentRam&&seqSelectedChain>0;
  seqChainSel=-1;
  document.querySelectorAll('.seq-pp-btn').forEach(b=>{ b.draggable=seqChainEditing; });
  document.getElementById('pattern_editor_tab')?.classList.toggle('seq-chain-editing',seqChainEditing);
  seqUpdateChainStates(); seqRenderChainEdit();
  if(seqChainEditing&&scroll){
    // the Chains row near the top, so its links and Pattern Selection are both in view
    const h=document.getElementById('seqChHeading'), bar=document.querySelector('.top-bar');
    if(h) window.scrollTo({top:window.scrollY+h.getBoundingClientRect().top-(bar?bar.offsetHeight:0)-8,behavior:'smooth'});
  }
}

const SEQ_EDIT_ZOOM=2; // the chain editor's pictures: twice the tip's
function seqChainEditCols(wrap) {
  return Math.max(1,Math.floor((wrap.clientWidth+1)/(SEQ_MINI_W*SEQ_EDIT_ZOOM+20)));
}
function seqRenderChainEdit() {
  const box=document.getElementById('seqChEdit'), wrap=document.getElementById('seqChLinks');
  if(!box||!wrap) return;
  box.hidden=!seqChainEditing;
  if(!seqChainEditing){ wrap.innerHTML=''; return; }
  const links=seqGetChainLinks(seqCurrentRam,seqSelectedChain);
  if(seqChainSel>=links.length) seqChainSel=links.length-1;
  const cols=seqChainEditCols(wrap);
  // empty links to the end of the row (a whole row when it's full), up to 99 in all
  const empties=Math.min(SEQ_CHAIN_MAX-links.length,cols-links.length%cols);
  wrap.style.gridTemplateColumns=`repeat(${cols},auto 20px)`;
  const srcs={}, empty={}, ns={};
  let html='';
  links.forEach((p,i)=>{
    if(!(p in srcs)){
      const bytes=seqReadSlot(seqCurrentRam,p);
      srcs[p]=seqMiniThumbSrc(bytes,2*SEQ_EDIT_ZOOM); empty[p]=seqPatternInfo(bytes).empty;
      ns[p]=Math.min(32,seqDecodePatternBytes(bytes).numSteps||16); // as the picture has
    }
    html+=`<div class="seq-chain-link${i===seqChainSel?' selected':''}" draggable="true" data-i="${i}" data-ns="${ns[p]}" data-tip="Link ${i+1}: ${seqPatName(p)}">`+
      `<div class="seq-ch-pic"><img src="${srcs[p]}" alt="" draggable="false"><div class="seq-ch-cursor"></div></div><span class="seq-chain-num${empty[p]?' empty':''}">${String(p).padStart(2,'0')}</span></div>`+
      `<span class="seq-chain-arrow">${i<links.length-1?'→':''}</span>`;
  });
  for(let k=0;k<empties;k++)
    html+=`<div class="seq-chain-link seq-ch-slot" data-end="1"><div class="seq-ch-slot-box"></div><span class="seq-chain-num empty">&nbsp;&nbsp;</span></div><span class="seq-chain-arrow"></span>`;
  wrap.innerHTML=html;
  const count=document.getElementById('seqChCount');
  if(count) count.textContent=`Chain ${seqSelectedChain}: ${links.length} of ${SEQ_CHAIN_MAX} links.`;
  seqUpdateChainProgress();
}

// Store a chain's new links: one Undo step; the chain playing plays them from the next pattern
// `follow` says where a link went (its new index, or -1 when it was deleted), so the chain
// playing goes on from the same place: the next pattern is the one after it, as it was. When the
// link playing (or the one to play next) is deleted, the next is the one that came after it,
// which is now at `gone` (wrapping to the first after the last).
function seqSetChainLinks(links, sel=-1, follow=i=>i, gone=-1) {
  if(!seqCurrentRam||seqSelectedChain<1) return;
  seqPushChainUndo(seqSelectedChain);
  seqCurrentRam=ram_dump=seqRamWithChain(seqCurrentRam,seqSelectedChain,links);
  if(seqChainMode&&seqPlayingChain===seqSelectedChain){
    if(!links.length) seqStopChainPlay();
    else {
      const old=seqChainLinkIdx, after=gone>=0?gone%links.length:0;
      seqChainLinks=links.slice();
      if(old>=0){
        const now=follow(old);
        // deleted: nothing lit until the next pattern
        if(now<0){ seqChainLinkIdx=-1; seqChainNextIdx=after; }
        else seqChainLinkIdx=now;
      } else if(seqChainNextIdx>=0){
        const now=follow(seqChainNextIdx);
        seqChainNextIdx=now<0?after:now;
      }
    }
  }
  seqChainSel=sel;
  seqRenderChainPicker(seqCurrentRam);
}

// A drop: a pattern (from Pattern Selection) or a link (moved) onto link `at` (-1: the end)
function seqChainDrop(what, at) {
  const links=seqGetChainLinks(seqCurrentRam,seqSelectedChain);
  if(what.slot!==undefined){
    if(links.length>=SEQ_CHAIN_MAX){ seqShowStatus(`Chain ${seqSelectedChain} is full: ${SEQ_CHAIN_MAX} links`,true); return; }
    const i=at<0?links.length:at;
    links.splice(i,0,what.slot);
    seqSetChainLinks(links,i,k=>k>=i?k+1:k);
  } else if(what.link!==undefined){
    const from=what.link, to=at<0?links.length-1:Math.min(at,links.length-1);
    if(from===to){ seqChainSel=from; seqRenderChainEdit(); return; }
    const [p]=links.splice(from,1);
    links.splice(to,0,p);
    seqSetChainLinks(links,to,k=>k===from?to:(from<k&&k<=to)?k-1:(to<=k&&k<from)?k+1:k);
  }
}
function seqChainDeleteSel() {
  const links=seqGetChainLinks(seqCurrentRam,seqSelectedChain);
  if(seqChainSel<0||seqChainSel>=links.length) return;
  // The Luma-1 can't play a chain with no links (an end mark in link 1 never lets it out of
  // its loop looking for the first link), so the last one stays: drop another onto it instead
  if(links.length===1){ seqShowStatus('A chain keeps at least one link: drop another pattern into the chain, then delete this one',true); return; }
  const i=seqChainSel;
  links.splice(i,1);
  seqSetChainLinks(links,Math.min(i,links.length-1),k=>k===i?-1:k>i?k-1:k,i);
}

function seqInitChainEdit() {
  const wrap=document.getElementById('seqChLinks');
  const tipHide=()=>{ const t=document.getElementById('seq-tip'); if(t) t.style.display='none'; };
  const clearDrop=()=>document.querySelectorAll('#seqChLinks .drop-here').forEach(e=>e.classList.remove('drop-here'));
  document.addEventListener('dragstart',e=>{
    if(!seqChainEditing) return;
    const pp=e.target.closest?.('.seq-pp-btn'), link=e.target.closest?.('#seqChLinks .seq-chain-link[data-i]');
    if(pp){ e.dataTransfer.setData('text/plain','pattern:'+pp.dataset.slot); e.dataTransfer.effectAllowed='copy'; }
    else if(link){ e.dataTransfer.setData('text/plain','link:'+link.dataset.i); e.dataTransfer.effectAllowed='move'; }
    else return;
    tipHide();
  });
  document.addEventListener('dragend',clearDrop);
  if(!wrap) return;
  const target=e=>e.target.closest?.('.seq-chain-link');
  wrap.addEventListener('dragover',e=>{
    const t=target(e); if(!t) return;
    e.preventDefault();
    if(!t.classList.contains('drop-here')){ clearDrop(); t.classList.add('drop-here'); }
  });
  wrap.addEventListener('dragleave',e=>{ if(!wrap.contains(e.relatedTarget)) clearDrop(); });
  wrap.addEventListener('drop',e=>{
    const t=target(e); clearDrop();
    if(!t) return;
    e.preventDefault();
    const [kind,n]=(e.dataTransfer.getData('text/plain')||'').split(':');
    const at=t.dataset.i!==undefined?+t.dataset.i:-1;
    if(kind==='pattern') seqChainDrop({slot:+n},at);
    else if(kind==='link') seqChainDrop({link:+n},at);
  });
  wrap.addEventListener('click',e=>{
    const t=e.target.closest('.seq-chain-link[data-i]');
    seqChainSel=t?+t.dataset.i:-1;
    wrap.querySelectorAll('.seq-chain-link[data-i]').forEach(l=>l.classList.toggle('selected',+l.dataset.i===seqChainSel));
  });
  let w=0;
  new ResizeObserver(()=>{ if(seqChainEditing&&wrap.clientWidth!==w){ w=wrap.clientWidth; seqRenderChainEdit(); } }).observe(wrap);
}

// Pattern Selection's buttons are the size of the grid's tiles, as many a row as fit
function seqSizePatternTiles() {
  const cell=document.getElementById('seqc_0_0'), grid=document.getElementById('seqPpGrid');
  if(!cell||!grid) return;
  const r=cell.getBoundingClientRect(); if(!r.width) return;
  grid.style.setProperty('--seq-tile-w',r.width+'px');
  grid.style.setProperty('--seq-tile-h',r.height+'px');
}

// ─── HEX DUMP ────────────────────────────────────────────────────────────────

function seqH2(n){return n.toString(16).toUpperCase().padStart(2,'0');}
function seqH4(n){return n.toString(16).toUpperCase().padStart(4,'0');}

function seqDescEvt(b0,ER,DR){
  const parts=[];
  if(DR){
    const hf=(DR>>5)&3,cl=(DR>>7)&1,bsc=DR&0x1F;
    const bv=bsc%3,sv=Math.floor(bsc/3)%3,cv=Math.floor(bsc/9)%3;
    if(bv) parts.push(`<span class="seq-ev-v">${bv===2?'BAS!':'BAS.'}</span>`);
    if(sv) parts.push(`<span class="seq-ev-v">${sv===2?'SNR!':'SNR.'}</span>`);
    if(hf===1)parts.push('<span class="seq-ev-v">HH.</span>');
    else if(hf===2)parts.push('<span class="seq-ev-v">HH!</span>');
    else if(hf===3)parts.push('<span class="seq-ev-v">HHo</span>');
    if(cl) parts.push('<span class="seq-ev-v">RS</span>');
    if(cv) parts.push(`<span class="seq-ev-v">${cv===2?'CBS!':'CBS.'}</span>`);
  }
  if(ER){
    const clp=(ER>>6)&1,cw=(ER>>5)&1,tct=ER&0x1F;
    const tv=tct%3,cgv=Math.floor(tct/3)%3,tmv=Math.floor(tct/9)%3;
    if(clp) parts.push('<span class="seq-ev-v">CLP</span>');
    if(cw)  parts.push('<span class="seq-ev-v">CWB</span>');
    if(tv===2)parts.push('<span class="seq-ev-v">T.HI</span>');
    else if(tv===1)parts.push('<span class="seq-ev-v">T.LO</span>');
    if(cgv===2)parts.push('<span class="seq-ev-v">C.HI</span>');
    else if(cgv===1)parts.push('<span class="seq-ev-v">C.LO</span>');
    if(tmv)parts.push(`<span class="seq-ev-v">${tmv===2?'TMB!':'TMB.'}</span>`);
  }
  return parts.join(' ');
}

function seqEncodeAndShow(ram, slot, bytes) {
  const div=document.getElementById('seqHexContent');
  if(!div) return;
  if(!bytes||!bytes.length){div.innerHTML='<span style="color:#666">No pattern data</span>';return;}
  const baseAddr=slot<100?seqR16(ram,SEQ_TABLE_OFF+slot*2):SEQ_HEAP_BASE;
  const ns=seqPatternSteps(bytes);
  let html=`<div class="note seq-hex-stitle">Slot ${slot.toString().padStart(2,'0')} — ${bytes.length} bytes @ ${seqH4(baseAddr)}h — ${ns} steps (${seqPatternTicks(bytes)} ticks)</div>`;

  // Event-by-event decode
  let abs_tick=0, i=0, evNum=0;
  while(i<bytes.length){
    const b0=bytes[i++];
    const hasE=(b0&0x40)!==0,hasD=(b0&0x80)!==0,delta=b0&0x3F;
    const rstep=Math.round(abs_tick/SEQ_AUTO_CORR), off=abs_tick-rstep*SEQ_AUTO_CORR;
    const step=rstep%ns;
    let ER=0,DR=0;
    const byteSpan=`<span class="seq-b0c">${seqH2(b0)}</span>`;
    let extraBytes='';
    if(!hasE&&!hasD&&i<bytes.length) extraBytes+=` <span class="seq-ev-empty">${seqH2(bytes[i++])}</span>`;
    if(hasE&&i<bytes.length){ER=bytes[i++];extraBytes+=` <span class="seq-bec">${seqH2(ER)}</span>`;}
    if(hasD&&i<bytes.length){DR=bytes[i++];extraBytes+=` <span class="seq-bdc">${seqH2(DR)}</span>`;}
    const desc=seqDescEvt(b0,ER,DR);
    const hasDrums=desc.length>0;
    html+=`<div class="seq-ev-row${hasDrums?'':' seq-ev-empty'}">
      <span class="seq-ev-addr">${seqH4(baseAddr+evNum)}h</span>
      <span class="seq-ev-bytes">${byteSpan}${extraBytes}</span>
      <span class="seq-ev-meta">δ=${delta} abs=${abs_tick} step ${step+1}${off?(off>0?' +':' ')+off:''}</span>
      <span>${desc}</span>
    </div>`;
    abs_tick+=delta+1; evNum+=(hasE&&hasD)?3:2;
  }
  div.innerHTML=html;
}

// ─── RAM FILE I/O ─────────────────────────────────────────────────────────────

function seqInsertPattern(ramArr, slot, pb) {
  const TABLE_OFF=SEQ_TABLE_OFF;
  // Read current pattern boundaries
  const oldStart=seqR16(ramArr,TABLE_OFF+slot*2);
  const oldEnd=seqR16(ramArr,TABLE_OFF+slot*2+2);
  const oldSize=oldEnd-oldStart;
  const newSize=pb.length;
  const delta=newSize-oldSize;
  // Pattern memory ends at BFFF; the heap end pointer may reach C000 (ROM out-of-memory test 8386)
  const heapEnd=seqR16(ramArr,TABLE_OFF+200);
  if(heapEnd+delta>SEQ_RAM_BASE+0x2000)
    throw new Error(`not enough pattern memory: needs ${newSize} bytes, ${SEQ_RAM_BASE+0x2000-heapEnd+oldSize} available for this slot`);

  // Convert RAM to flat array for splice
  let data=Array.from(ramArr);
  const heapOff=oldStart-SEQ_RAM_BASE;
  data.splice(heapOff,oldSize,...Array.from(pb));

  // The table is 101 contiguous pointers (slot k = ptr[k]..ptr[k+1], ptr[100] = heap end).
  // Shift every pointer after this slot's start; this slot's own start stays put
  // (comparing addresses would also move it when the slot is empty, start == end).
  for(let k=slot+1;k<=100;k++){
    const off2=TABLE_OFF+k*2;
    const pk=seqR16(ramArr,off2)+delta;
    data[off2]=(pk&0xFF); data[off2+1]=(pk>>8)&0xFF;
  }

  // Always the whole 8 KB: a shorter pattern frees bytes at the end (zeros), a longer
  // one pushes them off it
  return seqFullRam(data.slice(0,8192));
}

// A Luma-1 patterns RAM image is 8 KB. Writing a shorter pattern into a slot used to leave
// it short (6 bytes shorter, say), and such an image was saved and sent as it was; it is
// filled out with zeros to 8 KB, as writing into a slot now does.
const SEQ_RAM_SIZE=8192;
function seqFullRam(bytes) {
  const ram=new Uint8Array(SEQ_RAM_SIZE);
  ram.set(bytes.length>SEQ_RAM_SIZE?bytes.slice(0,SEQ_RAM_SIZE):bytes);
  return ram;
}
// An image a little short of 8 KB, from that bug: still a patterns RAM (its marker at 53)
function seqShortRam(bytes) {
  return bytes.length<SEQ_RAM_SIZE&&bytes.length>=SEQ_RAM_SIZE-1024&&bytes[53]===0x5A;
}

// ─── COPYING BETWEEN SLOTS ───────────────────────────────────────────────────
// Pure functions on a RAM image (they never change the one passed in), so the tests can
// check every byte: pattern-slot bytes are ptr[k]..ptr[k+1] in the table at SEQ_TABLE_OFF.

// How far the patterns may reach: the Luma-1's ram_top (BFFFh, its 8 KB) + 1, as the firmware's
// own memory-full checks allow (LM-1 Rev 3.1: sub_8378 before writing a pattern, loc_8806 before
// copying one). Above the heap end is free: recording moves the patterns after the one it records
// into up to ram_top and records into the gap. The program's own RAM (its variables, and the stack
// at A07Ch) is below the pattern table.
const SEQ_RAM_END=0xC000;

function seqReadSlot(ram, slot) {
  const start=seqR16(ram,SEQ_TABLE_OFF+slot*2), end=seqR16(ram,SEQ_TABLE_OFF+slot*2+2);
  return end>start?ram.slice(start-SEQ_RAM_BASE,end-SEQ_RAM_BASE):new Uint8Array(0);
}
function seqHeapEnd(ram) { return seqR16(ram,SEQ_TABLE_OFF+200); }
function seqHeapFree(ram) { return SEQ_RAM_END-seqHeapEnd(ram); }

// Would writing pb into the slot keep every pattern below the Luma-1's ram_top?
function seqFits(ram, slot, pb) {
  return seqHeapEnd(ram)+pb.length-seqReadSlot(ram,slot).length<=SEQ_RAM_END;
}

// Empty: nothing to play (no bytes, or only rests, as Clear Grid leaves it)
function seqSlotIsEmpty(ram, slot) { return seqPatternInfo(seqReadSlot(ram,slot)).empty; }

// The first empty slot after `from` (going round past 99 to 00), not one of `skip`; −1 if none
function seqNextEmptySlot(ram, from, skip=[]) {
  for(let i=1;i<100;i++){
    const k=(from+i)%100;
    if(!skip.includes(k)&&seqSlotIsEmpty(ram,k)) return k;
  }
  return -1;
}

// The RAM with pb written into `target`; with moveTo ≥ 0, what was in target is first copied
// into moveTo (which must be empty). {ram} or {error}, the RAM passed in unchanged either way.
function seqRamWithCopy(ram, pb, target, moveTo=-1) {
  const ok=k=>Number.isInteger(k)&&k>=0&&k<100;
  if(!ok(target)) return {error:'No such pattern: '+target};
  if(moveTo!==-1&&(!ok(moveTo)||moveTo===target)) return {error:'No such pattern: '+moveTo};
  if(moveTo>=0&&!seqSlotIsEmpty(ram,moveTo)) return {error:`Pattern ${String(moveTo).padStart(2,'0')} isn't empty`};
  let r=ram;
  if(moveTo>=0){
    const old=seqReadSlot(r,target);
    if(!seqFits(r,moveTo,old)) return {error:'Not enough room in the Luma-1\'s pattern memory for both'};
    r=seqInsertPattern(r,moveTo,old);
  }
  if(!seqFits(r,target,pb)) return {error:'Not enough room in the Luma-1\'s pattern memory for it'};
  return {ram:seqInsertPattern(r,target,pb)};
}

// ─── STATUS ──────────────────────────────────────────────────────────────────

function seqShowStatus(msg, isErr) {
  const el=document.getElementById('seqStatus');
  if(!el) return;
  el.textContent=el.title=msg;
  el.style.color=isErr?'rgb(255,100,80)':'rgb(100,220,120)';
  clearTimeout(seqShowStatus._t);
  seqShowStatus._t=setTimeout(()=>{if(el) el.textContent=el.title='';},4000);
}

// ─── UNDO ────────────────────────────────────────────────────────────────────

// Every edit to the grid (steps, nudges, ratchets, shuffle, length, Clear Grid, Quantize,
// picking a pattern, Autopilot) saves the state before it, so Undo and Redo can step through.
const SEQ_UNDO_MAX = 100;
let seqUndoStack = [], seqRedoStack = [];

// withRam: the step also puts the patterns back (Write Grid to Other Pattern changes them)
function seqSnapshot(withRam=false) {
  return {
    ...(withRam?{ram:seqCurrentRam}:{}),
    steps: seqSteps.map(r=>r.slice()), shifts: seqShifts.map(r=>r.slice()),
    ratchet: seqRatchet.map(r=>r.slice()), shuffle: seqRowShuffle.map(x=>({...x})),
    ns: seqNS, lenAdjust: seqLenAdjust, extraE: new Map(seqExtraE), longPattern: seqLongPattern,
    slot: seqActiveSlot, slotBytes: seqSlotBytes, loadedBytes: seqLoadedBytes, bpm: seqBpm,
    ap: typeof apGen!=='undefined' ? {gen:apGen, shuffle:apShuffle, ratchet:apRatchet, nudge:apNudge, groove:apGroove} : null,
  };
}
function seqRestore(snap) {
  if(snap.ram){
    seqCurrentRam=ram_dump=new Uint8Array(snap.ram);
    seqRenderPatternPicker(seqCurrentRam);
    seqRenderChainPicker(seqCurrentRam); // a chain edit's step puts the chain back
    if(seqChainMode&&seqPlayingChain>0){
      const links=seqGetChainLinks(seqCurrentRam,seqPlayingChain);
      if(!links.length) seqStopChainPlay();
      else {
        seqChainLinks=links; seqChainLinkIdx=Math.min(seqChainLinkIdx,links.length-1);
        if(seqChainNextIdx>=0) seqChainNextIdx=Math.min(seqChainNextIdx,links.length-1);
        seqUpdateChainProgress();
      }
    }
  }
  for(let v=0;v<SEQ_NV;v++){ seqSteps[v]=snap.steps[v].slice(); seqShifts[v]=snap.shifts[v].slice(); seqRatchet[v]=snap.ratchet[v].slice(); }
  seqRowShuffle=snap.shuffle.map(x=>({...x}));
  seqExtraE=new Map(snap.extraE); seqLongPattern=snap.longPattern;
  seqActiveSlot=snap.slot; seqSlotBytes=snap.slotBytes;
  seqLoadedBytes=snap.loadedBytes!==undefined?snap.loadedBytes:snap.slotBytes; // (older saved work has none)
  if(snap.ap){ apGen=snap.ap.gen; apShuffle=snap.ap.shuffle; apRatchet=snap.ap.ratchet; apNudge=snap.ap.nudge; apGroove=snap.ap.groove; apUpdateControls(); }
  seqSetStepCount(snap.ns);
  seqLenAdjust=snap.lenAdjust;
  seqSetBpm(snap.bpm);
  seqUpdatePickerStates();
}
// Call before changing the grid
function seqPushUndo(withRam=false) {
  seqUndoStack.push(seqSnapshot(withRam));
  if(seqUndoStack.length>SEQ_UNDO_MAX) seqUndoStack.shift();
  seqRedoStack=[];
  seqUpdateUndoButtons();
}
// A chain edit's step holds just that chain's 100 bytes: undoing it changes nothing else (not
// the grid, which may be playing another pattern by then, nor patterns kept since)
function seqChainStep(n) {
  const off=SEQ_CHAIN_BASE+(n-1)*100;
  return {chain:n, chainBytes:seqCurrentRam.slice(off,off+100)};
}
function seqPushChainUndo(n) {
  seqUndoStack.push(seqChainStep(n));
  if(seqUndoStack.length>SEQ_UNDO_MAX) seqUndoStack.shift();
  seqRedoStack=[];
  seqUpdateUndoButtons();
}
function seqRestoreChain(snap) {
  const n=snap.chain, ram=new Uint8Array(seqCurrentRam);
  ram.set(snap.chainBytes,SEQ_CHAIN_BASE+(n-1)*100);
  seqCurrentRam=ram_dump=ram;
  if(seqChainMode&&seqPlayingChain===n){
    const links=seqGetChainLinks(ram,n);
    if(!links.length) seqStopChainPlay();
    else {
      // the link lit is one with the pattern playing, the nearest to where it was
      const was=seqChainLinkIdx, p=seqPlayingSlot;
      let best=-1;
      links.forEach((x,j)=>{ if(x===p&&(best<0||Math.abs(j-was)<Math.abs(best-was))) best=j; });
      seqChainLinks=links;
      if(was>=0) seqChainLinkIdx=best>=0?best:Math.min(was,links.length-1);
      else seqChainNextIdx=Math.min(Math.max(seqChainNextIdx,0),links.length-1);
    }
  }
  seqRenderChainPicker(ram);
}

function seqUndo() {
  if(!seqUndoStack.length) return;
  const snap=seqUndoStack.pop();
  if(snap.chain){
    seqRedoStack.push(seqChainStep(snap.chain)); seqRestoreChain(snap);
    seqUpdateUndoButtons(); seqShowStatus('Undo'); return;
  }
  seqRedoStack.push(seqSnapshot(!!snap.ram));
  seqRestore(snap);
  seqUpdateUndoButtons();
  seqShowStatus('Undo');
}
function seqRedo() {
  if(!seqRedoStack.length) return;
  const snap=seqRedoStack.pop();
  if(snap.chain){
    seqUndoStack.push(seqChainStep(snap.chain)); seqRestoreChain(snap);
    seqUpdateUndoButtons(); seqShowStatus('Redo'); return;
  }
  seqUndoStack.push(seqSnapshot(!!snap.ram));
  seqRestore(snap);
  seqUpdateUndoButtons();
  seqShowStatus('Redo');
}
// New patterns from the Luma-1 or a file: the old grid belongs to other patterns, so start over
function seqResetUndo() {
  seqUndoStack=[]; seqRedoStack=[];
  seqUpdateUndoButtons();
}
// The note under the grid is lit while the grid differs from its pattern as loaded
function seqGridEdited() {
  if(seqActiveSlot<0||!seqLoadedBytes) return false;
  const pb=seqGetPatternBytes();
  return pb.length!==seqLoadedBytes.length||pb.some((b,i)=>b!==seqLoadedBytes[i]);
}
function seqUpdateEditNote() {
  document.getElementById('seqEditNote')?.classList.toggle('edited',seqGridEdited());
}
function seqUpdateUndoButtons() {
  const u=document.getElementById('seqUndoBtn'), r=document.getElementById('seqRedoBtn');
  if(u) u.disabled=!seqUndoStack.length;
  if(r) r.disabled=!seqRedoStack.length;
  // Every edit saves an Undo step before it changes the grid: look once it has
  cancelAnimationFrame(seqUpdateUndoButtons._f);
  seqUpdateUndoButtons._f=requestAnimationFrame(seqUpdateEditNote);
  if(typeof autosaveNoteChange==='function') autosaveNoteChange(); // the grid changed: keep it
}

// ─── PUBLIC API (called by luma.tools) ───────────────────────────────────────

// Called by luma_midi.js when a RAM dump arrives (or file is loaded)
function seqOnRamReceived(ramData, source='') {
  const prev=seqCurrentRam;
  seqRamSource=source;
  seqEndCopyPick(); seqHideCopyDialog(); // they were about the old patterns
  seqCurrentRam=seqFullRam(new Uint8Array(ramData));
  // (one saved short by the old bug; ram_dump is what Save and Write send)
  if(ram_dump&&ram_dump.length<SEQ_RAM_SIZE) ram_dump=seqCurrentRam;
  seqResetUndo();
  const same=!!prev&&prev.length===seqCurrentRam.length&&prev.every((b,i)=>b===seqCurrentRam[i]);
  seqRenderChainPicker(seqCurrentRam);
  seqRenderPatternPicker(seqCurrentRam);
  seqShowRamName();
  // Auto-load slot 00 (or first non-empty)
  const analysis=seqAnalyzeRam(seqCurrentRam);
  const first=analysis.find(s=>s.hasData);
  if(first) seqLoadSlotIntoEditor(seqCurrentRam, first.slot===0?0:first.slot);
  else { seqClearGrid(); seqUpdatePickerStates(); }
  // Loading a file with the same patterns changes nothing on screen, so say so
  const n=analysis.filter(s=>s.hasData).length;
  seqShowStatus('Loaded '+(source||'patterns')+' — '+n+' patterns'+
    (first?', showing pattern '+String(first.slot).padStart(2,'0'):'')+
    (same?' · same patterns as before':''));
}

// Empty grid, not tied to a slot (CLR, or RAM with no patterns)
function seqClearGrid() {
  for(let v=0;v<SEQ_NV;v++) for(let s=0;s<32;s++){seqSteps[v][s]=SEQ_OFF;seqShifts[v][s]=0;seqRatchet[v][s]=1;}
  seqRowShuffle=seqRowShuffle.map(()=>({res:16,pct:50}));
  seqLenAdjust=0; seqExtraE=new Map(); seqLongPattern=null;
  seqActiveSlot=-1; seqSlotBytes=seqLoadedBytes=null; seqBuildGrid();
  seqUpdateEditNote();
}

// Clear Grid: asks, then removes every hit but keeps the slot, length and shuffle,
// so saving or writing to the Luma-1 stores the empty pattern in its slot
function seqClearPattern() {
  const name=seqActiveSlot>=0?'pattern '+String(seqActiveSlot).padStart(2,'0'):'this pattern';
  if(!confirm(`Remove all events from ${name}?`)) return false;
  seqPushUndo();
  for(let v=0;v<SEQ_NV;v++) for(let s=0;s<32;s++){seqSteps[v][s]=SEQ_OFF;seqShifts[v][s]=0;seqRatchet[v][s]=1;}
  seqExtraE=new Map(); seqLongPattern=null;
  seqBuildGrid();
  seqShowStatus('Cleared '+name);
  return true;
}

// Just the bank's name: "default bank: Pseudo-Factory Patts" → "Pseudo-Factory Patts",
// "Grooves.bin" → "Grooves"; read from the Luma-1, "Read from Luma-1"
function seqBankName(source) {
  if(!source) return 'Unnamed';
  const name=source.replace(/^default bank:\s*/,'').replace(/\.(bin|syx)$/i,'');
  return name.charAt(0).toUpperCase()+name.slice(1);
}

// The pattern file's source, kept in view (the status message fades) and flashed when new RAM arrives
function seqShowRamName() {
  const el=document.getElementById('seqRamName');
  if(!el) return;
  el.textContent=seqBankName(seqRamSource);
  el.title='Patterns: '+(seqRamSource||'unnamed');
  el.classList.remove('seq-ram-flash');
  void el.offsetWidth; // restart the animation
  el.classList.add('seq-ram-flash');
}

// Load the default pattern bank, unless RAM arrived from the Luma-1 or a file in the meantime
function seqLoadDefaultRam() {
  try {
    const def=window.LUMA_DEFAULT_RAM;
    if(!def) throw new Error('data/default_ram.js not loaded');
    const ram=Uint8Array.from(atob(def.base64),c=>c.charCodeAt(0));
    if(ram.length!==8192||ram[53]!==0x5A) throw new Error('not a Luma-1 RAM image');
    if(seqCurrentRam||ram_dump) return;
    ram_dump=ram; // so Write Patterns to Luma-1 / Save Patterns work on it too
    seqOnRamReceived(ram,'default bank: '+def.name);
    if(typeof autosaveMarkClean==='function') autosaveMarkClean('ram'); // where a new page starts: nothing to keep
    seqShowStatus(`Default pattern bank "${def.name}" loaded — Read Patterns from Luma-1 or Load Patterns to replace it`);
  } catch(e) {
    console.warn('Default pattern bank not loaded:', e.message);
  }
}

// Encodes the grid into a RAM slot; false if the user declines shortening a long pattern
function seqWriteSlot(slot) {
  if(seqLongPattern&&seqLongPattern.slot===slot&&
     !confirm(`Pattern ${String(slot).padStart(2,'0')} is ${seqLongPattern.steps} steps long, but the editor holds only ${seqNS}. Write the shortened version over it?`)) return false;
  const pb=seqGetPatternBytes();
  if(!seqFits(seqCurrentRam,slot,pb)){
    seqShowStatus(`Pattern ${String(slot).padStart(2,'0')} doesn't fit: the Luma-1's pattern memory is full`,true);
    return false;
  }
  let modRam;
  try { modRam=seqInsertPattern(new Uint8Array(seqCurrentRam),slot,pb); }
  catch(e) { seqShowStatus('Not written: '+e.message,true); return false; }
  seqCurrentRam=modRam;
  // Update shared ram_dump for luma_midi.js writeRAMToDevice()
  ram_dump=modRam;
  if(seqLongPattern&&seqLongPattern.slot===slot) seqLongPattern=null;
  seqActiveSlot=slot; seqSlotBytes=pb; // the grid now is this slot
  seqRenderPatternPicker(seqCurrentRam);
  seqUpdatePickerStates();
  seqEncodeAndShow(seqCurrentRam,slot,pb);
  return true;
}

// Before the editor shows another pattern: the grid's edits go into their slot, so going
// back to it finds them. Shortening a pattern longer than 32 steps is asked first (ask),
// or, mid-play, not done. False if declined.
function seqKeepEdits(ask=true) {
  if(!seqHasUnwrittenEdits()) return true;
  const slot=seqActiveSlot, name='pattern '+String(slot).padStart(2,'0');
  if(seqLongPattern&&seqLongPattern.slot===slot&&!ask){
    seqShowStatus(`Your edits to ${name} were not kept: it is ${seqLongPattern.steps} steps long, and keeping them would shorten it`,true);
    return true;
  }
  return seqWriteSlot(slot);
}

function seqHasUnwrittenEdits() {
  if(!seqCurrentRam||seqActiveSlot<0||!seqSlotBytes) return false;
  const pb=seqGetPatternBytes();
  return pb.length!==seqSlotBytes.length||pb.some((b,i)=>b!==seqSlotBytes[i]);
}

// Before the RAM leaves the page (Save Patterns, Write Patterns to Luma-1),
// writes grid edits into their slot, so what's saved is what's on screen.
// False if the user declined, and the RAM should not be sent.
function seqCommitEdits() {
  if(!seqHasUnwrittenEdits()) return true;
  const slot=seqActiveSlot;
  if(!seqWriteSlot(slot)) return false;
  seqShowStatus('Wrote your edits into pattern '+String(slot).padStart(2,'0'));
  return true;
}

// Called from .bin file upload
function seqLoadBinFile(bytes, name='') {
  try {
    const file=new Uint8Array(bytes);
    const ram=seqParseRamFile(file);
    seqApplyFileSettings(file); // BPM, pitches, volumes… as saved with it, or the defaults
    ram_dump=ram; // keep luma.tools in sync
    if(name&&typeof ramSetNameField==='function') ramSetNameField(name.replace(/\.(bin|syx)$/i,'').replace(/_ram$/i,''));
    if(typeof ram_file_name!=='undefined') ram_file_name=/\.bin$/i.test(name)?name:'';   // kept for bank ZIP export
    seqOnRamReceived(ram, name);
  } catch(e) {
    seqShowStatus('File error: '+e.message, true);
  }
}

// ─── INIT ────────────────────────────────────────────────────────────────────


// ─── DRAG-AND-DROP .BIN ONTO SEQUENCER GRID ──────────────────────────────────
function seqDragOver(e){
  e.preventDefault();
  e.dataTransfer.dropEffect='copy';
  document.getElementById('seqMachine').classList.add('seq-drag-over');
}
function seqDragLeave(e){
  document.getElementById('seqMachine').classList.remove('seq-drag-over');
}
async function seqDrop(e){
  e.preventDefault();
  document.getElementById('seqMachine').classList.remove('seq-drag-over');
  const file = Array.from(e.dataTransfer.files).find(f =>
    f.name.toLowerCase().endsWith('.bin') || f.name.toLowerCase().endsWith('.syx'));
  if(!file){ seqShowStatus('Drop a .bin or .syx file', true); return; }
  seqShowStatus('Reading '+file.name+'...', false);
  try{
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    // Validate: byte at 0xA035 (offset 0x35 from RAM base 0xA000) must be 0x5A
    let ram;
    try{ ram = seqParseRamFile(bytes); } catch(err){ seqShowStatus(err.message, true); return; }
    if(ram[53] !== 90){
      seqShowStatus('Not a valid LM-1 / Luma-1 memory file (bad magic at 0xA035)', true);
      return;
    }
    seqApplyFileSettings(bytes); // BPM, pitches, volumes… as saved with it, or the defaults
    ram_dump = ram;  // keep luma.tools in sync
    seqOnRamReceived(ram, file.name);
  } catch(err){ seqShowStatus('Error: '+err.message, true); }
}

// Typing in a text field keeps its keys; everything else in the Pattern Editor is a shortcut
function seqIsTyping(el) {
  if(!el) return false;
  if(el.isContentEditable||el.tagName==='TEXTAREA') return true;
  return el.tagName==='INPUT'&&!['range','checkbox','radio','button','submit','reset','file','color'].includes(el.type);
}
function seqTabVisible() {
  const patTab=document.getElementById('pattern_editor_tab');
  return !!patTab&&patTab.style.display!=='none';
}

function seqInit() {
  // Pattern Editor shortcuts run first (capture phase), whatever has keyboard focus, so a
  // focused button, menu or slider can't swallow them — and the Sample Editor's Space
  // shortcut (luma_core.js) doesn't fire on this tab.
  window.addEventListener('keydown', e => {
    if(!seqTabVisible()||seqIsTyping(e.target)||seqCopyDialogOpen()) return;
    const take=()=>{ e.preventDefault(); e.stopPropagation(); };
    // Editing a chain: Delete or Backspace removes the link clicked, Escape lets go of it
    if(seqChainEditing&&seqChainSel>=0&&(e.key==='Delete'||e.key==='Backspace')){ take(); seqChainDeleteSel(); return; }
    if(seqChainEditing&&seqChainSel>=0&&e.key==='Escape'){ seqChainSel=-1; document.querySelectorAll('#seqChLinks .selected').forEach(l=>l.classList.remove('selected')); }
    // Space: play / stop from anywhere on the tab
    if(e.code==='Space'){
      take();
      if(e.repeat) return;
      if(typeof audio_init==='function') audio_init();
      seqPlaying?seqStopPlay():seqStartPlay();
      return;
    }
    if(e.key==='Escape'){ seqCloseHitMenu(); seqEndCopyPick(); return; }
    // ⌘Z / Ctrl+Z: undo · ⇧⌘Z / Ctrl+Y: redo
    if((e.metaKey||e.ctrlKey)&&(e.key.toLowerCase()==='z'||e.key.toLowerCase()==='y')){
      take();
      (e.key.toLowerCase()==='y'||e.shiftKey)?seqRedo():seqUndo();
      return;
    }
    // Arrows act on the hit under the mouse: ↑/↓ ratchet, ←/→ micro offset
    const arrow={ArrowUp:1,ArrowDown:-1,ArrowLeft:-1,ArrowRight:1}[e.key];
    if(arrow&&seqHoverCell){
      const {v,s}=seqHoverCell;
      if(seqSteps[v][s]===SEQ_OFF) return;
      take();
      if(e.key==='ArrowUp'||e.key==='ArrowDown') seqStepRatchet(v,s,arrow);
      else seqNudgeStep(v,s,arrow);
    }
  }, true);
  // Key preview: q w e r t y u i o p [ ] trigger corresponding voice
  document.addEventListener('keydown', e => {
    if(e.metaKey||e.ctrlKey||e.altKey) return;
    if(e.target.matches('input:not([type=range]),select,textarea')) return;
    if(!seqTabVisible()) return;
    const v=SEQ_VKEY_MAP[e.key.toLowerCase()];
    if(v!==undefined){
      e.preventDefault();
      if(typeof audio_init==='function') audio_init();
      if(typeof actx==='undefined'||!actx) return;
      const doPlay=()=>{
        seqRefreshVoiceBuffers();
        seqPlayVoice(v,SEQ_LOUD,actx.currentTime+0.02);
      };
      if(actx.state==='running') doPlay();
      else actx.resume().then(doPlay);
      return;
    }
  });

  // Grid click
  // Pitch slider — event delegation
  document.getElementById('seqGrid')?.addEventListener('change', e => {
    const sel=e.target.closest('.seq-shuf-sel'); if(!sel) return;
    const [res,pct]=sel.value.split(':').map(Number);
    seqSetRowShuffle(+sel.dataset.v,res,pct);
    sel.blur();
  });
  document.getElementById('seqQuantizeBtn')?.addEventListener('click',seqQuantize);
  document.getElementById('seqGrid')?.addEventListener('input', e => {
    const p=e.target.closest('.seq-pitch-sl'); if(p) seqSetTune(+p.dataset.v,+p.value);
    const vl=e.target.closest('.seq-vol-sl'); if(vl) seqSetVolume(+vl.dataset.v,+vl.value);
  });
  document.getElementById('seqGrid')?.addEventListener('dblclick', e => {
    const p=e.target.closest('.seq-pitch-sl'); if(p) seqSetTune(+p.dataset.v,0);
    const vl=e.target.closest('.seq-vol-sl'); if(vl) seqSetVolume(+vl.dataset.v,100);
  });
  // Steps react on mouse press; keep holding and move along the row to paint more steps
  document.getElementById('seqGrid')?.addEventListener('pointerdown', e => {
    if(e.button!==0) return;
    const el=e.target.closest('.seq-st'); if(!el||+el.dataset.s>=seqNS) return;
    if(e.target.closest('.seq-nudge')) return; // ‹ › handles act on click
    e.preventDefault(); // no text selection while painting
    // preventDefault also keeps focus where it was (e.g. a menu that would grab the arrow keys)
    if(document.activeElement&&document.activeElement!==document.body) document.activeElement.blur();
    const v=+el.dataset.v, s=+el.dataset.s;
    seqPushUndo(); // the press and any painting that follows are one step
    seqClickStep(v,s,e.shiftKey,e.altKey);
    seqPaint=e.altKey?null:{v,val:seqSteps[v][s],k:seqRatchet[v][s]||1,last:s};
  });
  document.getElementById('seqGrid')?.addEventListener('pointerover', e => {
    if(!seqPaint) return;
    if(!(e.buttons&1)){ seqPaint=null; return; }
    const el=e.target.closest('.seq-st');
    if(el&&+el.dataset.v===seqPaint.v) seqPaint&&seqPaintTo(+el.dataset.s);
  });
  window.addEventListener('pointerup', () => { seqPaint=null; });
  window.addEventListener('pointerdown', seqCloseHitMenu);
  document.getElementById('seqGrid')?.addEventListener('contextmenu', e => {
    const el=e.target.closest('.seq-st'); if(!el||+el.dataset.s>=seqNS) return;
    const v=+el.dataset.v, s=+el.dataset.s;
    if(seqSteps[v][s]===SEQ_OFF) return;
    e.preventDefault();
    seqOpenHitMenu(v,s,e.clientX,e.clientY);
  });
  window.addEventListener('blur', () => { seqPaint=null; });
  document.getElementById('seqGrid')?.addEventListener('click', e => {
    const el=e.target.closest('.seq-st'); if(!el||+el.dataset.s>=seqNS) return;
    const nd=e.target.closest('.seq-nudge');
    if(nd) seqNudgeStep(+el.dataset.v,+el.dataset.s,+nd.dataset.d);
  });
  // Double-click a nudge handle: snap the hit back onto the grid
  document.getElementById('seqGrid')?.addEventListener('dblclick', e => {
    const nd=e.target.closest('.seq-nudge'); if(!nd) return;
    const el=nd.closest('.seq-st'); if(+el.dataset.s>=seqNS) return;
    const v=+el.dataset.v, s=+el.dataset.s;
    seqNudgeStep(v,s,-(seqShifts[v][s]||0));
  });
  // Track the hovered step so ←/→ can nudge it
  document.getElementById('seqGrid')?.addEventListener('mouseover', e => {
    const el=e.target.closest('.seq-st');
    seqHoverCell=el&&+el.dataset.s<seqNS?{v:+el.dataset.v,s:+el.dataset.s}:null;
  });
  document.getElementById('seqGrid')?.addEventListener('mouseleave', () => { seqHoverCell=null; });

  // Pattern picker click
  document.getElementById('seqPpGrid')?.addEventListener('click', e => {
    const btn=e.target.closest('.seq-pp-btn'); if(!btn||!seqCurrentRam) return;
    const slot=+btn.dataset.slot;
    if(seqCopyPicking){ seqCopyPick(slot); return; }
    if(seqPlaying){
      if(seqChainMode){seqShowStatus('Stop chain before selecting a pattern',true);return;}
      if(slot===seqPlayingSlot){seqQueuedSlot=-1;seqUpdatePickerStates();return;}
      seqQueuedSlot=slot; seqUpdatePickerStates();
    } else {
      if(slot!==seqActiveSlot&&!seqKeepEdits()) return;
      if(slot!==seqActiveSlot||seqHasUnwrittenEdits()) seqPushUndo();
      seqLoadSlotIntoEditor(seqCurrentRam,slot);
    }
  });

  // Write Grid to Other Pattern: the button starts (or cancels) picking the target
  document.getElementById('seqCopyBtn')?.addEventListener('click',()=>seqCopyPicking?seqEndCopyPick():seqStartCopyPick());
  document.getElementById('seq_copy_cancel')?.addEventListener('click',seqHideCopyDialog);
  document.getElementById('seq_copy_overwrite')?.addEventListener('click',()=>seqCopyDialogChoose(false));
  document.getElementById('seq_copy_move')?.addEventListener('click',()=>seqCopyDialogChoose(true));
  document.getElementById('seq_copy_dialog')?.addEventListener('click',e=>{ if(e.target.id==='seq_copy_dialog') seqHideCopyDialog(); });

  // Z-80 RAM Usage Info: closed until opened, and remembered
  const hexPanel=document.getElementById('seqHexPanel'), hexToggle=document.getElementById('seqHexToggle');
  const setHexOpen=open=>{
    hexPanel?.classList.toggle('open',open);
    hexToggle?.setAttribute('aria-expanded',open);
    try{ localStorage.setItem('z80RamInfoOpen',open?'1':''); }catch(e){ /* private mode */ }
  };
  hexToggle?.addEventListener('click',()=>setHexOpen(!hexPanel.classList.contains('open')));
  let hexOpen=false;
  try{ hexOpen=!!localStorage.getItem('z80RamInfoOpen'); }catch(e){ /* private mode */ }
  setHexOpen(hexOpen);

  // Chain picker click
  // Chains: click one to pick it (an empty one too: to edit it), then Play or Edit
  document.getElementById('seqChGrid')?.addEventListener('click', e => {
    const btn=e.target.closest('.seq-ch-btn'); if(!btn||!seqCurrentRam) return;
    const n=+btn.dataset.chain;
    if(n!==seqSelectedChain){ seqSelectedChain=n; seqChainSel=-1; }
    seqUpdateChainStates(); seqRenderChainEdit();
  });
  document.getElementById('seqEditChainBtn')?.addEventListener('click',()=>seqSetChainEditing(!seqChainEditing));
  seqInitChainEdit();
  const seqGridEl=document.getElementById('seqGrid');
  if(seqGridEl) new ResizeObserver(seqSizePatternTiles).observe(seqGridEl);
  const seqPpGridEl=document.getElementById('seqPpGrid');
  if(seqPpGridEl) new ResizeObserver(seqSizePatternTiles).observe(seqPpGridEl);

  // Luma-Sim (in addition to the per-voice pitch sliders, which still apply on top)
  const emuCb=document.getElementById('seqEmuEnable'), emuKnob=document.getElementById('seqEmuPitch');
  // A toggle button like Loop: "Luma-Sim Off" / "Luma-Sim On"
  emuCb?.addEventListener('click',()=>seqSetEmu(!seqEmuEnabled));
  emuKnob?.addEventListener('input',()=>{ seqEmuKnob=+emuKnob.value/100; seqUpdateEmuLabel(); });
  emuKnob?.addEventListener('change',()=>{ seqEmuKnob=+emuKnob.value/100; seqRefreshVoiceBuffers(); });
  emuKnob?.addEventListener('dblclick',()=>{
    emuKnob.value='49'; seqEmuKnob=0.49; seqUpdateEmuLabel(); seqRefreshVoiceBuffers();
  });

  // Control buttons
  document.getElementById('seqHhDecayR')?.addEventListener('input',e=>{
    seqHhDecayMs=+e.target.value||250;
    const lbl=document.getElementById('seqHhDecayLbl');
    if(lbl) lbl.textContent=seqHhDecayMs+'ms';
  });
  document.getElementById('seqPlayBtn')?.addEventListener('click',()=>{
    if(typeof audio_init==='function') audio_init();  // luma_audio.js
    seqPlaying?seqStopPlay():seqStartPlay();
  });
  document.getElementById('seqPlayChainBtn')?.addEventListener('click',()=>{
    if(typeof audio_init==='function') audio_init();  // luma_audio.js
    seqChainMode?seqStopChainPlay():seqStartChainPlay();
  });

  document.getElementById('seqClrBtn')?.addEventListener('click',seqClearPattern);
  // Pattern length menu: 1–32 steps
  const lenSel=document.getElementById('seqLenSel');
  if(lenSel){
    lenSel.innerHTML=Array.from({length:32},(_,i)=>{
      const n=i+1, bars=n===16?' (1 bar)':n===32?' (2 bars)':'';
      return `<option value="${n}">${n} step${n>1?'s':''}${bars}</option>`;
    }).join('');
    lenSel.value=seqNS;
  }
  lenSel?.addEventListener('change',e=>{
    seqPushUndo();
    if(!seqGuardPitch(()=>{ seqSetStepCount(+e.target.value); seqLenAdjust=0; })) return;
    seqLongPattern=null;
    const hidden=seqHiddenHits();
    seqShowStatus(`Pattern length: ${seqNS} steps`+
      (hidden?` — ${hidden} hit(s) after step ${seqNS} are kept but not played or written`:''));
  });
  // A BPM drag is one undo step, so undoing a grid edit never reverts a tempo set after it
  let bpmDrag=false;
  document.getElementById('seqBpmIn')?.addEventListener('input',e=>{
    if(!bpmDrag){ seqPushUndo(); bpmDrag=true; }
    seqSetBpm(+e.target.value);
  });
  document.getElementById('seqBpmIn')?.addEventListener('change',()=>{ bpmDrag=false; });

  // .bin file upload
  document.getElementById('seqBinFile')?.addEventListener('change',async function(e){
    const file=e.target.files[0]; if(!file) return;
    try{
      const buf=await file.arrayBuffer();
      seqLoadBinFile(buf, file.name);
    }catch(err){seqShowStatus('File error: '+err.message,true);}
    this.value='';
  });

  if(typeof apInit==='function') apInit();

  // Initial grid render (empty)
  seqBuildGrid();
}

// Run init when the DOM is ready (called by luma1_init after tab setup)
// We hook into the Pattern Editor tab button so the grid init is deferred
// until first shown — this way actx may not exist yet.
function seqOnTabShown() {
  // DO NOT call audio_init() here — that would create an actx at 12000Hz
  // before the user has interacted with audio, poisoning luma.tools sample playback.
  // Voice buffers are built lazily in seqStartPlay() on first play press.
  // Only pick up a pending RAM dump if one was received on another tab.
  if(ram_dump && !seqCurrentRam){
    seqOnRamReceived(ram_dump);
  } else if(!ram_dump && !seqCurrentRam){
    seqLoadDefaultRam();
  }
}
