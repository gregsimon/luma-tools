import { test, expect, Page } from '@playwright/test';

// Save Patterns writes the 8 KB patterns RAM as it is, then a magic number (69 69 80 08), a version
// byte (1) and 3 zero bytes, and the playback controls the 8 KB doesn't hold (BPM, HH Decay, Luma-Sim
// and its knob, each voice's Pitch and Volume): the JSON's length (4 bytes, little endian) and the
// JSON. Loading such a file sets them again; a raw 8 KB file (no magic number) sets the defaults.

const saved = (page: Page) => page.evaluate(async () => {
  const files = await (window as any).storageKind('ram').files();
  return Array.from(new Uint8Array(await files['.bin'].arrayBuffer())) as number[];
});
const controls = (page: Page) => page.evaluate(() => {
  const ev = (0, eval), q = (s: string) => (document.querySelector(s) as HTMLInputElement).value;
  return {
    bpm: ev('seqBpm'), hh: ev('seqHhDecayMs'), sim: ev('seqEmuEnabled'), knob: ev('seqEmuKnob'),
    pitch: Array.from(ev('seqTuneSt')), vol: Array.from(ev('seqVol')).map((x: any) => Math.round(x * 100)),
    ui: [q('#seqBpmIn'), q('#seqHhDecayR'), q('#seqEmuEnable'), q('#seqEmuPitch'), q('.seq-pitch-sl[data-v="2"]'), q('.seq-vol-sl[data-v="5"]')],
  };
});
const setControls = (page: Page) => page.evaluate(() => {
  const w = window as any;
  w.seqSetBpm(97); w.seqSetHhDecay(640); w.seqSetEmu(false, 0.7);
  w.seqSetTune(2, -3.5); w.seqSetTune(10, 7); w.seqSetVolume(5, 40); w.seqSetVolume(0, 135);
});
const load = (page: Page, bytes: number[], name = 'Saved.bin') =>
  page.setInputFiles('#seqBinFile', { name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });

test.beforeEach(async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
});

test('Save Patterns writes the 8 KB, then the magic number and the playback controls', async ({ page }) => {
  await setControls(page);
  const bytes = await saved(page);
  const ram = await page.evaluate(() => Array.from((0, eval)('ram_dump')) as number[]);
  expect(bytes.slice(0, 8192)).toEqual(ram); // a tool that reads the first 8 KB still can
  expect(bytes.slice(8192, 8200)).toEqual([0x69, 0x69, 0x80, 0x08, 1, 0, 0, 0]);
  const n = bytes[8200] | (bytes[8201] << 8) | (bytes[8202] << 16) | (bytes[8203] << 24);
  expect(bytes.length).toBe(8204 + n);
  const json = JSON.parse(Buffer.from(bytes.slice(8204)).toString('utf8'));
  expect(json.bpm).toBe(97);
  expect(json.hhDecayMs).toBe(640);
  expect(json.lumaSim).toEqual({ on: false, knob: 0.7 });
  expect(json.voices).toHaveLength(await page.evaluate('SEQ_NV'));
  expect(json.voices[2]).toEqual({ name: await page.evaluate('SEQ_VNAME[2]'), pitch: -3.5, volume: 100 });
  expect(json.voices[5].volume).toBe(40);
  expect(json.voices[0].volume).toBe(135);
  expect(json.voices[10].pitch).toBe(7);
});

test('loading a saved file sets the playback controls again; a raw 8 KB file sets the defaults', async ({ page }) => {
  const defaults = await controls(page); // as a new page starts
  await setControls(page);
  const want = await controls(page);
  expect(want).not.toEqual(defaults);
  const bytes = await saved(page);
  const ram = bytes.slice(0, 8192);
  // back to the defaults by another way: a raw 8 KB file (no magic number)
  await load(page, ram, 'Raw.bin');
  await expect(page.locator('#seqRamName')).toHaveText('Raw');
  expect(await controls(page)).toEqual(defaults);
  expect(await page.evaluate(() => Array.from((0, eval)('ram_dump')))).toEqual(ram);
  // the saved file: as they were when it was saved
  await load(page, bytes);
  await expect(page.locator('#seqRamName')).toHaveText('Saved');
  expect(await controls(page)).toEqual(want);
  expect(await page.evaluate(() => Array.from((0, eval)('ram_dump')))).toEqual(ram);
  await expect(page.locator('#seqStatus')).toContainText('Loaded Saved.bin');
});

test('settings it can\'t read, missing or added: the patterns still load, the rest at their defaults', async ({ page }) => {
  const defaults = await controls(page);
  const bytes = await saved(page), ram = bytes.slice(0, 8192);
  const file = (json: string) => {
    const j = Array.from(Buffer.from(json, 'utf8'));
    return [...ram, 0x69, 0x69, 0x80, 0x08, 1, 0, 0, 0, j.length & 255, (j.length >> 8) & 255, 0, 0, ...j];
  };
  // broken JSON: the patterns load, the controls are the defaults
  await setControls(page);
  await load(page, file('{"bpm": 9'), 'Broken.bin');
  await expect(page.locator('#seqRamName')).toHaveText('Broken');
  expect(await controls(page)).toEqual(defaults);
  expect(await page.evaluate(() => Array.from((0, eval)('ram_dump')))).toEqual(ram);
  // only BPM, plus a setting from a later version: BPM is set, the rest are the defaults
  await setControls(page);
  await load(page, file('{"bpm": 133, "swingFeel": 3}'), 'Partial.bin');
  await expect(page.locator('#seqRamName')).toHaveText('Partial');
  expect({ ...(await controls(page)), ui: null }).toEqual({ ...defaults, bpm: 133, ui: null });
  // a voice by name; values out of range are held to the slider's
  const v = await page.evaluate('SEQ_VNAME[4]');
  await load(page, file(JSON.stringify({ voices: [{ name: v, pitch: 99, volume: 400 }] })), 'Named.bin');
  await expect(page.locator('#seqRamName')).toHaveText('Named');
  const c = await controls(page);
  expect(c.pitch[4]).toBe(24);
  expect(c.vol[4]).toBe(150);
  expect(c.pitch[0]).toBe(0);
});

test('a saved file a little over 8 KB is offered as patterns in the Load dialog and the Librarian', async ({ page }) => {
  const bytes = await saved(page);
  const kinds = await page.evaluate(n => (window as any).fileLoadKinds('Saved.bin', n), bytes.length);
  expect(kinds).toContain('ram');
  expect(await page.evaluate(() => (window as any).fileLoadKinds('Big.bin', 8192 + 40000))).not.toContain('ram');
});

test('a file over 8 KB with no magic number at 8 KB isn\'t taken for a patterns file', async ({ page }) => {
  const ram = (await saved(page)).slice(0, 8192);
  await load(page, [...ram, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'Other.bin');
  await expect(page.locator('#seqStatus')).toContainText('Expected an 8 KB patterns file');
  await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
});
