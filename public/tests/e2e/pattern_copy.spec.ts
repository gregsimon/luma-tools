import { test, expect, Page } from '@playwright/test';

// Write Grid to Other Pattern (luma_sequencer.js): the grid goes into a pattern picked in
// Pattern Selection. The patterns are one 8 KB image (a table of 101 pointers into a heap),
// so the first tests check every byte of it after each change against a simple model:
// a list of 100 byte strings, one per pattern.

const hex = (page: Page, expr: string) => page.evaluate(`Array.from(${expr}).join(',')`) as Promise<string>;
const slotBytes = (page: Page, slot: number) => hex(page, `seqReadSlot(seqCurrentRam, ${slot})`);
const ramHex = (page: Page) => hex(page, 'seqCurrentRam');
const pick = (page: Page, slot: number) => page.click(`.seq-pp-btn[data-slot="${slot}"]`);
const dialog = (page: Page) => page.locator('#seq_copy_dialog');

test.beforeEach(async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
});

test('copies keep every other pattern, the header and the chains byte for byte (300 random copies)', async ({ page }) => {
  const result = await page.evaluate(() => {
    const w = window as any, ev = (0, eval);
    const BASE = ev('SEQ_RAM_BASE'), TABLE = ev('SEQ_TABLE_OFF'), HEAP = ev('SEQ_HEAP_BASE'), CHAINS = ev('SEQ_CHAIN_BASE');
    const END = ev('SEQ_RAM_END'), CAP = END - HEAP;
    const r16 = (r: Uint8Array, o: number) => r[o] | (r[o + 1] << 8);
    const start: Uint8Array = ev('seqCurrentRam');
    const fixed = (r: Uint8Array) => Array.from(r.slice(0, TABLE)).concat(Array.from(r.slice(CHAINS, HEAP - BASE))).join(',');
    const fixedStart = fixed(start);
    const model: number[][] = Array.from({ length: 100 }, (_, k) => Array.from(w.seqReadSlot(start, k)));
    const sum = () => model.reduce((n, b) => n + b.length, 0);
    const problems: string[] = [];
    const check = (r: Uint8Array, when: string) => {
      const bad = (m: string) => problems.push(when + ': ' + m);
      if (r.length !== 8192) bad('length ' + r.length);
      if (r[53] !== 0x5A) bad('marker');
      if (fixed(r) !== fixedStart) bad('header or chains changed');
      if (r16(r, TABLE) !== HEAP) bad('first pointer moved');
      for (let k = 0; k < 100; k++) if (r16(r, TABLE + 2 * k + 2) < r16(r, TABLE + 2 * k)) bad('pointers out of order at ' + k);
      if (r16(r, TABLE + 200) !== HEAP + sum()) bad('heap end ' + r16(r, TABLE + 200) + ' not ' + (HEAP + sum()));
      if (r16(r, TABLE + 200) > END) bad('heap past the end');
      for (let k = 0; k < 100; k++) if (Array.from(w.seqReadSlot(r, k)).join(',') !== model[k].join(','))
        bad('pattern ' + k + ' differs from the model');
    };
    check(start, 'start');

    // Patterns to write: the bank's own, an empty one, and big ones that run the heap out of room
    let seed = 12345; // mulberry32
    const rand = (n: number) => {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (((t ^ (t >>> 14)) >>> 0) % n);
    };
    const big = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i % 2 ? 0x01 : 0x80)); // a bass hit every tick
    const sources = [...Array.from({ length: 100 }, (_, k) => w.seqReadSlot(start, k)),
      Uint8Array.of(63, 63, 63), big(600), big(1400), big(2400)];

    let ram = start, copies = 0, moves = 0, refused = 0;
    for (let i = 0; i < 300; i++) {
      // a big one one time in five, so the 8 KB fills up now and then
      const pb: Uint8Array = rand(5) === 0 ? sources[100 + rand(4)] : sources[rand(100)];
      const target = rand(100);
      const moveTo = rand(3) === 0 ? w.seqNextEmptySlot(ram, target, []) : -1;
      const before = Array.from(ram).join(',');
      const res = w.seqRamWithCopy(ram, pb, target, moveTo);
      if (Array.from(ram).join(',') !== before) problems.push(i + ': the RAM passed in was changed');
      // Expected to be refused only for want of room
      const t1 = moveTo >= 0 ? sum() - model[moveTo].length + model[target].length : sum();
      const t2 = t1 - model[target].length + pb.length;
      const full = (moveTo >= 0 && t1 > CAP) || t2 > CAP;
      if (!!res.error !== full) problems.push(`${i}: ${res.error || 'written'}, but the room says ${full ? 'refuse' : 'write'}`);
      if (res.error) { refused++; continue; }
      if (moveTo >= 0) { model[moveTo] = model[target].slice(); moves++; }
      model[target] = Array.from(pb);
      ram = res.ram; copies++;
      check(ram, 'after copy ' + i);
      if (problems.length > 5) break;
    }
    // Invalid targets are refused, the RAM untouched
    for (const [t, m] of [[100, -1], [-1, -1], [5, 5], [5, 100]]) if (!w.seqRamWithCopy(ram, sources[0], t, m).error) problems.push(`${t},${m} not refused`);
    const occupied = model.findIndex(b => w.seqPatternInfo(Uint8Array.from(b)).voices.length);
    if (!w.seqRamWithCopy(ram, sources[0], (occupied + 1) % 100, occupied).error) problems.push('moved onto a pattern with hits');
    return { problems, copies, moves, refused };
  });
  expect(result.problems).toEqual([]);
  // the run covered every kind of change
  expect(result.copies).toBeGreaterThan(100);
  expect(result.moves).toBeGreaterThan(20);
  expect(result.refused).toBeGreaterThan(5);
});

