import { test, expect, Page } from '@playwright/test';
import { Client } from '../../../mcp/luma-beats/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../../../mcp/luma-beats/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import WebSocket from '../../../mcp/luma-beats/node_modules/ws/wrapper.mjs';
import path from 'path';
import fs from 'fs';
import os from 'os';

// The Claude link: the luma-beats MCP server (mcp/luma-beats) and the page's side of it
// (js/luma_claude.js). Each test runs the real server over stdio, as Claude would, and the page
// connects to it when its MCP button is turned on.

test.describe.configure({ mode: 'serial' });

let client: Client;
let port: number;
const backups = fs.mkdtempSync(path.join(os.tmpdir(), 'luma-backups-'));

test.beforeAll(async ({}, info) => {
  port = 47900 + info.workerIndex;
  const transport = new StdioClientTransport({
    command: 'node', args: [path.resolve(__dirname, '../../../mcp/luma-beats/server.mjs')],
    env: { ...process.env, LUMA_BEATS_PORT: String(port), LUMA_BEATS_BACKUPS: backups } as Record<string, string>,
    stderr: 'ignore',
  });
  client = new Client({ name: 'test', version: '0' });
  await client.connect(transport);
});
test.afterAll(async () => { await client?.close(); });

async function tool(name: string, args: Record<string, unknown> = {}) {
  const r: any = await client.callTool({ name, arguments: args });
  const text = r.content[0].text;
  return r.isError ? { error: text } : JSON.parse(text);
}

async function openLinked(page: Page) {
  await page.addInitScript((p) => { (window as any).LUMA_CLAUDE_PORT = p; }, port);
  await page.goto('/luma1/');
  await page.evaluate(() => { try { localStorage.removeItem('claudeLink'); } catch (e) {} });
  await page.locator('#claude_link').click();
  await expect(page.locator('#claude_link')).toHaveValue('MCP On');
  await expect.poll(async () => (await tool('luma_status')).mode ?? null).toBe('luma1');
}

test('without a page, the tools say how to connect', async () => {
  const r = await tool('luma_status');
  expect(r.error).toContain('turn on the MCP button');
});

test('the MCP button connects, and status shows the kit and patterns', async ({ page }) => {
  await openLinked(page);
  const s = await tool('luma_status');
  expect(s.kit.map((k: any) => k.slot)).toEqual(['bass','snare','hihat','claps','cabasa','tamb','tom','conga','cowbell','rimshot']);
  expect(s.kit[6].maxBytes).toBe(16384);   // TOM holds 16 KB
  expect(s.patternsWithHits.length).toBeGreaterThan(0);   // the default bank
  expect(s.voices).toHaveLength(12);
});

test('set_pattern writes into the next empty slot; get_pattern reads it back; Undo takes it out', async ({ page }) => {
  await openLinked(page);
  const before = await tool('luma_status');
  const empty = [...Array(100).keys()].find(n => !before.patternsWithHits.includes(n));
  const w = await tool('set_pattern', {
    steps: 16, bpm: 96, shuffle: '16:58', name: 'boom bap',
    rows: { bass: 'X... ..x. X.x. ....', snare: '.... X... .... X..x', hihat: 'x.X. x.X. x.X. x.Xo' },
    ratchets: { hihat: { '15': 3 } }, nudges: { snare: { '13': 2 } },
  });
  expect(w.error).toBeUndefined();
  expect(w.slot).toBe(empty);
  expect(w.bpm).toBe(96);
  const r = await tool('get_pattern', { slot: w.slot });
  expect(r.rows).toEqual({ bass: 'X... ..x. X.x. ....', snare: '.... X... .... X..x', hihat: 'x.X. x.X. x.X. x.Xo' });
  expect(r.ratchets).toEqual({ hihat: { 15: 3 } });
  expect(r.nudges).toEqual({ snare: { 13: 2 } });
  expect(r.shuffle).toEqual({ bass: '16:58', snare: '16:58', hihat: '16:58' });
  await expect(page.locator('#pattern_editor_tab')).toBeVisible();
  // Undo puts the patterns back as they were
  await page.locator('#seqUndoBtn').click();
  expect((await tool('luma_status')).patternsWithHits).toEqual(before.patternsWithHits);
});

