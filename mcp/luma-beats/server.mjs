#!/usr/bin/env node
// luma-beats: an MCP server that lets Claude make beats and sounds in LumaTools.
//
// An MCP client (Claude Code, the Claude app, or another app) talks to this server over stdio. LumaTools runs in Chrome; when its MCP button is
// on, the page connects to this server over a WebSocket on 127.0.0.1 and carries out the requests
// (public/luma1/js/luma_claude.js). The server holds no state of its own: every tool is one request
// to the page, and the page answers with what it did or why it couldn't.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Settings come from the environment, or from command-line options (the Claude desktop extension passes
// its settings this way): --folder <dir> (repeatable), --backups <dir>, --allow-file-pages.
// A setting the extension left empty can arrive as "" or as an unfilled "${user_config.…}": both mean unset.
const isSet = (v) => typeof v === 'string' && v.trim() !== '' && !/^\$\{.*\}$/.test(v.trim());
const env = (k) => isSet(process.env[k]) ? process.env[k].trim() : null;
const ARGS = (() => {
  const a = { folders: [], backups: null, allowFilePages: false };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--folder' || x === '--folders') {
      // --folders takes every path after it until the next option (the extension expands a folder list this way)
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) { const f = argv[++i]; if (isSet(f)) a.folders.push(f); if (x === '--folder') break; }
    } else if (x === '--backups') { const v = argv[++i]; if (isSet(v)) a.backups = v; }
    else if (x === '--allow-file-pages') {
      // "--allow-file-pages" alone, or followed by true/false (an unfilled extension setting counts as false)
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) a.allowFilePages = true;
      else { i++; a.allowFilePages = v === 'true'; }
    }
  }
  return a;
})();

const PORT = +(env('LUMA_BEATS_PORT') || 47811);
const VERSION = '0.2.1';   // keep in step with package.json and manifest.json (build_mcpb.sh checks)
const TIMEOUT_MS = 20000;
// Freesound (freesound.org): a free API key, read from the environment or a file the user makes
const FREESOUND_API = env('FREESOUND_API_BASE') || 'https://freesound.org/apiv2';
// Plain-http downloads from this computer are only for the tests' stand-in Freesound (FREESOUND_API_BASE on 127.0.0.1)
const LOOPBACK_DOWNLOADS = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(FREESOUND_API + '/');
const FREESOUND_KEY_FILE = path.join(os.homedir(), '.config', 'luma-beats', 'freesound_api_key');
const MAX_DOWNLOAD = 15 * 1024 * 1024;
// Sample folders on this computer: [{label, path}] from LUMA_BEATS_SAMPLE_FOLDERS (JSON) or this file
const FOLDERS_FILE = path.join(os.homedir(), '.config', 'luma-beats', 'sample_folders.json');
const AUDIO_EXT = new Set(['.wav', '.aif', '.aiff', '.mp3', '.flac', '.ogg', '.m4a']);
const BACKUP_DIR = ARGS.backups || env('LUMA_BEATS_BACKUPS') || path.join(os.homedir(), 'Documents', 'LumaTools Backups');
const log = (...a) => console.error('[luma-beats]', ...a);   // stdout is the MCP channel

// Pages that may connect: LumaTools served on this computer, or the hosted site.
// A page opened from disk (file://) has the origin "null", but so does a sandboxed frame on any web site, so a
// "null" page could take the link and read what the assistant sends. It's let in only when asked for
// (LUMA_BEATS_ALLOW_FILE_PAGES=1 or --allow-file-pages). A connection with no Origin header at all comes from a
// program, not a browser page; it's refused too, unless file pages are allowed.
const ALLOW_FILE_PAGES = ARGS.allowFilePages || /^(1|true|yes)$/i.test(env('LUMA_BEATS_ALLOW_FILE_PAGES') || '');
const ORIGIN_OK = [
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/,
  /^https:\/\/(www\.)?luma\.tools$/,
  /^https:\/\/luma-tools\.(web\.app|firebaseapp\.com)$/,
];
const originOk = (origin) => origin ? ORIGIN_OK.some(re => re.test(origin)) || (ALLOW_FILE_PAGES && origin === 'null') : ALLOW_FILE_PAGES;
// Requests and answers are small, but a backup zip or a sample comes as base64: up to ~25 MB
const MAX_MESSAGE = 32 * 1024 * 1024;

// ─── The page link ───────────────────────────────────────────────────────────
//
// An AI app may run several copies of this server at once (Claude desktop starts one per surface, and sometimes a
// second one while starting up), but only one can listen on the port. The first copy is the hub: the page connects to
// it. Every other copy joins the hub as a peer and sends its requests through it, so all of them reach the page. When
// the hub goes away, a peer takes its place and the page reconnects to it by itself.
// A peer is told apart from a page by a header a browser page can't send, and by having no Origin.


const PEER_HEADER = 'x-luma-beats-peer';
let page = null;            // the newest LumaTools page connected (hub only)
let hub = null;             // the connection to the hub (peers only)
let listenError = null;
let nextId = 1;
const pending = new Map();  // id → {resolve, reject, timer}
// A page refused for its origin (opened from a file): said in the "not connected" message, and logged once a minute
const refused = { origin: null, at: 0, logged: new Map() };

const isPeer = (req) => !req.headers.origin && req.headers[PEER_HEADER] === '1';

function settle(msg) {
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id); clearTimeout(p.timer);
  msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error));
}

