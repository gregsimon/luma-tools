import { test, expect, Page } from '@playwright/test';
import { Client } from '../../../mcp/luma-beats/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../../../mcp/luma-beats/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import http from 'http';
import path from 'path';
import fs from 'fs';
import os from 'os';

// Free samples through the luma-beats MCP server: find_samples / load_sample / sample_credits,
// against a stand-in for the Freesound API (FREESOUND_API_BASE), so no network or real key is used.

test.describe.configure({ mode: 'serial' });

// A test sound: 50 ms of silence, then 300 ms of a decaying 200 Hz tone, stereo 44.1 kHz WAV
function wav(seconds = 0.35, rate = 44100) {
  const n = Math.round(seconds * rate), data = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const t = i / rate, v = t < 0.05 ? 0 : Math.sin(2 * Math.PI * 200 * t) * Math.exp(-(t - 0.05) * 8) * 0.5;
    const s = Math.round(v * 32767);
    data.writeInt16LE(s, i * 4); data.writeInt16LE(s, i * 4 + 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

let client: Client, port: number, api: http.Server, apiBase: string;
const seen: string[] = [];
const backups = fs.mkdtempSync(path.join(os.tmpdir(), 'luma-backups-'));

const SOUNDS: Record<number, any> = {
  101: { id: 101, name: 'Tight Electro Clap', username: 'alice', license: 'http://creativecommons.org/publicdomain/zero/1.0/', duration: 0.35 },
  102: { id: 102, name: 'Dusty Rim', username: 'bob', license: 'https://creativecommons.org/licenses/by/4.0/', duration: 0.35 },
  103: { id: 103, name: 'NC Cowbell', username: 'carol', license: 'http://creativecommons.org/licenses/by-nc/4.0/', duration: 0.35 },
};

async function startServer(env: Record<string, string>) {
  const transport = new StdioClientTransport({
    command: 'node', args: [path.resolve(__dirname, '../../../mcp/luma-beats/server.mjs')],
    env: { ...process.env, ...env } as Record<string, string>, stderr: 'ignore',
  });
  const c = new Client({ name: 'test', version: '0' });
  await c.connect(transport);
  return c;
}

test.beforeAll(async ({}, info) => {
  port = 48000 + info.workerIndex;
  api = http.createServer((req, res) => {
    seen.push(req.url!);
    const u = new URL(req.url!, 'http://x');
    const withPreview = (s: any) => ({ ...s, url: `https://freesound.org/s/${s.id}/`, tags: ['clap', 'electro'],
      previews: { 'preview-hq-mp3': `${apiBase}/preview/${s.id}.wav` } });
    if (u.searchParams.get('token') === 'bad') { res.writeHead(401); return res.end('{}'); }
    if (u.pathname === '/search/text/') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ count: 3, results: Object.values(SOUNDS).map(withPreview) }));
    }
    const m = u.pathname.match(/^\/sounds\/(\d+)\/$/);
    if (m && SOUNDS[+m[1]]) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(withPreview(SOUNDS[+m[1]]))); }
    if (u.pathname.startsWith('/preview/') || u.pathname === '/direct/kick.wav') { res.writeHead(200, { 'Content-Type': 'audio/wav' }); return res.end(wav()); }
    res.writeHead(404); res.end();
  });
  await new Promise<void>(r => api.listen(0, '127.0.0.1', () => r()));
  apiBase = `http://127.0.0.1:${(api.address() as any).port}`;
  client = await startServer({ LUMA_BEATS_PORT: String(port), FREESOUND_API_BASE: apiBase, FREESOUND_API_KEY: 'test-key',
    LUMA_BEATS_BACKUPS: backups });
});
test.afterAll(async () => { await client?.close(); api?.close(); });

async function tool(name: string, args: Record<string, unknown> = {}, c = client) {
  const r: any = await c.callTool({ name, arguments: args });
  const text = r.content[0].text;
  return r.isError ? { error: text } : JSON.parse(text);
}

async function openLinked(page: Page) {
  await page.addInitScript((p) => { (window as any).LUMA_CLAUDE_PORT = p; }, port);
  await page.goto('/luma1/');
  await page.locator('#claude_link').click();
  await expect(page.locator('#claude_link')).toHaveValue('MCP On');
}

test('find_samples searches with the license and length asked for, and says what each license means', async () => {
  const r = await tool('find_samples', { query: 'electro clap', max_seconds: 2 });
  expect(r.samples.map((s: any) => s.license)).toEqual(['CC0 (public domain)', 'CC BY (credit the author)', 'CC BY-NC (credit, non-commercial only)']);
  expect(r.samples[0]).toMatchObject({ id: 101, name: 'Tight Electro Clap', author: 'alice', seconds: 0.35 });
  const q = new URL(seen.filter(u => u.startsWith('/search/')).pop()!, 'http://x').searchParams;
  expect(q.get('query')).toBe('electro clap');
  expect(q.get('filter')).toBe('duration:[0 TO 2] license:"Creative Commons 0"');
  expect(q.get('token')).toBe('test-key');
  await tool('find_samples', { query: 'rim', license: 'attribution' });
  expect(new URL(seen.filter(u => u.startsWith('/search/')).pop()!, 'http://x').searchParams.get('filter'))
    .toBe('duration:[0 TO 3] license:("Creative Commons 0" OR "Attribution")');
});