test('set_pattern refuses what would lose or break something, and changes nothing', async ({ page }) => {
  await openLinked(page);
  const before = await tool('luma_status');
  const used = before.patternsWithHits[0];
  expect((await tool('set_pattern', { slot: used, rows: { bass: 'X...' } })).error).toContain('overwrite: true');
  expect((await tool('set_pattern', { rows: { tom_hi: 'X...', tom_lo: 'X...' } })).error).toContain('tom high and low');
  expect((await tool('set_pattern', { rows: { claps: 'o...' } })).error).toContain('only the hi-hat');
  expect((await tool('set_pattern', { rows: { bass: 'X...' }, ratchets: { bass: { '1': 5 } } })).error).toContain('isn\'t one of');
  expect((await tool('set_pattern', { steps: 8, rows: { bass: 'X...X...X' } })).error).toContain('9 steps given');
  expect((await tool('luma_status')).patternsWithHits).toEqual(before.patternsWithHits);
  // overwrite replaces it
  const w = await tool('set_pattern', { slot: used, overwrite: true, steps: 4, rows: { bass: 'X.X.' } });
  expect(w.slot).toBe(used);
  expect((await tool('get_pattern', { slot: used })).rows).toEqual({ bass: 'X.X.' });
});

test('set_chain, play and stop', async ({ page }) => {
  await openLinked(page);
  const a = (await tool('set_pattern', { rows: { bass: 'X...X...X...X...', claps: '....X.......X...' } })).slot;
  const b = (await tool('set_pattern', { rows: { bass: 'X...X...X...X.X.', snare: '....X...X.X.XXXX' } })).slot;
  const c = await tool('set_chain', { chain: 8, patterns: [a, a, a, b] });
  expect(c).toEqual({ chain: 8, patterns: [a, a, a, b] });
  expect((await tool('luma_status')).chains).toContainEqual({ chain: 8, patterns: [a, a, a, b] });
  expect((await tool('play', { chain: 8 })).playing).toBe('chain 8');
  expect((await tool('luma_status')).playingChain).toBe(8);
  expect(await tool('stop')).toEqual({ playing: false });
  expect((await tool('play', { slot: b })).playing).toBe(`pattern ${String(b).padStart(2, '0')}`);
  expect((await tool('luma_status')).playing).toBe(true);
  await tool('stop');
});

test('make_sound puts a Drum Synth sound in a kit slot', async ({ page }) => {
  await openLinked(page);
  const info = await tool('synth_info');
  expect(Object.keys(info.presets)).toContain('Snare');
  expect(info.controls.bodyPitch).toMatchObject({ min: 20, max: 2000 });
  const s = await tool('make_sound', { slot: 'bass', preset: 'Bass', params: { bodyPitch: 45, bodyDecay: 900, length: '32k' }, name: '808ish' });
  expect(s).toMatchObject({ slot: 'bass', name: '808ish' });
  expect(s.bytes).toBeGreaterThan(30000);
  expect(await page.evaluate('bank[0].name')).toBe('808ish');
  // a TOM sound is cut to the 16 KB the slot holds
  expect((await tool('make_sound', { slot: 'tom', preset: 'Tom', params: { length: '32k' } })).bytes).toBeLessThanOrEqual(16384);
  expect((await tool('make_sound', { slot: 'snare', params: { bodyPitch: 'high' } })).error).toContain('a number');
  expect((await tool('make_sound', { slot: 'snare', preset: 'LM-1 Hihat' })).error).toContain('hihat slot');
});