test('the patterns may reach C000h (the Luma-1\'s ram_top + 1, as its firmware allows), and no further', async ({ page }) => {
  const r = await page.evaluate(() => {
    const w = window as any, ram: Uint8Array = (0, eval)('seqCurrentRam');
    const fill = (room: number) => // a pattern exactly `room` bytes bigger than pattern 99's
      Uint8Array.from({ length: w.seqReadSlot(ram, 99).length + room }, (_, i) => (i % 2 ? 0x01 : 0x80));
    const free = w.seqHeapFree(ram), exact = w.seqRamWithCopy(ram, fill(free), 99);
    return { free, freeIs: 0xC000 - w.seqHeapEnd(ram), heapEnd: exact.ram && w.seqHeapEnd(exact.ram).toString(16),
      over: w.seqRamWithCopy(ram, fill(free + 1), 99).error };
  });
  expect(r.free).toBe(r.freeIs);
  expect(r.heapEnd).toBe('c000');
  expect(r.over).toContain('Not enough room');
});

test('what a pattern\'s tip says matches its grid, for every pattern in the bank', async ({ page }) => {
  const problems = await page.evaluate(() => {
    const w = window as any, out: string[] = [];
    for (let k = 0; k < 100; k++) {
      const bytes = w.seqReadSlot((0, eval)('seqCurrentRam'), k);
      const info = w.seqPatternInfo(bytes), d = w.seqDecodePatternBytes(bytes);
      if (d.fullSteps > 32) continue; // the grid shows only the first 32 steps
      const fromGrid = d.grid.map((row: number[], v: number) => row.some(x => x) ? v : -1).filter((v: number) => v >= 0);
      if (fromGrid.join() !== info.voices.join()) out.push(`${k}: tip ${info.voices} grid ${fromGrid}`);
      if (bytes.length && info.steps !== d.numSteps) out.push(`${k}: ${info.steps} steps, grid ${d.numSteps}`);
    }
    return out;
  });
  expect(problems).toEqual([]);
});

test('hovering over a pattern shows its length and voices', async ({ page }) => {
  await page.hover('.seq-pp-btn[data-slot="0"]');
  const tip = page.locator('#seq-tip');
  await expect(tip).toBeVisible();
  const want = await page.evaluate(() => {
    const info = (window as any).seqPatternInfo((window as any).seqReadSlot((0, eval)('seqCurrentRam'), 0));
    return { steps: info.steps, names: info.voices.map((v: number) => (0, eval)('SEQ_VNAME')[v]) };
  });
  await expect(tip).toContainText('Pattern 00');
  await expect(tip).toContainText(`${want.steps} steps`);
  for (const n of want.names) await expect(tip).toContainText(n);
  // …and its grid, the same picture as the overwrite dialog's
  const thumb = await page.evaluate(() => (window as any).seqThumbHtml((window as any).seqReadSlot((0, eval)('seqCurrentRam'), 0)));
  expect(await tip.locator('.seq-thumb').evaluate(e => e.outerHTML)).toBe(thumb);
  // an empty pattern has no picture
  const empty = await page.evaluate(() => [...Array(100).keys()].find(k => (window as any).seqSlotIsEmpty((0, eval)('seqCurrentRam'), k)));
  await page.hover(`.seq-pp-btn[data-slot="${empty}"]`);
  await expect(tip).toContainText(`Pattern ${String(empty).padStart(2, '0')}`);
  await expect(tip.locator('.seq-thumb')).toHaveCount(0);
});

