import { test, expect } from '@playwright/test';

// Pattern Editor ↔ LM-1 pattern RAM format, as the Luma-1 ROM (v1.31) reads it:
// - every event is 2 bytes, or 3 when both flag bits are set; a rest is delta|0x40, 00 (player 8D48)
// - hi-hat bits in D: 1 soft, 2 loud closed, 3 open (key table 924F, encoder 9295)
// - chain playback starts at byte 1; byte 0 is a header (8BDA); links of 100+ play pattern 00
// - pattern memory is A468–BFFF; the heap end pointer may reach C000 but not pass it (8386)

const TABLE = 0x7e, CHAIN = 0x148;

test.describe('Pattern Editor RAM format', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/luma1/');
    await page.click('#pattern_editor_tab_button');
    // the default bank is loaded on start
    await page.waitForFunction(() => (window as any).eval('typeof seqCurrentRam!=="undefined" && seqCurrentRam !== null'));
  });

  // Encode a grid in the page: hits = [[voice, step, value, shift?, ratchet?], ...]
  const encode = (page, ns: number, hits: number[][]) => page.evaluate(([ns, hits]) => {
    const w = window as any;
    return w.eval(`(() => {
      seqNS = ${ns}; seqLenAdjust = 0; seqExtraE = new Map();
      seqSteps = Array.from({length:SEQ_NV}, () => new Array(32).fill(0));
      seqShifts = Array.from({length:SEQ_NV}, () => new Int8Array(32));
      seqRatchet = Array.from({length:SEQ_NV}, () => new Uint8Array(32).fill(1));
      seqRowShuffle = Array.from({length:SEQ_NV}, () => ({res:16, pct:50}));
      for (const [v,s,val,sh,r] of ${JSON.stringify(hits)}) { seqSteps[v][s]=val; seqShifts[v][s]=sh||0; seqRatchet[v][s]=r||1; }
      return Array.from(seqGetPatternBytes());
    })()`);
  }, [ns, hits] as const);

  test('rests are 2-byte events, never 1 byte', async ({ page }) => {
    // one kick, then silence: 384 ticks = the kick's event (64) + five 64-tick rests
    const bytes = await encode(page, 32, [[0, 0, 2]]);
    expect(bytes).toEqual([0xbf, 0x02, 0x7f, 0, 0x7f, 0, 0x7f, 0, 0x7f, 0, 0x7f, 0]);
    // an empty pattern is one rest per 64 ticks, each 2 bytes
    expect(await encode(page, 16, [])).toEqual([0x7f, 0, 0x7f, 0, 0x7f, 0]);
    // walk the events the way the ROM does: length must add up to 32 steps
    const ticks = await page.evaluate((b) => (window as any).seqPatternTicks(Uint8Array.from(b)), bytes);
    expect(ticks).toBe(384);
  });

  test('hi-hat codes: soft 1, loud 2, open 3', async ({ page }) => {
    const soft = await encode(page, 16, [[2, 0, 1]]);
    const loud = await encode(page, 16, [[2, 0, 2]]);
    const open = await encode(page, 16, [[2, 0, 3]]);
    expect(soft.slice(0, 2)).toEqual([0xbf, 0x20]);
    expect(loud.slice(0, 2)).toEqual([0xbf, 0x40]);
    expect(open.slice(0, 2)).toEqual([0xbf, 0x60]);
    // and they decode back to the same grid values
    const back = await page.evaluate((b) => (window as any).seqDecodePatternBytes(Uint8Array.from(b)).grid[2][0], loud);
    expect(back).toBe(2);
  });

  test('both flags give a 3-byte event (E before D)', async ({ page }) => {
    const bytes = await encode(page, 16, [[0, 0, 2], [3, 0, 2]]);   // bass loud + claps
    expect(bytes.slice(0, 3)).toEqual([0xff, 0x40, 0x02]);
  });

  test('decodes with the ROM stride: a flag-less event skips its second byte', async ({ page }) => {
    // 0B 02: flag-less, 12 ticks, its 02 is skipped (not read as a bass hit); then bass at tick 12; 16 steps in all
    const g = await page.evaluate(() => (window as any).seqDecodePatternBytes(Uint8Array.of(0x0b, 0x02, 0xbf, 0x02, 0x7f, 0x00, 0x73, 0x00)));
    expect(g.grid[0][0]).toBe(0);
    expect(g.grid[0][1]).toBe(2);
    expect(g.numSteps).toBe(16);
  });

  test('pattern info (hover tips, the empty check before overwriting) reads events as the ROM does', async ({ page }) => {
    // 0B 02 is a flag-less event: 12 ticks, and its 02 is skipped (not a bass hit); then a bass hit.
    // Read 1 byte at a time, the 02 would be taken as an event and the bass as a byte of it.
    const r = await page.evaluate(() => (window as any).eval(`[
      seqPatternInfo(Uint8Array.of(0x0b, 0x02, 0xbf, 0x02, 0x7f, 0x00, 0x73, 0x00)),
      seqPatternInfo(Uint8Array.of(0x0b, 0xff, 0x7f, 0x00, 0x7f, 0x00, 0x7f, 0x00))]`));
    expect(r[0].voices).toEqual([0]);
    expect(r[0].steps).toBe(16);
    expect(r[1].empty).toBe(true);     // the skipped ff isn't a hit
  });

  test('a burst crossing the end and every offset round-trip in timing', async ({ page }) => {
    const bytes = await encode(page, 16, [[1, 0, 2, -5], [1, 8, 1, 5], [5, 4, 2, 0, 12], [2, 15, 3, 3]]);
    const again = await page.evaluate((b) => (window as any).eval(`(() => {
      const g = seqDecodePatternBytes(Uint8Array.from(${JSON.stringify(b)}));
      seqSteps=g.grid; seqShifts=g.shifts; seqRatchet=g.ratchet; seqRowShuffle=g.shuffle; seqExtraE=g.extraE; seqNS=g.numSteps; seqLenAdjust=g.lenAdjust;
      return Array.from(seqGetPatternBytes());
    })()`), bytes);
    expect(again).toEqual(bytes);
  });

  test('chains start at byte 1; out-of-range links play pattern 00', async ({ page }) => {
    const links = await page.evaluate(([CHAIN]) => {
      const w = window as any, mk = (b: number[]) => { const r = new Uint8Array(w.eval('seqCurrentRam')); r.fill(0, CHAIN, CHAIN + 800); r.set(b, CHAIN); return r; };
      return {
        normal: w.seqGetChainLinks(mk([0x52, 3, 4, 0xab]), 1),
        empty: w.seqGetChainLinks(mk([0xab, 0, 0xab]), 1),
        big: w.seqGetChainLinks(mk([0x52, 5, 150, 0xab]), 1),
        full: w.seqGetChainLinks(mk([0x52, ...Array.from({ length: 99 }, (_, i) => i)]), 1).length,
      };
    }, [CHAIN]);
    expect(links.normal).toEqual([3, 4]);
    expect(links.empty).toEqual([0]);   // AB 00 AB: the Luma-1 plays pattern 00 (byte 0 is never read)
    expect(links.big).toEqual([5, 0]);
    expect(links.full).toBe(99);
    // the factory bank's chain 1 is 52 00 01 02 …: first link is pattern 00, not 82
    const first = await page.evaluate(() => (window as any).eval('seqGetChainLinks(seqCurrentRam, 1)[0]'));
    expect(first).toBe(0);
  });

  test('Write to Slot refuses a pattern that would pass the end of pattern memory', async ({ page }) => {
    const r = await page.evaluate(([TABLE]) => {
      const w = window as any, r16 = (r: Uint8Array, o: number) => r[o] | r[o + 1] << 8;
      let ram = new Uint8Array(w.eval('seqCurrentRam'));
      const room = 0xc000 - r16(ram, TABLE + 200);
      const fill = Uint8Array.from({ length: room }, (_, i) => (i % 2 ? 0 : 0x7f));
      ram = w.seqInsertPattern(ram, 99, fill);                  // exactly full: allowed
      const full = r16(ram, TABLE + 200).toString(16);
      let refused = '';
      try { w.seqInsertPattern(ram, 98, Uint8Array.of(0x7f, 0)); } catch (e: any) { refused = e.message; }
      return { full, refused };
    }, [TABLE]);
    expect(r.full).toBe('c000');
    expect(r.refused).toContain('not enough pattern memory');
  });

  test('the factory bank decodes to the lengths the ROM plays', async ({ page }) => {
    // lengths in ticks measured by running the v1.31 ROM player on the bundled bank
    const got = await page.evaluate(() => (window as any).eval(
      'seqAnalyzeRam(seqCurrentRam).filter(s => s.hasData).map(s => seqPatternTicks(s.bytes))'));
    expect(got).toEqual([384, 384, 384, 384, 384, 448, 384, 384, 384, 384, 384, 384, 384, 859, 384, 384, 384, 384, 384, 384, 384, 480, 288, 288, 336, 384]);
  });

  // ── tom / conga pitches and level clashes (one pitch and one level per tick on the Luma-1) ──
  const clear = (page, ns = 16) => page.evaluate((ns) => (window as any).eval(`
    seqSetStepCount(${ns}); seqLenAdjust = 0;
    for (let v = 0; v < SEQ_NV; v++) for (let s = 0; s < 32; s++) { seqSteps[v][s] = 0; seqShifts[v][s] = 0; seqRatchet[v][s] = 1; }
    seqRowShuffle = seqRowShuffle.map(() => ({res:16, pct:50})); seqBuildGrid();`), ns);
  const ev = (page, js: string) => page.evaluate((js) => (window as any).eval(js), js);
  const status = (page) => page.locator('#seqStatus').textContent();

  test('tom high and low cannot share a step: clicking one pitch replaces the other', async ({ page }) => {
    await clear(page);
    await page.locator('#seqc_6_4').dispatchEvent('pointerdown', { button: 0, buttons: 1 });
    await page.locator('#seqc_7_4').dispatchEvent('pointerdown', { button: 0, buttons: 1 });
    expect(await ev(page, '[seqSteps[6][4], seqSteps[7][4]]')).toEqual([0, 2]);
    await page.locator('#seqc_8_2').dispatchEvent('pointerdown', { button: 0, buttons: 1 });
    await page.locator('#seqc_9_2').dispatchEvent('pointerdown', { button: 0, buttons: 1 });
    expect(await ev(page, '[seqSteps[8][2], seqSteps[9][2]]')).toEqual([0, 2]);
  });

  test('an edit that puts tom high and low on one tick is refused', async ({ page }) => {
    await clear(page);
    // high on step 5 (ticks 48), low on step 6 at -5 (tick 55): a x12 ratchet on the high would hit 55
    await ev(page, 'seqSteps[6][4]=2; seqSteps[7][5]=2; seqShifts[7][5]=-5; seqBuildGrid(); seqSetRatchet(6,4,12)');
    expect(await ev(page, 'seqRatchet[6][4]')).toBe(1);
    expect(await status(page)).toContain('tom high and low would play on the same tick');
    // shuffle: conga high step 3 with 8·70% (+10 → tick 34) against conga low step 4 at -2 (tick 34)
    await clear(page);
    await ev(page, 'seqSteps[8][2]=2; seqSteps[9][3]=2; seqShifts[9][3]=-2; seqBuildGrid();');
    await page.locator('.seq-shuf-sel[data-v="8"]').selectOption('8:70');
    expect(await ev(page, 'seqRowShuffle[8].pct')).toBe(50);
    await expect(page.locator('.seq-shuf-sel[data-v="8"]')).toHaveValue('16:50');
    expect(await ev(page, 'seqPitchClashTicks().length')).toBe(0);
  });

  test('two levels of one voice on one tick are refused', async ({ page }) => {
    await clear(page);
    // tamb soft on step 4 at +2 (x6 → 38..48) and loud on step 5 (48)
    await ev(page, 'seqSteps[5][3]=1; seqShifts[5][3]=2; seqSteps[5][4]=2; seqBuildGrid(); seqSetRatchet(5,3,6)');
    expect(await ev(page, 'seqRatchet[5][3]')).toBe(1);
    expect(await status(page)).toContain('different levels would play on the same tick');
  });

  test('dense rows reload exactly: lone shuffled hit, burst wrapping past the end, shared ticks', async ({ page }) => {
    const roundTrip = (setup: string, ns: number) => ev(page, `(() => {
      seqSetStepCount(${ns}); seqLenAdjust = 0;
      for (let v = 0; v < SEQ_NV; v++) for (let s = 0; s < 32; s++) { seqSteps[v][s] = 0; seqShifts[v][s] = 0; seqRatchet[v][s] = 1; }
      seqRowShuffle = seqRowShuffle.map(() => ({res:16, pct:50}));
      ${setup}
      const hits = () => { const m = {}; for (let v = 0; v < SEQ_NV; v++) for (let s = 0; s < seqNS; s++) if (seqSteps[v][s])
        for (const t of seqHitTimes(v, s)) { const a = ((s*12 + t) % (seqNS*12) + seqNS*12) % (seqNS*12); m[a + ':' + v] = seqSteps[v][s]; } return JSON.stringify(Object.keys(m).sort().map(k => k + '=' + m[k])); };
      const before = hits(), g = seqDecodePatternBytes(seqGetPatternBytes());
      seqSteps = g.grid; seqShifts = g.shifts; seqRatchet = g.ratchet; seqRowShuffle = g.shuffle; seqNS = g.numSteps; seqLenAdjust = g.lenAdjust;
      return { same: hits() === before, inexact: g.inexact };
    })()`);
    // a 2-step row with one shuffled conga hit
    expect(await roundTrip('seqRowShuffle[9]={res:16,pct:70}; seqSteps[9][0]=2; seqShifts[9][0]=2; seqSteps[9][1]=2; seqShifts[9][1]=3;', 2)).toEqual({ same: true, inexact: 0 });
    // a hi-hat x2 burst at -5 on step 1: its first hit wraps to the end of the pattern
    expect(await roundTrip('seqSteps[2][0]=2; seqShifts[2][0]=-5; seqRatchet[2][0]=2; seqSteps[2][1]=2; seqShifts[2][1]=-5;', 5)).toEqual({ same: true, inexact: 0 });
    // rim x3 on both steps of a shuffled 2-step pattern: two hits share tick 0
    expect(await roundTrip('seqRowShuffle[11]={res:16,pct:66}; seqSteps[11][0]=2; seqRatchet[11][0]=3; seqSteps[11][1]=2; seqRatchet[11][1]=3;', 2)).toEqual({ same: true, inexact: 0 });
  });

  test('a pattern the grid cannot show says so when loaded', async ({ page }) => {
    // bass on ticks 0 and 1 of a 16-step pattern: two hits within one step
    await ev(page, `seqCurrentRam = seqInsertPattern(new Uint8Array(seqCurrentRam), 42, Uint8Array.of(0x80,0x02, 0xBE,0x02, 0x7F,0x00, 0x7F,0x00)); seqLoadSlotIntoEditor(seqCurrentRam, 42);`);
    expect(await status(page)).toContain("can't be shown exactly on the grid");
  });
});
