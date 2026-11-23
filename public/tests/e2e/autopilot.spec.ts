import { test, expect, Page } from '@playwright/test';

// Autopilot generates patterns in a style; its sliders reshape them; Undo / Redo step back and forth

const hits = (page: Page) =>
  page.evaluate('seqSteps.reduce((n, row) => n + row.filter(v => v !== SEQ_OFF).length, 0)') as Promise<number>;
const grid = (page: Page) => page.evaluate('JSON.stringify([seqSteps, seqShifts.map(r => [...r]), seqRatchet.map(r => [...r])])');

test.beforeEach(async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
});

test('asks before the first Generate only, and Undo brings the old pattern back', async ({ page }) => {
  const before = await grid(page);
  await expect(page.locator('#seqUndoBtn')).toBeDisabled();
  let asked = 0;
  page.once('dialog', d => { asked++; d.dismiss(); });
  await page.click('#seqApGenBtn');
  expect(asked).toBe(1);
  expect(await grid(page)).toBe(before);

  page.once('dialog', d => { asked++; d.accept(); });
  await page.click('#seqApGenBtn');
  expect(asked).toBe(2);
  const first = await grid(page);
  expect(first).not.toBe(before);
  await expect(page.locator('#seqStatus')).toHaveText(/^Autopilot: Rock/);

  page.on('dialog', d => { asked++; d.accept(); });
  await page.click('#seqApGenBtn');
  expect(asked).toBe(2);

  await page.click('#seqUndoBtn');
  expect(await grid(page)).toBe(first);
  await page.click('#seqUndoBtn');
  expect(await grid(page)).toBe(before);
  await expect(page.locator('#seqUndoBtn')).toBeDisabled();
  await page.click('#seqRedoBtn');
  expect(await grid(page)).toBe(first);
});

test('every style, built up with More, fills only the selected length, and plays the same when read back', async ({ page }) => {
  const results = await page.evaluate(() => {
    // A fixed seed, so the same 255 patterns are checked every run
    let seed = 1;
    Math.random = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    apConfirmed = true;
    const out: string[] = [];
    const sel = document.getElementById('seqApStyle') as HTMLSelectElement;
    for (const n of [16, 12, 32]) {
      seqSetStepCount(n);
      for (let i = 0; i < AP_STYLES.length; i++) for (let k = 0; k < 5; k++) {
        sel.value = String(i);
        apGenerate();
        // Up to the style's whole pattern, and two presses past it
        for (let p = 0; p < 30 && apGen.order.filter(apIsOn).length < apGen.styleHits; p++) apMore();
        apMore(); apMore();
        let inside = 0, outside = 0;
        for (let v = 0; v < SEQ_NV; v++) for (let s = 0; s < 32; s++)
          if (seqSteps[v][s] !== SEQ_OFF) s < n ? inside++ : outside++;
        if (!inside || outside) out.push(`${AP_STYLES[i].name} ${n}: ${inside} in, ${outside} out`);
        // Every hit has a tick of its own (an instrument can't play twice at once)
        for (let v = 0; v < SEQ_NV; v++) {
          const ticks: number[] = [];
          for (let s = 0; s < n; s++) if (seqSteps[v][s]) seqHitTimes(v, s).forEach(t => ticks.push(s * 12 + t));
          if (new Set(ticks).size !== ticks.length) out.push(`${AP_STYLES[i].name} ${n}: ${SEQ_VNAME[v]} hits collide`);
        }
        // Read back, it plays the same: decoding and encoding again gives the same bytes
        const bytes = seqGetPatternBytes(), d = seqDecodePatternBytes(bytes);
        const keep = seqSnapshot();
        for (let v = 0; v < SEQ_NV; v++) for (let s = 0; s < 32; s++) {
          seqSteps[v][s] = d.grid[v][s]; seqShifts[v][s] = d.shifts?.[v]?.[s] || 0; seqRatchet[v][s] = d.ratchet?.[v]?.[s] || 1;
        }
        seqRowShuffle = d.shuffle.map((x: any) => ({ ...x }));
        seqLenAdjust = d.lenAdjust;
        const again = seqGetPatternBytes();
        if (again.length !== bytes.length || again.some((b: number, j: number) => b !== bytes[j]))
          out.push(`${AP_STYLES[i].name} ${n}: plays differently when read back`);
        seqRestore(keep);
      }
    }
    return out;
  });
  expect(results).toEqual([]);
  // French House and Sleng Teng are among the styles
  await expect(page.locator('#seqApStyle option', { hasText: 'French House' })).toHaveCount(1);
  await expect(page.locator('#seqApStyle option', { hasText: 'Sleng Teng' })).toHaveCount(1);
});

