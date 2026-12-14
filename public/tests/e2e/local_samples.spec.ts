import { test, expect, Page } from '@playwright/test';
import { Client } from '../../../mcp/luma-beats/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../../../mcp/luma-beats/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import path from 'path';
import fs from 'fs';
import os from 'os';

// The user's own sample folders through the luma-beats MCP server: list_sample_folders,
// search_local_samples (abbreviations old libraries use), load_sample { file }.

test.describe.configure({ mode: 'serial' });

function wav(seconds: number, rate = 30200, bits = 8) {
  const n = Math.round(seconds * rate), bps = bits / 8, data = Buffer.alloc(n * bps);
  for (let i = 0; i < n; i++) {
    const v = Math.sin(2 * Math.PI * 180 * i / rate) * Math.exp(-i / rate * 10) * 0.6;
    if (bits === 8) data[i] = Math.round(128 + v * 127); else data.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * bps, 28); h.writeUInt16LE(bps, 32);
  h.writeUInt16LE(bits, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luma-samples-'));
const put = (rel: string, buf: Buffer) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), buf); };
put('IIX/DRUMS/BD1.WAV', wav(0.5));
put('IIX/DRUMS/SNR2.WAV', wav(0.5));
put('IIX/PERCUSN1/COWBELL1.WAV', wav(0.5));
put('IIX/PERCUSN1/XSTICK.WAV', wav(0.3));
put('III/KitLive11/KitLive11_sv005_KitLive11-HHCL1.wav', wav(0.17, 44100, 16));
put('III/KitLive11/KitLive11_sv001_KitLive11-KICK.wav', wav(0.45, 44100, 16));
put('III/Copy/KitLive11/KitLive11_sv001_KitLive11-KICK.wav', wav(0.45, 44100, 16));   // the same sound again
put('III/Cymbals/CymbRide13_sv001_long.wav', wav(4, 44100, 16));
fs.writeFileSync(path.join(root, 'secret.wav'), wav(0.1));   // outside both folders

let client: Client, port: number;
test.beforeAll(async ({}, info) => {
  port = 48100 + info.workerIndex;
  client = new Client({ name: 'test', version: '0' });
  await client.connect(new StdioClientTransport({
    command: 'node', args: [path.resolve(__dirname, '../../../mcp/luma-beats/server.mjs')], stderr: 'ignore',
    env: { ...process.env, LUMA_BEATS_PORT: String(port),
      LUMA_BEATS_SAMPLE_FOLDERS: JSON.stringify([{ label: 'Fairlight IIX', path: path.join(root, 'IIX') }, { label: 'Fairlight III', path: path.join(root, 'III') }]) } as Record<string, string>,
  }));
});
test.afterAll(async () => { await client?.close(); });

async function tool(name: string, args: Record<string, unknown> = {}) {
  const r: any = await client.callTool({ name, arguments: args });
  return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
}
async function openLinked(page: Page) {
  await page.addInitScript((p) => { (window as any).LUMA_CLAUDE_PORT = p; }, port);
  await page.goto('/luma1/');
  await page.locator('#claude_link').click();
  await expect(page.locator('#claude_link')).toHaveValue('MCP On');
}
const files = (r: any) => r.samples.map((s: any) => s.file);

test('list_sample_folders counts the sounds in each folder and its subfolders', async () => {
  const r = await tool('list_sample_folders');
  expect(r.map((f: any) => [f.label, f.sounds])).toEqual([['Fairlight IIX', 4], ['Fairlight III', 4]]);
  expect(r[0].subfolders).toEqual({ DRUMS: 2, PERCUSN1: 2 });
});

test('search knows the abbreviations old libraries use, lists a copied sound once, and filters by length and folder', async () => {
  expect(files(await tool('search_local_samples', { query: 'kick' })).sort()).toEqual(['Fairlight III/KitLive11/KitLive11_sv001_KitLive11-KICK.wav', 'Fairlight IIX/DRUMS/BD1.WAV'].sort());
  expect(files(await tool('search_local_samples', { query: 'snare' }))).toEqual(['Fairlight IIX/DRUMS/SNR2.WAV']);
  expect(files(await tool('search_local_samples', { query: 'closed hat' }))).toEqual(['Fairlight III/KitLive11/KitLive11_sv005_KitLive11-HHCL1.wav']);
  expect(files(await tool('search_local_samples', { query: 'rim' }))).toEqual(['Fairlight IIX/PERCUSN1/XSTICK.WAV']);
  expect(files(await tool('search_local_samples', { query: 'cymbal' }))).toEqual(['Fairlight III/Cymbals/CymbRide13_sv001_long.wav']);
  expect((await tool('search_local_samples', { query: 'cymbal', max_seconds: 2 })).samples).toEqual([]);
  expect(files(await tool('search_local_samples', { query: 'kick', folder: 'Fairlight IIX' }))).toEqual(['Fairlight IIX/DRUMS/BD1.WAV']);
  const s = (await tool('search_local_samples', { query: 'cowbell' })).samples[0];
  expect(s).toMatchObject({ rate: 30200, bits: 8, seconds: 0.5 });
});

test('load_sample { file } puts it in a kit slot, credited to the library; files outside the folders are refused', async ({ page }) => {
  await openLinked(page);
  const r = await tool('load_sample', { file: 'Fairlight IIX/PERCUSN1/COWBELL1.WAV', slot: 'cowbell' });
  expect(r).toMatchObject({ slot: 'cowbell', name: 'COWBELL1', rate: 24000 });
  expect((await tool('sample_credits'))[0].source).toMatchObject({ title: 'COWBELL1', author: 'Fairlight IIX', license: 'your own library' });
  expect((await tool('load_sample', { file: 'Fairlight IIX/../secret.wav', slot: 'bass' })).error).toContain('outside');
  expect((await tool('load_sample', { file: 'Somewhere/else.wav', slot: 'bass' })).error).toContain('no sample folder');
  expect((await tool('load_sample', { file: 'Fairlight IIX/DRUMS/BD1.WAV', id: 3, slot: 'bass' })).error).toContain('give one of');
});