test('backup saves the kit and patterns as a bank zip; new_pattern_bank empties the patterns and keeps the kit', async ({ page }) => {
  await openLinked(page);
  await tool('make_sound', { slot: 'cowbell', preset: 'Cowbell', name: 'Bell' });
  const before = await tool('luma_status');
  const b = await tool('backup');
  expect(b.error).toBeUndefined();
  expect(path.dirname(b.saved)).toBe(backups);
  const zip = fs.readFileSync(b.saved);
  expect(zip.subarray(0, 2).toString()).toBe('PK');
  expect(zip.includes(Buffer.from('BANKNAME.TXT'))).toBe(true);
  expect(zip.includes(Buffer.from('_ram.bin'))).toBe(true);   // the patterns went in too
  const n = await tool('new_pattern_bank', { name: 'Electro' });
  expect(n).toMatchObject({ name: 'Electro', patterns: 0, chains: 0, patternMemoryFree: 0xC000 - 0xA468 });
  const after = await tool('luma_status');
  expect(after.patternsWithHits).toEqual([]);
  expect(after.chains).toEqual([]);
  expect(after.patternBank).toBe('Electro');
  expect(after.kit).toEqual(before.kit);
  // the empty bank takes patterns, and its first one goes in 00
  expect((await tool('set_pattern', { rows: { bass: 'X...X...' }, steps: 8 })).slot).toBe(0);
  // and its RAM is still a Luma-1 pattern image
  expect(await page.evaluate('ram_dump.length === 8192 && ram_dump[53] === 0x5A')).toBe(true);
});

test('turning the button off disconnects', async ({ page }) => {
  await openLinked(page);
  await page.locator('#claude_link').click();
  await expect(page.locator('#claude_link')).toHaveValue('MCP Off');
  await expect.poll(async () => (await tool('luma_status')).error ?? '').toContain('not connected');
});

test('a second LumaTools tab takes the link; the first turns its button off', async ({ page, context }) => {
  await openLinked(page);
  // the setting is remembered, so a new tab links by itself
  const second = await context.newPage();
  await second.addInitScript((p) => { (window as any).LUMA_CLAUDE_PORT = p; }, port);
  await second.goto('/luma1/');
  await expect(page.locator('#claude_link')).toHaveValue('MCP Off');
  await expect(second.locator('#claude_link')).toHaveValue('MCP On');
  await page.waitForTimeout(3500);   // the first one doesn't try again by itself
  await expect(page.locator('#claude_link')).toHaveValue('MCP Off');
  expect((await tool('luma_status')).mode).toBe('luma1');
});

test('hovering the MCP button shows a card with its state and how to use it', async ({ page }) => {
  await page.addInitScript((p) => { (window as any).LUMA_CLAUDE_PORT = p; }, port);
  await page.goto('/luma1/');
  const tip = page.locator('#mcp_tip');
  await expect(tip).toBeHidden();
  await page.locator('#claude_link').hover();
  await expect(tip).toBeVisible();
  await expect(tip).toContainText('How to use it');
  await expect(tip.locator('.mcp-tip-status')).toContainText('Off');
  await page.mouse.move(5, 600);
  await expect(tip).toBeHidden();
  await page.locator('#claude_link').click();   // on: connects to the test server
  await page.locator('#claude_link').hover();
  await expect(tip.locator('.mcp-tip-status')).toContainText('Connected');
});

test('the server only lets LumaTools pages connect', async () => {
  const tryOrigin = (origin?: string) => new Promise<boolean>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, origin === undefined ? {} : { headers: { Origin: origin } });
    ws.on('open', () => { ws.close(); resolve(true); });
    ws.on('error', () => resolve(false));
  });
  expect(await tryOrigin('https://example.com')).toBe(false);
  expect(await tryOrigin('https://luma.tools.example.com')).toBe(false);
  // file:// pages and sandboxed frames on any site are "null"; programs send no Origin: both refused by default
  expect(await tryOrigin('null')).toBe(false);
  expect(await tryOrigin(undefined)).toBe(false);
  expect(await tryOrigin('https://luma.tools')).toBe(true);
  expect(await tryOrigin('http://localhost:8085')).toBe(true);
});
