import { test, expect } from '@playwright/test';

// Sample SysEx as the Luma-1 firmware receives it (joebritt/luma1 TeensyCode/Luma1, LM_MIDI.ino and
// LM_Voices.ino). The receiver is ported below; the tests check what the Luma-1 would end up with.
//  - the receiver adds 1 to the byte count at F7, and takes length = count - 32
//  - a length above 32768 hangs set_voice() (its padding loop uses != 32768)
//  - if the stored byte count is a multiple of 7, F7 is taken as a high-bits byte and the message never ends
//  - TOM and CONGA hold 16 KB each; the other voices 32 KB

const FIRMWARE = `
window.__fw = (msgs) => {
  let state = 'INIT', idx = 0, b7s = 0; const buf = new Uint8Array(65536 + 32), got = [];
  for (const m of msgs) for (const b of m) {
    switch (state) {
      case 'INIT': idx = 0;
      case 'F0': state = (b === 0xF0) ? 'MFR' : 'F0'; break;
      case 'MFR': state = (b === 0x69) ? 'B7S' : 'F0'; break;
      case 'B7S': b7s = b; state = 1; break;
      default:
        if (b === 0xF7) { idx++; got.push({ cmd: buf[0], drum: buf[26], len: idx - 32, data: Array.from(buf.slice(32, idx - 1)) }); state = 'INIT'; break; }
        b7s = (b7s << 1) & 0xFF; buf[idx++] = b | (b7s & 0x80);
        state = state === 7 ? 'B7S' : state + 1;
    }
  }
  return { got, unfinished: !(state === 'INIT' || state === 'F0') };
};`;

test.describe('Sample SysEx to the Luma-1', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/luma1/');
    await page.evaluate(FIRMWARE);
    await page.evaluate(() => { (window as any).__lumaNoAlerts = true; });
  });

  // Fill slots with sizes (bytes), write the bank, and run the bytes through the firmware receiver
  const writeBank = (page, sizes: number[], bankSel = '255') => page.evaluate(([sizes, bankSel]) => (window as any).eval(`(() => {
    const sizes = ${JSON.stringify(sizes)};
    for (let s = 0; s < 10; s++) {
      const d = new Uint8Array(sizes[s]); for (let i = 0; i < d.length; i++) d[i] = (i * 7 + s) & 0xff;
      bank[s].sampleData = fitToSlot(s, d); bank[s].sampleLength = bank[s].sampleData.length; bank[s].name = 's' + s;
    }
    const sent = []; midiOut = { send: m => sent.push(Array.from(m)) };
    document.getElementById('bankId2').value = '${bankSel}';
    const warnings = writeBankToDevice();
    const r = __fw(sent), samples = r.got.filter(g => g.cmd === 1);
    return { unfinished: r.unfinished, warnings, slots: samples.map(g => ({ drum: g.drum, len: g.len, n: bank[g.drum].sampleLength,
      dataOk: g.data.every((v, i) => v === (i < bank[g.drum].sampleLength ? bank[g.drum].sampleData[i] : 0)) })) };
  })()`), [sizes, bankSel] as const);

  test('a full bank (32 KB, TOM/CONGA 16 KB) never reaches the firmware above 32768 bytes', async ({ page }) => {
    const r = await writeBank(page, [32768, 32768, 32768, 32768, 32768, 32768, 16384, 16384, 32768, 32768]);
    expect(r.unfinished).toBe(false);
    expect(r.slots).toHaveLength(10);
    for (const s of r.slots) {
      expect(s.len).toBeLessThanOrEqual(s.drum === 6 || s.drum === 7 ? 16384 : 32768);
      expect(s.len).toBeGreaterThanOrEqual(s.n - 1);
      expect(s.dataOk).toBe(true);
    }
    expect(r.slots.find(s => s.drum === 2)!.len).toBe(32768);   // a 32 KB hi-hat loop arrives as exactly 32 KB
  });

  test('samples that used to merge (5 KB, 12 KB, 9 KB) each arrive on their own', async ({ page }) => {
    const r = await writeBank(page, [5120, 12288, 9216, 2048, 4096, 8192, 6144, 3072, 16384, 10240]);
    expect(r.unfinished).toBe(false);
    expect(r.slots.map(s => s.drum).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const s of r.slots) { expect(Math.abs(s.len - s.n)).toBeLessThanOrEqual(1); expect(s.dataOk).toBe(true); }
  });

  test('every length from 2 KB to 32 KB in 1 KB steps arrives intact', async ({ page }) => {
    const bad = await page.evaluate(() => (window as any).eval(`(() => {
      const bad = [];
      for (let n = 2048; n <= 32768; n += 1024) for (const slot of [0, 2, 6]) {
        const d = new Uint8Array(n).fill(0x55), sent = [];
        bank[slot].sampleData = fitToSlot(slot, d); bank[slot].sampleLength = bank[slot].sampleData.length; bank[slot].name = 'x';
        midiOut = { send: m => sent.push(Array.from(m)) };
        writeSampleToDeviceSlotBank(slot, 255);
        const r = __fw(sent), g = r.got[0], lim = slot === 6 ? 16384 : 32768, have = bank[slot].sampleLength;
        if (r.unfinished || !g || g.len > lim || Math.abs(g.len - have) > 1) bad.push({ n, slot, len: g && g.len, unfinished: r.unfinished });
      }
      return bad;
    })()`));
    expect(bad).toEqual([]);
  });

  test('TOM and CONGA are trimmed to 16 KB, other slots to 32 KB, when a sample is put in the slot', async ({ page }) => {
    const r = await page.evaluate(() => (window as any).eval(`[
      fitToSlot(DRUM_TOM, new Uint8Array(32768)).length, fitToSlot(DRUM_CONGA, new Uint8Array(20000)).length,
      fitToSlot(DRUM_CABASA, new Uint8Array(40000)).length, fitToSlot(DRUM_HIHAT, new Uint8Array(32768)).length,
      fitToSlot(DRUM_BASS, new Uint8Array(1000)).length ]`));
    expect(r).toEqual([16384, 16384, 32768, 32768, 2048]);
  });

  test('a hi-hat that is not a 4/8/32 KB loop gets a warning', async ({ page }) => {
    const r = await writeBank(page, [4096, 4096, 15360, 4096, 4096, 4096, 4096, 4096, 4096, 4096]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain('HIHAT');
    const ok = await writeBank(page, [4096, 4096, 8192, 4096, 4096, 4096, 4096, 4096, 4096, 4096]);
    expect(ok.warnings).toHaveLength(0);
  });
});