function becomeHub() {
  const wss = new WebSocketServer({
    host: '127.0.0.1', port: PORT, maxPayload: MAX_MESSAGE,
    verifyClient: ({ origin, req }) => {
      if (isPeer(req) || originOk(origin)) return true;
      const o = origin || '(no origin)', now = Date.now();
      refused.origin = o; refused.at = now;
      if (now - (refused.logged.get(o) || 0) > 60000) { refused.logged.set(o, now); log(`refused a page from ${o}`); }
      return false;
    },
  });
  wss.on('listening', () => { listenError = null; log(`waiting for LumaTools on ws://127.0.0.1:${PORT}`); });
  wss.on('error', (e) => {
    if (e.code === 'EADDRINUSE') { wss.close(); joinHub(); return; }
    listenError = e.message; log(listenError);
  });
  wss.on('connection', (ws, req) => (isPeer(req) ? onPeer(ws) : onPage(ws)));
}

function onPage(ws) {
  // One page at a time: the newest takes over, and the one before turns its link off
  if (page && page.readyState === 1) {
    page.send(JSON.stringify({ replaced: true }));
    page.close();
  }
  page = ws;
  refused.at = 0;
  log('LumaTools connected');
  ws.on('message', (data) => {
    let msg; try { msg = JSON.parse(data); } catch { return; }
    if (msg.hello) { log('page:', JSON.stringify(msg.hello)); return; }
    settle(msg);
  });
  ws.on('close', () => { if (page === ws) page = null; log('LumaTools disconnected'); });
}

// Another copy of this server: its requests go to the page, and the answers go back to it
function onPeer(ws) {
  log('another luma-beats joined');
  ws.on('message', async (data) => {
    let msg; try { msg = JSON.parse(data); } catch { return; }
    if (msg.id == null || !msg.method) return;
    let reply;
    try { reply = { id: msg.id, ok: true, result: await askPage(msg.method, msg.params || {}) }; }
    catch (e) { reply = { id: msg.id, ok: false, error: e.message }; }
    if (ws.readyState === 1) ws.send(JSON.stringify(reply));
  });
}

let joinTries = 0;
function joinHub() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { [PEER_HEADER]: '1' }, maxPayload: MAX_MESSAGE });
  ws.on('open', () => { hub = ws; joinTries = 0; listenError = null; log('joined the LumaTools link of another luma-beats'); });
  ws.on('message', (data) => { let msg; try { msg = JSON.parse(data); } catch { return; } settle(msg); });
  ws.on('error', () => { /* close follows */ });
  ws.on('close', () => {
    const was = hub === ws;
    if (was) hub = null;
    // Requests that went through it get no answer now
    if (was) for (const [id, p] of pending) { if (p.via === ws) { pending.delete(id); clearTimeout(p.timer); p.reject(new Error('the LumaTools link was reset; try again')); } }
    // The hub went away, or something else holds the port: try to be the hub, else join again
    if (++joinTries > 20 && !was) {
      listenError = `port ${PORT} is used by another program. Close it, or set LUMA_BEATS_PORT (and window.LUMA_CLAUDE_PORT in the page)`;
      log(listenError); joinTries = 0;
    }
    setTimeout(becomeHub, 300 + Math.floor(Math.random() * 700));
  });
}

function notConnected() {
  if (refused.at && Date.now() - refused.at < 30000) {
    return refused.origin === 'null'
      ? 'LumaTools is open from a file (file://), and such pages are not let in by default: a sandboxed frame on any web site ' +
        'looks the same. Open LumaTools from https://luma.tools/luma1/ or a local web server (e.g. npx http-server public -p 8081, then ' +
        'http://localhost:8081/luma1/). Or, only for a copy on this computer, turn on "Allow LumaTools opened from a file" in the ' +
        'Claude desktop app (Settings → Extensions → LumaTools Beats → Configure), or start the server with --allow-file-pages.'
      : `A page from ${refused.origin} tried to connect and was refused: only LumaTools pages (luma.tools, or localhost) can link.`;
  }
  return 'LumaTools is not connected. Open LumaTools in Chrome (https://luma.tools/luma1/, or a local copy on http://localhost) and turn on the MCP button in its top bar.';
}

function askPage(method, params) {
  if (!page || page.readyState !== 1) return Promise.reject(new Error(notConnected()));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('LumaTools did not answer (is a dialog open in the page?)')); }, TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    page.send(JSON.stringify({ id, method, params }));
  });
}

function ask(method, params = {}) {
  if (listenError) return Promise.reject(new Error(listenError));
  if (page && page.readyState === 1) return askPage(method, params);
  if (hub && hub.readyState === 1) {
    const id = nextId++, via = hub;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('LumaTools did not answer (is a dialog open in the page?)')); }, TIMEOUT_MS + 5000);
      pending.set(id, { resolve, reject, timer, via });
      via.send(JSON.stringify({ id, method, params }));
    });
  }
  return Promise.reject(new Error(notConnected()));
}

becomeHub();

// Every tool: ask the page, return its answer as JSON text (or the error, flagged)
const call = (method) => async (params) => {
  try {
    const result = await ask(method, params);
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] };
  } catch (e) {
    return { content: [{ type: 'text', text: e.message }], isError: true };
  }
};

// ─── What Claude is told ─────────────────────────────────────────────────────