test('hovering over a chain shows its patterns in order, and fits in the window', async ({ page }) => {
  const tip = page.locator('#seq-tip');
  const check = async (chain: number, links: number[]) => {
    await page.mouse.move(0, 0);
    await page.hover(`.seq-ch-btn[data-chain="${chain}"]`);
    await expect(tip).toBeVisible();
    await expect(tip).toContainText(`Chain ${chain} · ${links.length} link`);
    expect((await tip.locator('.seq-chain-num').allInnerTexts()).map(Number)).toEqual(links);
    await expect(tip.locator('.seq-chain-link img')).toHaveCount(links.length);
    expect((await tip.locator('.seq-chain-arrow').allInnerTexts()).filter(t => t === '→')).toHaveLength(links.length - 1);
    await page.mouse.move(...(await page.locator(`.seq-ch-btn[data-chain="${chain}"]`).boundingBox().then(b => [b!.x + 5, b!.y + 5] as [number, number])));
    const r = (await tip.boundingBox())!, vp = page.viewportSize()!;
    expect(r.x).toBeGreaterThanOrEqual(0); expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.x + r.width).toBeLessThanOrEqual(vp.width); expect(r.y + r.height).toBeLessThanOrEqual(vp.height);
  };
  const chains = await page.evaluate(() => (window as any).seqAnalyzeChains((0, eval)('seqCurrentRam')));
  const full = chains.find((c: any) => c.hasData);
  await check(full.chain, full.links);
  // the longest a chain can be: 99 patterns, then the end mark
  const long = Array.from({ length: 99 }, (_, i) => (i * 7) % 26);
  await page.evaluate(links => {
    const w = window as any, ev = (0, eval);
    let ram = w.seqRamWithChain(ev('seqCurrentRam'), 3, links);
    ram = w.seqRamWithChain(ram, 4, []); // and an empty one
    ev('(r => { ram_dump = r; seqCurrentRam = r; })')(ram);
    w.seqRenderChainPicker(ram);
  }, long);
  await check(3, long);
  // an empty chain says so, with no pictures
  await page.mouse.move(0, 0);
  await page.hover('.seq-ch-btn[data-chain="4"]');
  await expect(tip).toContainText('Empty');
  await expect(tip.locator('img')).toHaveCount(0);
});

test('Pattern Selection, and Z-80 RAM Usage Info closed until opened', async ({ page }) => {
  await expect(page.locator('#seqPpPanel .section-heading')).toContainText('Pattern Selection');
  await expect(page.locator('#seqSlotInput, #seqWriteBtn')).toHaveCount(0);
  await expect(page.locator('#seqPpInfo')).not.toContainText('heap');
  await expect(page.locator('#seqHexToggle')).toHaveText('Z-80 RAM Usage Info');
  await expect(page.locator('#seqHexContent')).toBeHidden();
  await expect(page.locator('#seqHeapInfo')).toBeHidden();
  await page.click('#seqHexToggle');
  await expect(page.locator('#seqHexContent')).toBeVisible();
  await expect(page.locator('#seqHeapInfo')).toHaveText(/^heap end A[0-9A-F]{3}h · \d+ bytes free$/);
  await page.reload();
  await page.click('#pattern_editor_tab_button');
  await expect(page.locator('#seqHexContent')).toBeVisible(); // remembered
  await page.click('#seqHexToggle');
  await expect(page.locator('#seqHexContent')).toBeHidden();
});

