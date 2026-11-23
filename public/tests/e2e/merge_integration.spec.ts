import { test, expect } from '@playwright/test';

// Where Joe's features meet the Luma-1 hardware fixes (merge of drive-browser, 2026-11-22):
// the hi-hat previews loop what the Luma-1 loops, Drum Synth loops have lengths the Luma-1 can
// loop, Autopilot never puts two pitches or two levels of one voice on one tick, a bank zip can
// carry the patterns, and a refused edit leaves no Undo step.

const ev = (page, js: string) => page.evaluate((js) => (0, eval)(js), js);

test.beforeEach(async ({ page }) => {
  await page.goto('/luma1/');
});

test('the hi-hat previews loop the Luma-1 size class, with silence after a shorter sample', async ({ page }) => {
  const r = await ev(page, `[2048, 3000, 4096, 8192, 10240, 31744, 32768].map(n => hhHardwareLoopBytes(new Uint8Array(n).fill(9)).length)`);
  expect(r).toEqual([2048, 4096, 4096, 8192, 32768, 32768, 32768]);
  const tail = await ev(page, `(() => { const b = hhHardwareLoopBytes(new Uint8Array(10240).fill(9)); return [b[10239], b[10240], b[32767]]; })()`);
  expect(tail).toEqual([9, 0, 0]);   // the sound, then silence (0x00 in luma.tools' u-law)
});

test('Drum Synth hi-hat loops are 4k, 8k or 32k; one shots keep their length', async ({ page }) => {
  const r = await ev(page, `['2k','4k','8k','16k','32k'].map(l => dsLength({ type: DS_TYPES[1], length: l }))`);
  expect(r).toEqual(['4k', '4k', '8k', '32k', '32k']);
  expect(await ev(page, `dsLength({ type: DS_TYPES[0], length: '16k' })`)).toBe('16k');
  expect(await ev(page, `DS_PRESETS['LM-1 Hihat'].length`)).toBe('32k');
});

test('Autopilot never puts two pitches, or two levels of one voice, on one tick', async ({ page }) => {
  await page.click('#pattern_editor_tab_button');
  const r = await ev(page, `(() => {
    apConfirmed = true; let worst = 0, runs = 0;
    const styles = document.getElementById('seqApStyle').options.length;
    for (let st = 0; st < styles; st++) for (const [rat, nud, sh] of [[100, 100, 70], [60, 80, 62], [25, 30, 50]]) {
      document.getElementById('seqApStyle').value = String(st);
      apRatchet = rat; apNudge = nud; apAutoShuffle = false; apShuffle = sh;
      apGenerate(); for (let k = 0; k < 6; k++) apMore(); apLucky(); apApplyShuffle();
      worst = Math.max(worst, seqPitchClashTicks().length); runs++;
    }
    return { worst, runs };
  })()`);
  expect(r.runs).toBeGreaterThan(30);
  expect(r.worst).toBe(0);
});

test('Save Bank offers a zip with or without the patterns, and the patterns go next to BANKNAME.TXT', async ({ page }) => {
  const labels = await ev(page, `storageKind('bank').formats.map(f => f.label)`);
  expect(labels).toEqual(['Bank zip with patterns (.zip)', 'Bank zip, samples only (.zip)', 'ROM image (.bin)']);
  const r = await ev(page, `(async () => {
    ram_dump = Uint8Array.from(atob(window.LUMA_DEFAULT_RAM.base64), c => c.charCodeAt(0)); ram_file_name = 'set_ram.bin';
    const list = async p => Object.keys((await JSZip.loadAsync(await bankZipBlob('Kit', { patterns: p }))).files).filter(n => !n.includes('/')).sort();
    return [await list(true), await list(false)];
  })()`);
  expect(r).toEqual([['BANKNAME.TXT', 'set_ram.bin'], ['BANKNAME.TXT']]);
});

test('a refused edit leaves no Undo step behind', async ({ page }) => {
  await page.click('#pattern_editor_tab_button');
  const r = await ev(page, `(() => {
    seqSetStepCount(16);
    for (let v = 0; v < SEQ_NV; v++) for (let s = 0; s < 32; s++) { seqSteps[v][s] = 0; seqShifts[v][s] = 0; seqRatchet[v][s] = 1; }
    seqRowShuffle = seqRowShuffle.map(() => ({ res: 16, pct: 50 })); seqBuildGrid();
    seqSteps[6][4] = 2; seqSteps[7][5] = 2; seqShifts[7][5] = -5; seqBuildGrid();   // tom high 48, tom low 55
    const before = seqUndoStack.length;
    seqSetRatchet(6, 4, 12);                                                       // would hit 55: refused
    const afterRefused = seqUndoStack.length, k = seqRatchet[6][4];
    seqSetRatchet(6, 4, 2);                                                        // 48, 54: fine
    return { before, afterRefused, k, afterOk: seqUndoStack.length, k2: seqRatchet[6][4] };
  })()`);
  expect(r.afterRefused).toBe(r.before);
  expect(r.k).toBe(1);
  expect(r.afterOk).toBe(r.before + 1);
  expect(r.k2).toBe(2);
});