const INSTRUCTIONS = `
Tools for making beats on a Luma-1 drum machine through LumaTools (a web editor open in the user's Chrome).
Start with luma_status: it shows the kit (sounds in each slot), which of the 100 pattern slots have hits, chains, tempo.

THE LUMA-1 (a modern LM-1: 8-bit µ-law samples, the 1980 Linn sound)
- 12 voices in the pattern grid: bass (kick), snare, hihat, claps, cabasa, tamb, tom_hi, tom_lo, conga_hi, conga_lo, cowbell, rimshot.
  tom_hi/tom_lo play the TOM slot's one sample at two pitches (same for conga). The kit has 10 slots:
  bass, snare, hihat, claps, cabasa, tamb, tom, conga, cowbell, rimshot.
- Levels: bass, snare, hihat, cabasa, tamb have soft (x) and loud (X). Hi-hat also has open (o). The others are on/off.
- A step is a 1/16 note = 12 ticks. Patterns are 1–32 steps (16 = one bar of 4/4, 32 = two bars; 12 or 24 for 3/4 or triplet feels).
- Ratchets repeat a hit within its step: 2, 3, 4, 6 or 12 times (rolls, trap-style hat rolls, snare fills).
- Nudges move a hit -5..+5 ticks off the grid (laid-back snares, pushed kicks).
- Shuffle (LM-1 swing), whole pattern or per voice: "16:NN" delays every 2nd 1/16, "8:NN" every 2nd 1/8; NN is 54, 58, 62, 66 or 70 (50 = straight).
- The hardware can't play tom_hi and tom_lo on the same tick (nor conga_hi and conga_lo); such a pattern is refused.
- Pattern memory is 8 KB for all 100 patterns; dense patterns with ratchets use more.
- Chains (1–8) play patterns in order, up to 99 links: intro, verse, fill, etc.

WRITING PATTERNS (set_pattern)
- rows: one string per voice, one character per step: . off, x soft, X loud, o open hat. Spaces and | are ignored, so
  "X... X... X... X..." is four on the floor. Leave out voices that don't play.
- By default it goes into the next empty pattern slot, so the user's patterns are safe. Replace a pattern only when the
  user asks (slot + overwrite: true). Tell the user which slot you wrote. The user can Undo in the page.
- After writing, play it (play) so the user hears it, and say what you made: tempo, feel, what each voice does.
- For a song-like result, write a few related patterns (main groove, variation, fill) and chain them.

SOUNDS (make_sound)
- The Drum Synth makes sounds into kit slots: start from a preset (synth_info lists presets and every control's range)
  and adjust. 808-style kick: long body decay, low pitch, big bend. Gated/80s snare: noise with longer decay plus echoes.
  Electro: short clicky kicks, metallic cowbell, tight hats. Trance/house: punchy kick with a short bend, open hats on the off-beats.
- make_sound replaces the sound in that slot (it doesn't touch the Sample Editor). Ask before replacing sounds the user loaded
  unless they asked for a new kit.

GENRE STARTING POINTS (adapt; don't copy any specific song)
- 80s rock: 110–130 BPM, straight; kick 1 and 3 (plus pushes), loud snare on 2 and 4, steady 8th hats, tom fills.
- Hip hop / boom bap: 85–95 BPM, shuffle 16:58–62; syncopated kick, snare on 2 and 4, soft/loud hat accents.
- Trap: 130–150 BPM (felt half time); sparse kick, snare/clap on beat 3, hat rolls with ratchets 2/3/4/6.
- Trance: 132–140 BPM; four on the floor, open hat on every off-beat, claps on 2 and 4, 16th hat drive.
- House: 120–128 BPM; four on the floor, open hats on off-beats, clap on 2 and 4, shuffle 16:54–58.
- Darkwave / post-punk: 110–140 BPM; straight, driving 8th or 16th hats, snare on 2 and 4, toms, minimal swing.
- Electro (early 80s): 110–130 BPM; syncopated kick, cowbell and claps, rimshot accents, 16th hats.
- Funk: 95–110 BPM, shuffle 16:58; ghost notes (soft x) on snare and hats.
- New wave / synth-pop: 115–130 BPM; straight 8ths, claps doubling snare, tambourine on off-beats.
- Latin / disco: congas and cowbell patterns, open hats on off-beats, 115–125 BPM.

BANKS AND BACKUPS
- new_pattern_bank starts an empty bank (the kit stays). Run backup first, so the user's patterns and sounds are kept in a zip.
- Before replacing several kit sounds with make_sound, run backup too.

THE USER'S OWN SAMPLES
- list_sample_folders shows sample folders on this computer (e.g. Fairlight CMI IIX and Series III libraries);
  search_local_samples finds sounds by name (it knows old abbreviations: BD, SNR, HHCL, XSTICK…); load_sample { file } loads one,
  with the same edits as downloads. Prefer these over downloads when the user asks for their libraries.

FREE SAMPLES
- find_samples searches Freesound.org (needs the user's free API key; the tool explains how to set it up if missing).
  Short searches work best: "808 cowbell", "electro clap", "vinyl kick", "timbale". Prefer license cc0. Use attribution
  (CC BY) when cc0 has nothing good, and tell the user what to credit. Use non-commercial licenses only if the user says that's fine.
- load_sample puts one in a kit slot, as it is or with edits (trim, pitch, reverse, filters, distortion, echoes, drive, fades),
  or in the Sample Editor for the user. It trims leading silence and normalizes by default. Listen-test with play: true.
  length_ms cuts the source before effects; gate_ms cuts after them (an 80s gated snare: echoes 4–6, echo_delay_ms ~16, gate_ms ~350).
- The Luma-1 plays 8-bit µ-law at about 24 kHz. Slots hold up to 32 KB (~1.3 s); tom and conga hold 16 KB. Long sounds are cut.
- Tell the user each sample's name, author and license. sample_credits lists them; bank zips include CREDITS.txt.

SENDING TO THE HARDWARE
- send_patterns_to_luma1 replaces all patterns in the connected Luma-1's active memory. Only do it when the user asks.
`.trim();