test('sliders reshape the same pattern, each drag one undo step', async ({ page }) => {
  page.on('dialog', d => d.accept());
  await page.selectOption('#seqApStyle', { label: 'Funk' });
  await page.click('#seqApGenBtn');
  const steps = await page.evaluate('JSON.stringify(seqSteps)');
  const set = (id: string, v: number) => page.evaluate(([id, v]) => {
    const sl = document.getElementById(id as string) as HTMLInputElement;
    sl.value = String(v);
    sl.dispatchEvent(new Event('input', { bubbles: true }));
    sl.dispatchEvent(new Event('change', { bubbles: true }));
  }, [id, v]);

  await set('seqApRatchet', 0);
  expect(await page.evaluate('seqRatchet.every(r => r.every(k => k === 1))')).toBe(true);
  await set('seqApRatchet', 100);
  expect(await page.evaluate('seqRatchet.some(r => r.some(k => k > 1))')).toBe(true);
  await set('seqApNudge', 0);
  expect(await page.evaluate('seqShifts.every(r => r.every(t => t === 0))')).toBe(true);
  await set('seqApShuffle', 62);
  expect(await page.evaluate('seqRowShuffle.every(x => x.pct === 62)')).toBe(true);
  await expect(page.locator('#seqApShuffleLbl')).toHaveText('16 · 62%');
  // The hits themselves never change
  expect(await page.evaluate('JSON.stringify(seqSteps)')).toBe(steps);

  await page.click('#seqUndoBtn');
  expect(await page.evaluate('seqRowShuffle.every(x => x.pct === 62)')).toBe(false);
  await expect(page.locator('#seqApShuffle')).not.toHaveValue('62');
  await page.click('#seqUndoBtn');
  expect(await page.evaluate('seqShifts.every(r => r.every(t => t === 0))')).toBe(false);
  await expect(page.locator('#seqApNudge')).toHaveValue('30');
});

test('Auto Shuffle picks the style\'s shuffle; off, the slider stays', async ({ page }) => {
  page.on('dialog', d => d.accept());
  await page.selectOption('#seqApStyle', { label: 'Shuffle / Blues' });
  await expect(page.locator('#seqApAutoShuf')).toHaveValue('Auto Shuffle On');
  await page.click('#seqApGenBtn');
  expect(await page.evaluate('seqRowShuffle.every(x => x.res === 8 && x.pct >= 66)')).toBe(true);

  await page.click('#seqApAutoShuf');
  await expect(page.locator('#seqApAutoShuf')).toHaveValue('Auto Shuffle Off');
  await page.evaluate(() => { const sl = document.getElementById('seqApShuffle') as HTMLInputElement;
    sl.value = '54'; sl.dispatchEvent(new Event('input')); sl.dispatchEvent(new Event('change')); });
  await page.selectOption('#seqApStyle', { label: 'Go-Go' });
  await page.click('#seqApGenBtn');
  expect(await page.evaluate('seqRowShuffle.every(x => x.pct === 54)')).toBe(true);
});

test('⌘Z and ⇧⌘Z undo and redo a step edit', async ({ page }) => {
  const before = await grid(page);
  await page.locator('#seqc_3_1').click();
  const after = await grid(page);
  expect(after).not.toBe(before);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await grid(page)).toBe(before);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  expect(await grid(page)).toBe(after);
});

test('Auto Tempo sets BPM from the style; off, BPM stays; Undo brings the old tempo back', async ({ page }) => {
  page.on('dialog', d => d.accept());
  await expect(page.locator('#seqApAutoTempo')).toHaveValue('Auto Tempo On');
  await page.selectOption('#seqApStyle', { label: 'Slow Jam' });
  await page.click('#seqApGenBtn');
  const bpm = await page.evaluate('seqBpm') as number;
  expect(bpm).toBeGreaterThanOrEqual(65);
  expect(bpm).toBeLessThanOrEqual(80);
  await expect(page.locator('#seqBpmLbl')).toHaveText(String(bpm));
  await expect(page.locator('#seqStatus')).toHaveText(`Autopilot: Slow Jam, ${await page.evaluate('seqNS')} steps at ${bpm} BPM`);
  await page.click('#seqUndoBtn');
  expect(await page.evaluate('seqBpm')).toBe(120);
  await expect(page.locator('#seqBpmIn')).toHaveValue('120');

  await page.click('#seqApAutoTempo');
  await expect(page.locator('#seqApAutoTempo')).toHaveValue('Auto Tempo Off');
  await page.selectOption('#seqApStyle', { label: 'House' });
  await page.click('#seqApGenBtn');
  expect(await page.evaluate('seqBpm')).toBe(120);
  await expect(page.locator('#seqStatus')).toHaveText(/sounds best at 120–126 BPM$/);
});

