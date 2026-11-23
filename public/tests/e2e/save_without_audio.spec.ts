import { test, expect } from '@playwright/test';

// Saving makes WAVs from the bank's sounds. That needs no audio started: a bank loaded and saved
// before anything has played used to fail ("Cannot read properties of undefined (reading
// 'createBuffer')"), leaving the empty file the browser makes when the name is picked.

test.beforeEach(async ({ page }) => {
  await page.goto('/luma1/');
  // sounds in two slots, put there without playing anything
  await page.evaluate(() => {
    const bank = (0, eval)('bank');
    for (const [slot, n] of [[0, 3000], [4, 1200]]) {
      const d = new Uint8Array(n);
      for (let i = 0; i < n; i++) d[i] = (i * 13) & 0xff || 1;
      bank[slot].sampleData = d; bank[slot].sampleLength = n; bank[slot].name = 'Sound' + slot;
    }
  });
  expect(await page.evaluate('typeof actx === "undefined" || !actx')).toBe(true); // nothing has played
});

test('Save Bank makes the zip, its WAVs too, before any audio has started', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const w = window as any;
    const blob = (await w.storageKind('bank').files({ extensions: ['.zip'] }, 'Kit'))['.zip'];
    const zip = await w.JSZip.loadAsync(await blob.arrayBuffer());
    const names = Object.keys(zip.files).filter(n => !zip.files[n].dir).sort();
    const wav = await zip.file(names.find(n => n.endsWith('.wav'))!).async('uint8array');
    return { names, riff: String.fromCharCode(...wav.slice(0, 4)), wavBytes: wav.length };
  });
  expect(r.names.filter((n: string) => n.endsWith('.wav'))).toHaveLength(2);
  expect(r.names.filter((n: string) => n.endsWith('.bin'))).toHaveLength(2);
  expect(r.riff).toBe('RIFF');
  expect(r.wavBytes).toBeGreaterThan(44);
});

test('a save that fails takes away the empty file the browser made', async ({ page }) => {
  const r = await page.evaluate(async () => {
    const w = window as any, log: string[] = [];
    const handle = {
      name: 'Kit.zip',
      createWritable: async () => ({ write: async () => log.push('write'), close: async () => log.push('close'), abort: async () => log.push('abort') }),
      remove: async () => log.push('remove'),
    };
    w.showSaveFilePicker = async () => handle;
    let error = '';
    try { await w.saveToDisk('Kit', ['.zip'], async () => { throw new Error('no zip'); }); }
    catch (e) { error = String(e); }
    return { log, error };
  });
  expect(r.error).toContain('no zip');
  expect(r.log).toEqual(['remove']);
});