// ─── Tools ───────────────────────────────────────────────────────────────────

const server = new McpServer({ name: 'luma-beats', version: VERSION }, { instructions: INSTRUCTIONS });

const VOICE = z.enum(['bass','snare','hihat','claps','cabasa','tamb','tom_hi','tom_lo','conga_hi','conga_lo','cowbell','rimshot']);
const SLOT = z.enum(['bass','snare','hihat','claps','cabasa','tamb','tom','conga','cowbell','rimshot']);
const SHUFFLE = z.string().describe('"16:NN" or "8:NN", NN = 54, 58, 62, 66 or 70 (50 = straight)');

server.registerTool('luma_status', {
  title: 'LumaTools status',
  description: 'What is loaded in LumaTools: kit sounds per slot, pattern slots with hits, chains, tempo, voice pitch/volume, whether a Luma-1 is connected.',
  inputSchema: {},
}, call('status'));

server.registerTool('get_pattern', {
  title: 'Read a pattern',
  description: 'Read a pattern as rows of steps (. off, x soft, X loud, o open hat), with ratchets, nudges and shuffle. Leave slot out for the one in the editor.',
  inputSchema: { slot: z.number().int().min(0).max(99).optional() },
}, call('get_pattern'));

server.registerTool('set_pattern', {
  title: 'Write a pattern',
  description: 'Write a beat into a pattern slot and show it in the Pattern Editor. Goes into the next empty slot unless slot is given; ' +
    'replacing a slot that has hits needs overwrite: true. Refused (nothing changes) if the Luma-1 could not play it.',
  inputSchema: {
    steps: z.number().int().min(1).max(32).default(16).describe('pattern length in 1/16 steps'),
    rows: z.record(VOICE, z.string()).describe('voice → steps, e.g. {"bass":"X... ..x. X... ....", "hihat":"x.X. x.X. x.X. x.Xo"}'),
    ratchets: z.record(VOICE, z.record(z.string(), z.number().int())).optional()
      .describe('voice → {step (1-based): repeats 2|3|4|6|12}, e.g. {"hihat":{"15":3,"16":4}}'),
    nudges: z.record(VOICE, z.record(z.string(), z.number().int())).optional()
      .describe('voice → {step (1-based): ticks -5..5} (12 ticks per step)'),
    shuffle: SHUFFLE.optional().describe('swing for the whole pattern, e.g. "16:58"'),
    voiceShuffle: z.record(VOICE, SHUFFLE).optional().describe('swing for single voices, overriding shuffle'),
    bpm: z.number().min(40).max(250).optional(),
    slot: z.number().int().min(0).max(99).optional(),
    overwrite: z.boolean().optional(),
    name: z.string().optional().describe('a name to show the user (patterns themselves have no names)'),
  },
}, call('set_pattern'));

server.registerTool('set_chain', {
  title: 'Set a chain',
  description: 'Set chain 1–8 to play these pattern slots in order (up to 99), replacing its links.',
  inputSchema: { chain: z.number().int().min(1).max(8), patterns: z.array(z.number().int().min(0).max(99)).min(1).max(99) },
}, call('set_chain'));

server.registerTool('play', {
  title: 'Play',
  description: 'Play a pattern (slot) or a chain in LumaTools, looping, with the kit\'s sounds. Leave both out to play the pattern in the editor.',
  inputSchema: { slot: z.number().int().min(0).max(99).optional(), chain: z.number().int().min(1).max(8).optional() },
}, call('play'));

server.registerTool('stop', {
  title: 'Stop', description: 'Stop playback.', inputSchema: {},
}, call('stop'));

server.registerTool('set_playback', {
  title: 'Tempo and voice settings',
  description: 'Set tempo, hi-hat decay, and per-voice pitch (semitones, -24..24) and volume (0–150%). Saved with the patterns file; the Luma-1 itself ignores voice pitch/volume.',
  inputSchema: {
    bpm: z.number().min(40).max(250).optional(),
    hiHatDecayMs: z.number().min(30).max(2000).optional(),
    voices: z.record(VOICE, z.object({ pitch: z.number().optional(), volume: z.number().optional() })).optional(),
  },
}, call('set_playback'));

server.registerTool('synth_info', {
  title: 'Drum Synth presets and controls',
  description: 'The Drum Synth\'s presets and every control with its range or choices, for make_sound.',
  inputSchema: {},
}, call('synth_info'));