test('Generate starts minimal; More adds, past the style too; Less takes away; hand-added hits stay', async ({ page }) => {
  page.on('dialog', d => d.accept());
  await page.selectOption('#seqApStyle', { label: 'Funk' });
  await expect(page.locator('#seqApMore')).toBeDisabled();
  await page.click('#seqApGenBtn');
  const start = await hits(page);
  const total = await page.evaluate('apGen.styleHits') as number;
  expect(start).toBeGreaterThanOrEqual(4);
  expect(start).toBeLessThan(total / 2);
  // The minimal pattern has the downbeat and the backbeat
  expect(await page.evaluate('seqSteps[0][0] && seqSteps[1][4] && seqSteps[1][12]')).toBeTruthy();

  // A hit added by hand
  await page.evaluate('seqSteps[11][7] = SEQ_LOUD');
  await page.click('#seqApMore');
  expect(await hits(page)).toBeGreaterThan(start);
  await expect(page.locator('#seqStatus')).toHaveText(/^Autopilot: More — \d+ hits/);
  // More keeps going past the style's whole pattern
  for (let i = 0; i < 20; i++) await page.click('#seqApMore');
  const many = await hits(page);
  expect(many).toBeGreaterThan(total + 20);
  await expect(page.locator('#seqStatus')).toHaveText(/past the style\)$/);
  await expect(page.locator('#seqApMore')).toBeEnabled();
  // Less takes the extra hits away first, then the style's, keeping the most important one
  while (await page.locator('#seqApLess').isEnabled()) await page.click('#seqApLess');
  expect(await hits(page)).toBe(2);
  expect(await page.evaluate('seqSteps[11][7]')).toBe(2);
  expect(await page.evaluate('seqSteps[0][0]')).toBeTruthy();
  await page.click('#seqUndoBtn');
  expect(await hits(page)).toBeGreaterThan(2);
});

test('I Feel Lucky drops in as many random hits as Hits says; Less leaves them', async ({ page }) => {
  page.on('dialog', d => d.accept());
  await page.click('#seqApGenBtn');
  const before = await hits(page);
  await page.evaluate(() => { const sl = document.getElementById('seqApLuckyN') as HTMLInputElement;
    sl.value = '7'; sl.dispatchEvent(new Event('input')); });
  await expect(page.locator('#seqApLuckyNLbl')).toHaveText('7');
  const grid0 = await page.evaluate('JSON.stringify(seqSteps)');
  await page.click('#seqApLucky');
  expect(await hits(page)).toBe(before + 7);
  await expect(page.locator('#seqStatus')).toHaveText('I Feel Lucky: 7 random hits');
  // The hits that were there are still there
  expect(await page.evaluate(`JSON.parse('${grid0}').every((r, v) => r.every((x, s) => !x || seqSteps[v][s]))`)).toBe(true);
  // Toms and congas are one sample at two pitches: never both on a step
  expect(await page.evaluate('seqSteps[6].some((x, s) => x && seqSteps[7][s]) || seqSteps[8].some((x, s) => x && seqSteps[9][s])')).toBe(false);
  while (await page.locator('#seqApLess').isEnabled()) await page.click('#seqApLess');
  expect(await hits(page)).toBe(1 + 7);
  // Undo back past the Less presses and I Feel Lucky: the pattern before it
  const lesses = await page.evaluate('seqUndoStack.length') as number;
  for (let i = 0; i < lesses - 1; i++) await page.click('#seqUndoBtn');
  expect(await page.evaluate('JSON.stringify(seqSteps)')).toBe(grid0);
});

test('the hi-hat plays as in the Sample Editor: a looped sample, one hit at a time', async ({ page }) => {
  await page.click('#seqPlayBtn'); await page.click('#seqPlayBtn'); // audio started
  const r = await page.evaluate(() => {
    seqRefreshVoiceBuffers();
    const vb = seqVoiceBuffers[2] || { buf: actx.createBuffer(1, 2400, 24000), rate: 1 };
    const t = actx.currentTime + 0.1;
    seqPlayHihat(vb, SEQ_LOUD, t);
    const first = seqHhLast;
    seqPlayHihat(vb, SEQ_OPEN, t + 0.05);
    return { loop: seqHhLast.src.loop, newHit: seqHhLast !== first, firstLoop: first.src.loop };
  });
  expect(r).toEqual({ loop: true, newHit: true, firstLoop: true });
});

test('Grooviness reshapes the hi-hat\'s dynamics, and 0% puts them back', async ({ page }) => {
  page.on('dialog', d => d.accept());
  await page.selectOption('#seqApStyle', { label: 'Funk' });
  await page.click('#seqApGenBtn');
  for (let i = 0; i < 6; i++) await page.click('#seqApMore');
  const hh = () => page.evaluate('JSON.stringify(seqSteps[2])') as Promise<string>;
  const flat = await hh();
  const set = (v: number) => page.evaluate(v => { const sl = document.getElementById('seqApGroove') as HTMLInputElement;
    sl.value = String(v); sl.dispatchEvent(new Event('input')); sl.dispatchEvent(new Event('change')); }, v);
  await set(100);
  const groovy = await hh();
  expect(groovy).not.toBe(flat);
  // Only levels change: the same steps have hats
  expect(JSON.parse(groovy).map((x: number) => !!x)).toEqual(JSON.parse(flat).map((x: number) => !!x));
  expect(JSON.parse(groovy)).toContain(3); // some open
  await expect(page.locator('#seqApGrooveLbl')).toHaveText('100%');
  await set(0);
  expect(await hh()).toBe(flat);
});