test('Escape, the button again, or the grid\'s own pattern cancels picking', async ({ page }) => {
  const ram = await ramHex(page);
  const prompt = page.locator('#seqCopyPrompt');
  for (const cancel of [() => page.keyboard.press('Escape'), () => page.click('#seqCopyBtn'), () => pick(page, 0)]) {
    await page.click('#seqCopyBtn');
    await expect(prompt).toContainText('Click the pattern to write pattern 00\'s grid into');
    await cancel();
    await expect(prompt).toHaveText('');
    await expect(dialog(page)).toBeHidden();
  }
  expect(await ramHex(page)).toBe(ram);
  expect(await page.evaluate('seqActiveSlot')).toBe(0);
});

test('an empty pattern is written at once; the grid\'s own keeps its edits; the editor stays', async ({ page }) => {
  await page.click('#seqc_3_5');
  const grid = await hex(page, 'seqGetPatternBytes()');
  const target = await page.evaluate('seqNextEmptySlot(seqCurrentRam, 0, [0])') as number;
  const others = await page.evaluate(t => Array.from({ length: 100 }, (_, k) => k === 0 || k === t ? '' :
    Array.from((window as any).seqReadSlot((0, eval)('seqCurrentRam'), k)).join(',')), target);
  await page.click('#seqCopyBtn');
  await pick(page, target);
  await expect(dialog(page)).toBeHidden();
  expect(await slotBytes(page, target)).toBe(grid);
  expect(await slotBytes(page, 0)).toBe(grid);
  expect(await page.evaluate('seqActiveSlot')).toBe(0);
  for (let k = 0; k < 100; k++) if (others[k]) expect(await slotBytes(page, k), 'pattern ' + k).toBe(others[k]);
  // and it loads as the same grid
  const steps = await page.evaluate('JSON.stringify(seqSteps.map(r => r.slice(0, seqNS)))');
  await pick(page, target);
  expect(await page.evaluate('JSON.stringify(seqSteps.map(r => r.slice(0, seqNS)))')).toBe(steps);
});

test('a pattern with hits asks first, showing it; Cancel and Escape leave it, Overwrite writes, Undo puts it back', async ({ page }) => {
  const target = 1;
  const old = await slotBytes(page, target);
  expect(await page.evaluate(`seqSlotIsEmpty(seqCurrentRam, ${target})`)).toBe(false);
  const ram = await ramHex(page);
  const grid = await hex(page, 'seqGetPatternBytes()');

  for (const close of [() => page.click('#seq_copy_cancel'), () => page.keyboard.press('Escape')]) {
    await page.click('#seqCopyBtn');
    await pick(page, target);
    await expect(dialog(page)).toBeVisible();
    await expect(page.locator('#seq_copy_title')).toHaveText('Overwrite Pattern 01?');
    // the thumbnail shows the pattern's hits
    const hits = await page.evaluate(t => {
      const d = (window as any).seqDecodePatternBytes((window as any).seqReadSlot((0, eval)('seqCurrentRam'), t));
      return d.grid.reduce((n: number, row: number[]) => n + row.slice(0, d.numSteps).filter(x => x).length, 0);
    }, target);
    expect(hits).toBeGreaterThan(0);
    await expect(page.locator('#seq_copy_thumb .seq-thumb-cell:is(.soft, .loud, .open)')).toHaveCount(hits);
    await close();
    await expect(dialog(page)).toBeHidden();
    expect(await ramHex(page)).toBe(ram);
  }
  // Space in the dialog presses its button, not Play
  await page.click('#seqCopyBtn');
  await pick(page, target);
  await page.keyboard.press(' ');
  await expect(dialog(page)).toBeHidden();
  expect(await page.evaluate('seqPlaying')).toBe(false);
  expect(await ramHex(page)).toBe(ram);

  await page.click('#seqCopyBtn');
  await pick(page, target);
  await page.click('#seq_copy_overwrite');
  await expect(dialog(page)).toBeHidden();
  expect(await slotBytes(page, target)).toBe(grid);
  const after = await ramHex(page);
  expect(await page.evaluate('ram_dump === seqCurrentRam')).toBe(true);

  await page.click('#seqUndoBtn');
  expect(await ramHex(page)).toBe(ram);
  expect(await slotBytes(page, target)).toBe(old);
  await page.click('#seqRedoBtn');
  expect(await ramHex(page)).toBe(after);
});