server.registerTool('make_sound', {
  title: 'Make a drum sound',
  description: 'Synthesize a drum sound into a kit slot with the Drum Synth: a preset plus control changes. Replaces that slot\'s sound.',
  inputSchema: {
    slot: SLOT,
    preset: z.string().optional().describe('a preset name from synth_info, e.g. "Bass", "Snare", "Claps", "LM-1 Hihat"'),
    params: z.record(z.string(), z.union([z.number(), z.string()])).optional().describe('control → value, e.g. {"bodyPitch":45,"bodyDecay":900}'),
    name: z.string().max(24).optional(),
    play: z.boolean().optional().describe('play it once made'),
  },
}, call('make_sound'));

server.registerTool('play_sound', {
  title: 'Play a kit sound', description: 'Play the sound in one kit slot once.',
  inputSchema: { slot: SLOT },
}, call('play_sound'));

server.registerTool('backup', {
  title: 'Back up the kit and patterns',
  description: `Save LumaTools' current kit and patterns as a bank zip in "${BACKUP_DIR}" (it loads back by dropping it on LumaTools). ` +
    'Do this before replacing the user\'s patterns or sounds with new_pattern_bank or make_sound.',
  inputSchema: {},
}, async () => {
  try {
    const r = await ask('backup');
    const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '');
    const safe = r.name.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'bank';
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    let file = path.join(BACKUP_DIR, `${safe}_${stamp}.zip`);
    for (let n = 2; fs.existsSync(file); n++) file = path.join(BACKUP_DIR, `${safe}_${stamp}_${n}.zip`);
    fs.writeFileSync(file, Buffer.from(r.zipBase64, 'base64'));
    return { content: [{ type: 'text', text: JSON.stringify({ saved: file, bank: r.name, patternsFrom: r.patternsFrom, bytes: fs.statSync(file).size }, null, 1) }] };
  } catch (e) {
    return { content: [{ type: 'text', text: e.message }], isError: true };
  }
});

server.registerTool('new_pattern_bank', {
  title: 'New blank pattern bank',
  description: 'Replace the patterns in LumaTools with a new, empty bank: all 100 patterns empty, no chains. The kit is kept. ' +
    'Back up first (backup) unless the user says not to.',
  inputSchema: { name: z.string().max(40).optional().describe('the bank\'s name, e.g. "Electro"') },
}, call('new_pattern_bank'));

// ─── Free samples ────────────────────────────────────────────────────────────

const LICENSES = {
  cc0: '"Creative Commons 0"',
  attribution: '("Creative Commons 0" OR "Attribution")',
  any: null,   // also NonCommercial and Sampling+
};

function freesoundKey() {
  if (env('FREESOUND_API_KEY')) return env('FREESOUND_API_KEY');
  try { return fs.readFileSync(FREESOUND_KEY_FILE, 'utf8').trim() || null; } catch { return null; }
}
const NO_KEY = `Freesound needs a free API key, and none is set. The user should: 1) make a free account at freesound.org, ` +
  `2) get a key at https://freesound.org/apiv2/apply (any name, e.g. "LumaTools"), 3) save just the key in the file ` +
  `${FREESOUND_KEY_FILE} (or set FREESOUND_API_KEY for the server), then reconnect the luma-beats server. ` +
  `With the Claude desktop extension instead: Settings → Extensions → LumaTools Beats → Configure, paste the key in "Freesound API key". ` +
  `Don't ask the user to paste the key into the chat. Until then, load_sample can still take a direct https URL to a sound file.`;

function licenseName(url = '') {
  if (/publicdomain\/zero/.test(url)) return 'CC0 (public domain)';
  if (/by-nc/.test(url)) return 'CC BY-NC (credit, non-commercial only)';
  if (/sampling\+/.test(url)) return 'Sampling+';
  if (/\/by\//.test(url)) return 'CC BY (credit the author)';
  return url || 'unknown';
}

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'luma-beats-mcp' } });
  if (r.status === 401) throw new Error('Freesound refused the API key (401). Check the key file.');
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r.json();
}

async function download(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' && !(LOOPBACK_DOWNLOADS && u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname)))
    throw new Error('only https URLs');
  const r = await fetch(u, { headers: { 'User-Agent': 'luma-beats-mcp' }, redirect: 'follow' });
  if (!r.ok) throw new Error(`${u.host} answered ${r.status}`);
  const n = +(r.headers.get('content-length') || 0);
  if (n > MAX_DOWNLOAD) throw new Error(`the file is ${Math.round(n / 1e6)} MB; up to ${MAX_DOWNLOAD / 1e6} MB`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_DOWNLOAD) throw new Error(`the file is over ${MAX_DOWNLOAD / 1e6} MB`);
  return buf;
}

const result = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 1) }] });
const failure = (e) => ({ content: [{ type: 'text', text: e.message || String(e) }], isError: true });

// ─── Sample folders on this computer ─────────────────────────────────────────

const expandHome = (p) => p.replace(/^~(?=$|\/)/, os.homedir());
function sampleFolders() {
  let list = [];
  try {
    list = env('LUMA_BEATS_SAMPLE_FOLDERS') ? JSON.parse(env('LUMA_BEATS_SAMPLE_FOLDERS'))
      : JSON.parse(fs.readFileSync(FOLDERS_FILE, 'utf8'));
  } catch { list = []; }
  // Folders given on the command line (the desktop extension's "Sample folders" setting), labelled by folder name
  if (!Array.isArray(list)) list = [];
  for (const f of ARGS.folders) list.push({ label: path.basename(path.resolve(expandHome(f))), path: f });
  return (Array.isArray(list) ? list : []).filter(f => f && f.path)
    .map(f => ({ label: String(f.label || path.basename(f.path)), path: path.resolve(expandHome(String(f.path))) }));
}
const NO_FOLDERS = `No sample folders are set up. With the Claude desktop extension: Settings → Extensions → LumaTools Beats → ` +
  `Configure → "Sample folders". Otherwise add them to ${FOLDERS_FILE} as JSON, e.g. ` +
  `[{"label": "My Drums", "path": "~/Music/Samples/Drums"}], then call list_sample_folders with rescan: true.`;