test('without an API key, the tools explain how to get one (and never ask for it in chat)', async ({}, info) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'luma-home-'));
  const env: Record<string, string> = { LUMA_BEATS_PORT: String(port + 50), HOME: home, FREESOUND_API_BASE: apiBase };
  const c = await startServer({ ...env, FREESOUND_API_KEY: '' });
  const r = await tool('find_samples', { query: 'kick' }, c);
  expect(r.error).toContain('freesound.org/apiv2/apply');
  expect(r.error).toContain(path.join(home, '.config', 'luma-beats', 'freesound_api_key'));
  expect(r.error).toContain("Don't ask the user to paste the key");
  // the key file works
  fs.mkdirSync(path.join(home, '.config', 'luma-beats'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'luma-beats', 'freesound_api_key'), 'file-key\n');
  expect((await tool('find_samples', { query: 'kick' }, c)).samples).toHaveLength(3);
  expect(seen.pop()).toContain('token=file-key');
  await c.close();
});

test('load_sample puts a Freesound sample in a slot: decoded, mono, 24 kHz, leading silence trimmed, credited', async ({ page }) => {
  await openLinked(page);
  const r = await tool('load_sample', { id: 101, slot: 'claps' });
  expect(r.error).toBeUndefined();
  expect(r).toMatchObject({ slot: 'claps', name: 'Tight Electro Clap', rate: 24000 });
  expect(r.seconds).toBeGreaterThan(0.28); expect(r.seconds).toBeLessThan(0.31);   // 0.35 s less the 50 ms of silence
  expect(await page.evaluate('bank[3].name')).toBe('Tight Electro Clap');
  // the hit starts at once: the first few samples aren't silence
  expect(await page.evaluate(`(() => { const d = bank[3].sampleData; let loud = 0;
    for (let i = 0; i < 200; i++) if (Math.abs(ulaw_to_linear(~d[i] & 0xff)) > 1000) loud++; return loud; })()`)).toBeGreaterThan(20);
  expect(await tool('sample_credits')).toEqual([{ slot: 'claps', name: 'Tight Electro Clap',
    source: { title: 'Tight Electro Clap', author: 'alice', license: 'CC0 (public domain)', url: 'https://freesound.org/s/101/' } }]);
});

test('edits change the sound: pitch up shortens it, length and reverse, and a CC BY sample says what to credit', async ({ page }) => {
  await openLinked(page);
  const plain = await tool('load_sample', { id: 102, slot: 'rimshot' });
  const up = await tool('load_sample', { id: 102, slot: 'rimshot', edits: { pitch: 12 } });
  expect(up.seconds).toBeCloseTo(plain.seconds / 2, 1);
  expect(up.credit).toContain('"Dusty Rim" by bob');
  const cut = await tool('load_sample', { id: 102, slot: 'rimshot', edits: { length_ms: 100, reverse: true, distortion: 'crush', distortion_amount: 60, lowpass_hz: 3000 } });
  expect(cut.seconds).toBeCloseTo(0.1, 2);
  expect((await tool('sample_credits'))[0].source.modified).toBe(true);
  // length_ms cuts before the echoes; gate_ms cuts after them
  const echoed = await tool('load_sample', { id: 102, slot: 'snare', edits: { echoes: 5, echo_delay_ms: 20, length_ms: 200 } });
  expect(echoed.seconds).toBeCloseTo(0.3, 2);
  const gated = await tool('load_sample', { id: 102, slot: 'snare', edits: { echoes: 5, echo_delay_ms: 20, gate_ms: 200 } });
  expect(gated.seconds).toBeCloseTo(0.2, 2);
  expect((await tool('load_sample', { id: 103, slot: 'cowbell' })).warning).toContain('non-commercial');
  expect((await tool('load_sample', { id: 102, slot: 'rimshot', edits: { pitch: 40 } })).error).toContain('pitch: a number from -24 to 24');
});

test('a credit goes when the slot gets another sound, and bank zips carry CREDITS.txt', async ({ page }) => {
  await openLinked(page);
  await tool('load_sample', { id: 101, slot: 'claps' });
  await tool('load_sample', { id: 102, slot: 'rimshot' });
  await tool('make_sound', { slot: 'claps', preset: 'Claps' });   // the clap is replaced
  expect((await tool('sample_credits')).map((c: any) => c.slot)).toEqual(['rimshot']);
  const b = await tool('backup');
  const zip = fs.readFileSync(b.saved);
  expect(zip.includes(Buffer.from('CREDITS.txt'))).toBe(true);
  const text = await page.evaluate('claudeCreditsText()');
  expect(text).toContain('RIMSHOT: "Dusty Rim" by bob, CC BY (credit the author) (https://freesound.org/s/102/)');
  expect(text).not.toContain('CLAPS');
});

test('a direct link loads too, into the Sample Editor, and its credit follows it into a slot', async ({ page }) => {
  await openLinked(page);
  const r = await tool('load_sample', { url: `${apiBase}/direct/kick.wav`, to: 'editor',
    source: { title: 'Free Kick', author: 'dave', license: 'CC0' } });
  expect(r).toMatchObject({ to: 'editor', name: 'Free Kick' });
  await expect(page.locator('#sample_editor_tab')).toBeVisible();
  expect(await page.evaluate('editorSampleLength')).toBe(r.samples);
  await page.evaluate('copyWaveFormBetweenSlots(255, 0)');
  expect((await tool('sample_credits')).find((c: any) => c.slot === 'bass').source.title).toBe('Free Kick');
  expect((await tool('load_sample', { url: 'http://example.com/a.wav', slot: 'bass' })).error).toContain('only https');
  expect((await tool('load_sample', { slot: 'bass' })).error).toContain('give one of');
});