test('Copy to the next empty pattern, then overwrite', async ({ page }) => {
  const target = 1;
  const old = await slotBytes(page, target);
  const grid = await hex(page, 'seqGetPatternBytes()');
  const empty = await page.evaluate(`seqNextEmptySlot(seqCurrentRam, ${target}, [0])`) as number;
  expect(empty).toBeGreaterThan(target);
  const before = await page.evaluate(() => Array.from({ length: 100 }, (_, k) =>
    Array.from((window as any).seqReadSlot((0, eval)('seqCurrentRam'), k)).join(',')));
  await page.click('#seqCopyBtn');
  await pick(page, target);
  const move = page.locator('#seq_copy_move');
  await expect(move).toHaveValue(`Copy to ${String(empty).padStart(2, '0')}, Then Overwrite`);
  await expect(page.locator('#seq_copy_text')).toContainText(`pattern ${String(empty).padStart(2, '0')}, the next empty pattern`);
  await move.click();
  expect(await slotBytes(page, empty)).toBe(old);
  expect(await slotBytes(page, target)).toBe(grid);
  for (let k = 0; k < 100; k++) if (k !== target && k !== empty) expect(await slotBytes(page, k), 'pattern ' + k).toBe(before[k]);
  await page.click('#seqUndoBtn');
  expect(await slotBytes(page, empty)).toBe(before[empty]);
  expect(await slotBytes(page, target)).toBe(old);
});

test('with no empty pattern, the dialog says so and can only overwrite', async ({ page }) => {
  // A hit in every pattern
  await page.evaluate(() => {
    const w = window as any;
    let ram = w.eval('seqCurrentRam');
    for (let k = 0; k < 100; k++) if (w.seqSlotIsEmpty(ram, k)) ram = w.seqRamWithCopy(ram, Uint8Array.of(0x80 | 63, 0x01), k).ram;
    w.__full = ram;
    w.eval('seqCurrentRam = ram_dump = window.__full; seqRenderPatternPicker(seqCurrentRam)');
  });
  expect(await page.evaluate('seqNextEmptySlot(seqCurrentRam, 1, [0])')).toBe(-1);
  await page.click('#seqCopyBtn');
  await pick(page, 1);
  await expect(page.locator('#seq_copy_move')).toBeDisabled();
  await expect(page.locator('#seq_copy_move')).toHaveValue('No Empty Pattern');
  await expect(page.locator('#seq_copy_text')).toContainText('There is no empty pattern to copy it to.');
  await page.click('#seq_copy_overwrite');
  expect(await slotBytes(page, 1)).toBe(await hex(page, 'seqGetPatternBytes()'));
});

test('a copy and its Undo come back after closing the window', async ({ page }) => {
  test.setTimeout(60000);
  await page.waitForFunction('typeof autosaveReady !== "undefined" && autosaveReady');
  const ram = await ramHex(page);
  await page.click('#seqCopyBtn');
  await pick(page, 1);
  await page.click('#seq_copy_overwrite');
  const after = await ramHex(page);
  await page.evaluate('autosaveNow()');

  await page.goto('/luma1/');
  await page.waitForFunction('typeof autosaveReady !== "undefined" && autosaveReady');
  await page.click('#autosave_restore');
  expect(await ramHex(page)).toBe(after);
  await page.click('#pattern_editor_tab_button');
  await page.click('#seqUndoBtn');
  expect(await ramHex(page)).toBe(ram);
});

test('the note under the grid lights once the pattern on it is edited, and not after Undo or picking another', async ({ page }) => {
  const note = page.locator('#seqEditNote');
  await expect(note).toContainText('Edits on the grid are made to the selected pattern');
  await expect(note).not.toHaveClass(/edited/);
  await page.click('#seqc_3_5');
  await expect(note).toHaveClass(/edited/);
  await page.click('#seqUndoBtn');
  await expect(note).not.toHaveClass(/edited/);
  await page.click('#seqRedoBtn');
  await expect(note).toHaveClass(/edited/);
  await pick(page, 1);
  await expect(note).not.toHaveClass(/edited/);
  await page.selectOption('#seqLenSel', '12');
  await expect(note).toHaveClass(/edited/);
  await pick(page, 0); // as loaded again (with the edits it kept): nothing new yet
  await expect(note).not.toHaveClass(/edited/);
});