// Words a sample's name and folders are made of: "KitLive11-HHCL1" → kit live 11 hhcl 1
function words(s) {
  return s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])(\d)/g, '$1 $2').replace(/(\d)([A-Za-z])/g, '$1 $2')
    .toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}
// What a search word also goes by in sample names (old libraries abbreviate)
const SYNONYMS = {
  kick: ['kick', 'kik', 'kck', 'bd', 'bassdrum', 'bdrum', 'bdrm', 'bassdrm'], bass: ['bass', 'bd', 'kick'],
  snare: ['snare', 'snr', 'sd', 'snar'], hihat: ['hihat', 'hat', 'hats', 'hh', 'hhcl', 'hhop', 'hho', 'hhc'],
  hat: ['hat', 'hats', 'hihat', 'hh', 'hhcl', 'hhop'], open: ['open', 'op', 'hhop', 'hho'], closed: ['closed', 'cl', 'hhcl', 'hhc'],
  clap: ['clap', 'claps', 'clp'], tom: ['tom', 'toms'], rim: ['rim', 'rimshot', 'xstick', 'crosstix', 'sidestick', 'stick'],
  rimshot: ['rimshot', 'rim', 'crosstix', 'xstick'], cymbal: ['cymbal', 'cym', 'cymb', 'cyms', 'crash', 'ride', 'splash', 'china', 'pang'],
  cowbell: ['cowbell', 'cowbel', 'cowb', 'cowbelloo'], conga: ['conga', 'congas', 'cong', 'congs', 'lcongs'], bongo: ['bongo', 'bongos'],
  shaker: ['shaker', 'shakers', 'shak', 'maraca', 'maracas', 'cabasa'], cabasa: ['cabasa', 'shaker', 'shak'],
  tambourine: ['tambourine', 'tamb', 'tambshk'], tamb: ['tamb', 'tambourine', 'tambshk'], timbale: ['timbale', 'timbales', 'timb'],
  perc: ['perc', 'percs', 'percussion', 'percuss', 'percusn'], drum: ['drum', 'drums', 'drm', 'kit'], kit: ['kit', 'drums'],
  wood: ['wood', 'woodblock', 'block', 'wblock'], block: ['block', 'woodblock', 'wblock'], clave: ['clave', 'claves'],
};
const matchesWord = (q, w) => w === q || (q.length >= 3 && w.startsWith(q));

let sampleIndex = null;   // [{label, root, rel, words, size, seconds, rate, bits, channels}]
function wavInfo(file) {
  try {
    const fd = fs.openSync(file, 'r'), b = Buffer.alloc(4096); fs.readSync(fd, b, 0, 4096, 0); fs.closeSync(fd);
    if (b.toString('ascii', 0, 4) !== 'RIFF') return {};
    let i = 12, fmt = null;
    while (i + 8 <= b.length) {
      const id = b.toString('ascii', i, i + 4), n = b.readUInt32LE(i + 4);
      if (id === 'fmt ') fmt = { channels: b.readUInt16LE(i + 10), rate: b.readUInt32LE(i + 12), bits: b.readUInt16LE(i + 22) };
      if (id === 'data' && fmt) return { ...fmt, seconds: +(n / (fmt.rate * fmt.channels * fmt.bits / 8)).toFixed(3) };
      i += 8 + n + (n & 1);
    }
    return fmt || {};
  } catch { return {}; }
}
function buildIndex() {
  const out = [];
  for (const { label, path: root } of sampleFolders()) {
    const walk = (dir, depth) => {
      if (depth > 8) return;
      let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (e.name.startsWith('.')) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, depth + 1);
        else if (AUDIO_EXT.has(path.extname(e.name).toLowerCase())) {
          const rel = path.relative(root, full), st = fs.statSync(full);
          const info = path.extname(e.name).toLowerCase() === '.wav' ? wavInfo(full) : {};
          out.push({ label, root, rel, words: words(label + ' ' + rel.replace(/\.[^.]+$/, '')), size: st.size, ...info });
        }
      }
    };
    walk(root, 0);
  }
  sampleIndex = out;
  return out;
}

server.registerTool('list_sample_folders', {
  title: 'Sample folders on this computer',
  description: 'The sample folders set up on this computer (e.g. the user\'s Fairlight libraries): how many sounds each has and its subfolders. ' +
    'Search them with search_local_samples; load with load_sample { file }.',
  inputSchema: { rescan: z.boolean().optional().describe('read the folders again (after adding files or folders)') },
}, async ({ rescan }) => {
  try {
    const folders = sampleFolders();
    if (!folders.length) throw new Error(NO_FOLDERS);
    if (rescan || !sampleIndex) buildIndex();
    return result(folders.map(f => {
      const mine = sampleIndex.filter(x => x.label === f.label);
      const subs = {};
      for (const x of mine) { const top = x.rel.split(path.sep)[0]; if (x.rel.includes(path.sep)) subs[top] = (subs[top] || 0) + 1; }
      return { label: f.label, path: f.path, exists: fs.existsSync(f.path), sounds: mine.length, subfolders: subs };
    }));
  } catch (e) { return failure(e); }
});

server.registerTool('search_local_samples', {
  title: 'Search sample folders on this computer',
  description: 'Search the user\'s own sample folders by words in file and folder names. Knows common abbreviations ' +
    '(kick = BD/KIK, hi-hat = HH/HHCL/HHOP, snare = SNR/SD, rim = XSTICK/CROSSTIX, cymbal = CYM/CRASH/RIDE…). ' +
    'Returns file references to pass to load_sample { file }.',
  inputSchema: {
    query: z.string().min(1).describe('e.g. "kick dry", "closed hat", "cowbell", "conga", "KitLive snare"'),
    folder: z.string().optional().describe('only this folder label (see list_sample_folders)'),
    max_seconds: z.number().min(0.05).max(60).optional(),
    count: z.number().int().min(1).max(50).default(15),
  },
}, async ({ query, folder, max_seconds, count = 15 }) => {
  try {
    if (!sampleFolders().length) throw new Error(NO_FOLDERS);
    if (!sampleIndex) buildIndex();
    const terms = words(query).map(t => SYNONYMS[t] || [t]);
    const hits = [];
    for (const x of sampleIndex) {
      if (folder && x.label.toLowerCase() !== folder.toLowerCase()) continue;
      if (max_seconds && x.seconds && x.seconds > max_seconds) continue;
      let score = 0;
      for (const alts of terms) if (alts.some(a => x.words.some(w => matchesWord(a, w)))) score++;
      if (score) hits.push({ x, score });
    }
    const depth = (x) => x.rel.split(path.sep).length;   // of copies, the one nearest its folder's top is kept
    hits.sort((a, b) => b.score - a.score || (a.x.seconds || 9) - (b.x.seconds || 9) || depth(a.x) - depth(b.x) || a.x.rel.localeCompare(b.x.rel));
    // the same sound in two places (a library and a copy of it): listed once
    const once = new Set();
    const uniq = hits.filter(({ x }) => { const k = path.basename(x.rel).toLowerCase() + ':' + x.size; return once.has(k) ? false : once.add(k); });
    hits.length = 0; hits.push(...uniq);
    const full = hits.filter(h => h.score === terms.length);
    const list = (full.length ? full : hits).slice(0, count);
    return result({
      matched: full.length ? `all words (${full.length} sounds)` : `some words only (${hits.length} sounds)`,
      samples: list.map(({ x }) => ({ file: `${x.label}/${x.rel}`, seconds: x.seconds ?? null,
        rate: x.rate ?? null, bits: x.bits ?? null, kb: Math.round(x.size / 1024) })),
    });
  } catch (e) { return failure(e); }
});

// "Label/sub/path.wav" (from search_local_samples) → an absolute path inside that folder, or an error
function resolveSampleFile(ref) {
  for (const f of sampleFolders()) {
    if (ref === f.label || !ref.startsWith(f.label + '/')) continue;
    const full = path.resolve(f.path, ref.slice(f.label.length + 1));
    const real = fs.realpathSync(full), rootReal = fs.realpathSync(f.path);
    if (!real.startsWith(rootReal + path.sep)) throw new Error('that file is outside the sample folder');
    if (!AUDIO_EXT.has(path.extname(real).toLowerCase())) throw new Error('not an audio file');
    return { full: real, label: f.label, rel: path.relative(rootReal, real) };
  }
  throw new Error(`no sample folder for "${ref}"; use a file reference from search_local_samples`);
}

server.registerTool('find_samples', {
  title: 'Find free samples',
  description: 'Search Freesound.org for free drum and percussion samples. Returns id, name, author, license, length, tags and a preview link. ' +
    'Load one with load_sample. Default license cc0 (public domain, no credit needed).',
  inputSchema: {
    query: z.string().min(1).describe('words, e.g. "808 cowbell", "gated snare 80s", "electro clap", "linn drum rimshot"'),
    license: z.enum(['cc0', 'attribution', 'any']).default('cc0')
      .describe('cc0: public domain; attribution: also CC BY (credit the author); any: also non-commercial-only licenses'),
    max_seconds: z.number().min(0.1).max(30).default(3).describe('longest sound to return'),
    count: z.number().int().min(1).max(30).default(10),
    page: z.number().int().min(1).default(1),
  },
}, async ({ query, license = 'cc0', max_seconds = 3, count = 10, page = 1 }) => {
  const key = freesoundKey();
  if (!key) return failure(new Error(NO_KEY));
  try {
    const filter = [`duration:[0 TO ${max_seconds}]`, LICENSES[license] && `license:${LICENSES[license]}`].filter(Boolean).join(' ');
    const q = new URLSearchParams({ query, filter, page: String(page), page_size: String(count), sort: 'score',
      fields: 'id,name,username,license,duration,tags,avg_rating,num_downloads,url,previews' });
    const j = await getJson(`${FREESOUND_API}/search/text/?${q}&token=${encodeURIComponent(key)}`);
    return result({
      total: j.count, page,
      samples: (j.results || []).map(x => ({
        id: x.id, name: x.name, author: x.username, license: licenseName(x.license), seconds: +(+x.duration).toFixed(2),
        tags: (x.tags || []).slice(0, 8), rating: x.avg_rating ? +(+x.avg_rating).toFixed(1) : null, downloads: x.num_downloads,
        page: x.url, preview: x.previews?.['preview-hq-mp3'],
      })),
    });
  } catch (e) { return failure(e); }
});

server.registerTool('load_sample', {
  title: 'Load a free sample',
  description: 'Load a sample (a file from the user\'s sample folders via search_local_samples, a Freesound id from find_samples, ' +
    'or a direct https link to a WAV/MP3/AIFF/FLAC/OGG) and put it in a kit slot, ' +
    'as it is or changed with edits; or into the Sample Editor (to: "editor") for the user to work on. Its source and license are kept for the credits. ' +
    'Replaces that slot\'s sound: back up first unless the user asked for a new kit.',
  inputSchema: {
    file: z.string().optional().describe('a sample on this computer: a file reference from search_local_samples ("Label/sub/name.wav")'),
    id: z.number().int().optional().describe('Freesound sound id'),
    url: z.string().url().optional().describe('a direct https link to a sound file (when not using id); say where it is from in source'),
    source: z.object({ title: z.string(), author: z.string(), license: z.string(), url: z.string().optional() }).partial().optional()
      .describe('for url loads: what it is and its license (Freesound ids fill this in)'),
    slot: z.enum(['bass','snare','hihat','claps','cabasa','tamb','tom','conga','cowbell','rimshot']).optional(),
    to: z.enum(['slot', 'editor']).default('slot'),
    name: z.string().max(24).optional(),
    edits: z.object({
      trim_silence: z.boolean().optional().describe('cut leading silence (default true)'),
      start_ms: z.number().optional(), length_ms: z.number().optional(),
      reverse: z.boolean().optional(),
      pitch: z.number().optional().describe('semitones -24..24, sampler-style (higher = shorter)'),
      highpass_hz: z.number().optional(), lowpass_hz: z.number().optional(),
      distortion: z.enum(['off', 'hard clip', 'fold', 'crush']).optional(), distortion_amount: z.number().optional(),
      echoes: z.number().optional(), echo_delay_ms: z.number().optional(), echo_fade: z.number().optional(),
      drive: z.number().optional().describe('0..100 saturation'),
      normalize: z.boolean().optional().describe('default true (peak 0.95)'), gain_db: z.number().optional(),
      gate_ms: z.number().optional().describe('cut the sound here after the effects (gated reverb: echoes then gate_ms ~250–450)'),
      fade_in_ms: z.number().optional(), fade_out_ms: z.number().optional(),
    }).optional(),
    play: z.boolean().optional(),
  },
}, async ({ file: ref, id, url, source, slot, to = 'slot', name, edits = {}, play }) => {
  try {
    if ([ref, id, url].filter(v => v != null).length !== 1) throw new Error('give one of file (this computer), id (Freesound) or url');
    if (to === 'slot' && !slot) throw new Error('slot is needed (or to: "editor")');
    let src = source || {}, file;
    if (ref != null) {
      const f = resolveSampleFile(ref);
      if (fs.statSync(f.full).size > MAX_DOWNLOAD) throw new Error(`the file is over ${MAX_DOWNLOAD / 1e6} MB`);
      file = fs.readFileSync(f.full);
      src = { title: path.basename(f.rel).replace(/\.[^.]+$/, ''), author: f.label, license: 'your own library', url: null, file: `${f.label}/${f.rel}` };
    } else if (id != null) {
      const key = freesoundKey();
      if (!key) throw new Error(NO_KEY);
      const s = await getJson(`${FREESOUND_API}/sounds/${id}/?fields=id,name,username,license,url,previews,duration&token=${encodeURIComponent(key)}`);
      src = { title: s.name, author: s.username, license: licenseName(s.license), url: s.url };
      file = await download(s.previews['preview-hq-mp3']);
    } else {
      file = await download(url);
      src = { title: src.title || decodeURIComponent(new URL(url).pathname.split('/').pop() || 'sample'), author: src.author || 'unknown',
        license: src.license || 'unknown', url: src.url || url };
    }
    const changed = Object.keys(edits).some(k => !['trim_silence', 'normalize'].includes(k));
    const r = await ask('load_audio', { slot, to, name: name || src.title, source: { ...src, ...(changed ? { modified: true } : {}) },
      audioBase64: file.toString('base64'), edits, play });
    return result({ ...r, source: src,
      ...(/BY-NC|non-commercial/i.test(src.license) ? { warning: 'non-commercial license: fine for personal use, not for released or sold music' } : {}),
      ...(/CC BY/.test(src.license) ? { credit: `credit "${src.title}" by ${src.author} (${src.license}) if you release music with it` } : {}) });
  } catch (e) { return failure(e); }
});

server.registerTool('sample_credits', {
  title: 'Credits for downloaded samples',
  description: 'The kit sounds that came from downloads, with title, author, license and link. Bank zips get these as CREDITS.txt.',
  inputSchema: {},
}, call('sample_credits'));

server.registerTool('send_patterns_to_luma1', {
  title: 'Send patterns to the Luma-1',
  description: 'Send all 100 patterns and the chains to the connected Luma-1\'s active pattern memory, replacing what it has. Only when the user asks.',
  inputSchema: {},
}, call('send_patterns_to_luma1'));

await server.connect(new StdioServerTransport());
log('MCP server ready');
