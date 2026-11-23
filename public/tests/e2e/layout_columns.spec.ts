import { test, expect } from '@playwright/test';

// Sample Editor rows line up in columns: the control boxes after the first column
// share a left edge, and their labels end the same distance from them

test('Sel Index, Playback@, Which Slot and Which Bank line up', async ({ page }) => {
  await page.goto('/luma1/');
  const edges = await page.evaluate(() => ['in_point', 'sample_rate_picker', 'slotId', 'bankId2'].map(id => {
    const box = document.getElementById(id)!;
    const label = box.previousElementSibling as HTMLElement;
    const text = document.createRange(); text.selectNodeContents(label);
    return { box: box.getBoundingClientRect().left, text: text.getBoundingClientRect().right };
  }));
  for (const e of edges) {
    expect(Math.abs(e.box - edges[0].box)).toBeLessThan(1);
    expect(Math.round(e.box - e.text)).toBe(4); // --space-xs
  }
});

test('the first column is as wide in every row', async ({ page }) => {
  await page.goto('/luma1/');
  const right = async (sel: string) => { const b = await page.locator(sel).boundingBox(); return b!.x + b!.width; };
  const read = await right('input[value="Read Sample from Device"]');
  expect(Math.abs(await right('#redo_button') - read)).toBeLessThan(1);
  expect(Math.abs(await right('#loop_playback_button') - read)).toBeLessThan(1);
  expect(Math.abs(await right('input[value="Read Bank From Device"]') - read)).toBeLessThan(1);
});

test('turning on Luma-Sim or Auto Chop moves nothing', async ({ page }) => {
  await page.goto('/luma1/');
  const where = () => page.evaluate(() => ['#luma1_sample_controls', '#luma1_controls', '#auto_chop_button']
    .map(s => { const r = document.querySelector(s)!.getBoundingClientRect(); return [r.x, r.y]; }));
  const before = await where();
  await page.click('#emu_enable');
  await page.click('#auto_chop_button');
  await expect(page.locator('#chop_sliders')).toBeVisible();
  expect(await where()).toEqual(before);
});

test('the tab bar, with the logotype at its right end, stays at the top while the page scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 600 });
  await page.goto('/luma1/');
  const box = async (sel: string) => (await page.locator(sel).boundingBox())!;
  const logo = await box('.top-logo'), midi = await box('#midi_out_device');
  // Right of MIDI Device, apart from it, ending on the page's right edge like the rows below,
  // less 2px so the round "s" doesn't look as if it runs past the rule
  expect(logo.x).toBeGreaterThan(midi.x + midi.width + 12);
  const write = await box('input[value="Write Sample to Device"]');
  expect(Math.abs(logo.x + logo.width + 2 - (write.x + write.width))).toBeLessThan(1);
  // Clear of the rule under the bar, which the tabs stand on
  const tab = await box('#sample_editor_tab_button');
  expect(logo.y + logo.height).toBeLessThan(tab.y + tab.height - 2);
  for (const tab of ['#sample_editor_tab_button', '#pattern_editor_tab_button']) {
    await page.click(tab);
    await page.mouse.wheel(0, 3000);
    await expect.poll(() => page.evaluate('scrollY')).toBeGreaterThan(100);
    expect((await box('.top-logo')).y).toBeCloseTo(logo.y, 0);
    expect((await box('#sample_editor_tab_button')).y).toBeGreaterThanOrEqual(0);
    await page.mouse.wheel(0, -3000);
  }
});

test('Pattern Editor: Play, the Pattern Storage Manager and the panels\' contents share a left edge', async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  const left = async (sel: string) => (await page.locator(sel).first().boundingBox())!.x;
  const play = await left('#seqPlayBtn');
  for (const sel of ['.seq-psm-row .section-heading', '#seqChHeading', '.seq-ap-lead > span',
    '#seqPpPanel .section-heading', '#seqPpGrid', '#seqHexPanel .section-heading'])
    expect(Math.abs(await left(sel) - play), sel).toBeLessThan(1);
});

test('Pattern Editor: the Pattern Storage Manager and Chains name their row, as Autopilot does', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
  const grid = (await box('#seqc_0_0')).x, style = (await box('#seqApStyle')).x;
  expect(Math.abs(style - grid)).toBeLessThan(1);
  // the name on the row's middle line, its controls from the event grid's left edge
  for (const [row, first] of [['.seq-psm-row', 'input[value="Read Patterns from Luma-1"]'], ['.seq-ch-row', '#seqPlayChainBtn']]) {
    const head = await box(`${row} .section-heading`), r = await box(row), f = await box(first);
    expect(Math.abs(f.x - grid), first).toBeLessThan(1);
    expect(Math.abs(head.y + head.height / 2 - (f.y + f.height / 2)), row).toBeLessThan(2);
    expect(r.height, row).toBeLessThan(30); // one row
  }
  // Undo and Redo just before Quantize, at the end of Play's row (on a line of their own when it's
  // too long, as with Luma-Sim's pitch showing); a rule before Autopilot
  const play = await box('#seqPlayBtn'), undo = await box('#seqUndoBtn'), redo = await box('#seqRedoBtn'), q = await box('#seqQuantizeBtn');
  for (const b of [undo, redo]) expect(Math.abs(b.y - q.y)).toBeLessThan(1);
  expect(Math.abs(q.x + q.width + 8 + 92 - (await box('#seqClrBtn')).x - 92)).toBeLessThan(1);
  expect(redo.x).toBeGreaterThan(undo.x); expect(q.x).toBeGreaterThan(redo.x);
  expect(Math.abs(q.x - (redo.x + redo.width) - 8)).toBeLessThan(1);
  const rule = await box('.seq-ap-rule'), gen = await box('#seqApGenBtn');
  expect(rule.y).toBeGreaterThan(play.y + play.height);
  expect(rule.y).toBeLessThan(gen.y);
});

test('Pattern Editor: each rule is as far from the controls above it as the one before', async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  await expect(page.locator('#seqStatus')).not.toBeEmpty(); // the default bank's message is showing
  const gaps = await page.evaluate(() => {
    const rules = [...document.querySelectorAll('#pattern_editor_tab hr.section-rule')];
    return rules.map(r => {
      let above = r.previousElementSibling as HTMLElement;
      while (above.hidden) above = above.previousElementSibling as HTMLElement;
      return r.getBoundingClientRect().top - above.getBoundingClientRect().bottom;
    });
  });
  expect(gaps).toEqual([16, 16, 16]);
  // the status line is the end of Pattern Selection's toolbar, on one line
  await expect(page.locator('#seqPpPanel .seq-chain-bar #seqStatus')).toHaveCount(1);
  const [btn, st] = await Promise.all(['#seqCopyBtn', '#seqStatus'].map(q => page.locator(q).boundingBox()));
  expect(Math.abs((st!.y + st!.height / 2) - (btn!.y + btn!.height / 2))).toBeLessThan(1.5);
  expect(await page.locator('#seqStatus').getAttribute('title')).toBe(await page.locator('#seqStatus').innerText());
});

test('Pattern Editor: Chains is a row between the Pattern Storage Manager and Pattern Selection, as tall', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
  const psmHead = await box('.seq-psm-row .section-heading'), psmRow = await box('.seq-psm-row');
  const chHead = await box('#seqChHeading'), chRow = await box('.seq-ch-row'), pp = await box('#seqPpPanel');
  await expect(page.locator('#seqChHeading > span').first()).toHaveText('Chains');
  expect(chRow.y).toBeGreaterThan(psmRow.y + psmRow.height);
  expect(pp.y).toBeGreaterThan(chRow.y + chRow.height);
  expect(chRow.height).toBe(psmRow.height); // as tall
  expect(chHead.x).toBe(psmHead.x);
  // Play, Edit, then the 8 chains left to right on the one row
  const row = await page.locator('#seqPlayChainBtn, #seqEditChainBtn, .seq-ch-btn').evaluateAll(els =>
    els.map(e => e.getBoundingClientRect()).map(r => ({ x: r.x, mid: r.y + r.height / 2, w: r.width })));
  expect(row).toHaveLength(10);
  await expect(page.locator('#seqPlayChainBtn')).toHaveText('Play');
  await expect(page.locator('#seqEditChainBtn')).toHaveValue('Edit');
  const narrow = (await box('#seqPlayChainBtn')).width;
  for (let i = 1; i < 10; i++) {
    expect(row[i].x).toBeGreaterThan(row[i - 1].x + row[i - 1].w);
    expect(Math.abs(row[i].mid - row[0].mid)).toBeLessThan(1);
    expect(Math.abs(row[i].w - narrow)).toBeLessThan(1);
  }
});

test('Pattern Editor: the pattern buttons are the grid\'s tiles, across to the right edge', async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  for (const width of [1600, 1280, 1000, 760]) {
    await page.setViewportSize({ width, height: 900 });
    // the buttons follow the tiles as the window changes
    await expect.poll(() => page.evaluate(() => Math.abs(document.querySelector('.seq-pp-btn')!.getBoundingClientRect().width
      - document.getElementById('seqc_0_0')!.getBoundingClientRect().width))).toBeLessThan(0.5);
    const r = await page.evaluate(() => {
      const grid = document.getElementById('seqPpGrid')!, buttons = [...grid.children] as HTMLElement[];
      const top = buttons[0].getBoundingClientRect().top, b = buttons[0].getBoundingClientRect();
      const c = document.getElementById('seqc_0_0')!.getBoundingClientRect();
      return { perRow: buttons.filter(x => x.getBoundingClientRect().top === top).length, room: grid.clientWidth,
        w: b.width, h: b.height, cw: c.width, ch: c.height, text: buttons[7].innerText };
    });
    expect(Math.abs(r.w - r.cw), `at ${width}px`).toBeLessThan(0.5);
    expect(Math.abs(r.h - r.ch), `at ${width}px`).toBeLessThan(0.5);
    expect(r.perRow, `at ${width}px`).toBe(Math.floor((r.room + 3 + 0.5) / (r.cw + 3)));
    expect(r.text).toBe('07'); // just its number
  }
});

test('Pattern Editor: Play is wide, and BPM starts on the event grid\'s left edge', async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  const play = (await page.locator('#seqPlayBtn').boundingBox())!;
  const read = (await page.locator('input[value="Read Patterns from Luma-1"]').boundingBox())!;
  expect(play.width).toBe(read.width);
  const bpm = await page.evaluate(() => {
    const group = document.getElementById('seqBpmIn')!.parentElement!;
    const text = document.createRange(); text.selectNodeContents(group.firstChild!);
    return Array.from(text.getClientRects()).find(r => r.width > 0)!.left;
  });
  const cell = (await page.locator('#seqc_0_0').boundingBox())!;
  expect(Math.abs(bpm - cell.x)).toBeLessThan(1);
});

test('Luma-Sim is a toggle button in both editors, its pitch slider shown only when on', async ({ page }) => {
  await page.goto('/luma1/');
  const se = page.locator('#emu_enable');
  await expect(se).toHaveValue('Luma-Sim Off');
  await expect(page.locator('#emu_pitch')).toBeHidden();
  await se.click();
  await expect(se).toHaveValue('Luma-Sim On');
  await expect(page.locator('#emu_pitch')).toBeVisible();
  expect(await page.evaluate('lumaSimOn()')).toBe(true);
  await se.click();
  await expect(se).toHaveValue('Luma-Sim Off');

  // the Pattern Editor's is on to start
  await page.click('#pattern_editor_tab_button');
  const pe = page.locator('#seqEmuEnable');
  await expect(pe).toHaveValue('Luma-Sim On');
  await expect(page.locator('#seqEmuPitch')).toBeVisible();
  expect(await page.evaluate('seqEmuEnabled')).toBe(true);
  await pe.click();
  await expect(pe).toHaveValue('Luma-Sim Off');
  await expect(page.locator('#seqEmuPitch')).toBeHidden();
  expect(await page.evaluate('seqEmuEnabled')).toBe(false);
});

test('Pattern Editor: the bank\'s name is shown whole, and cut short only when it\'s too long for the row', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  const name = page.locator('#seqRamName');
  await expect(name).toHaveText('Pseudo-Factory Patts');
  await expect(name).toHaveAttribute('title', 'Patterns: default bank: Pseudo-Factory Patts');
  const whole = () => name.evaluate(e => e.scrollWidth <= e.clientWidth);
  const oneRow = async () => {
    const r = await page.locator('.seq-psm-row').boundingBox();
    return r!.height < 30;
  };
  expect(await whole()).toBe(true);
  // a long file name still fits whole
  await page.evaluate(() => { (0, eval)('seqRamSource = "Spring Session Grooves 2.bin"'); (window as any).seqShowRamName(); });
  await expect(name).toHaveText('Spring Session Grooves 2');
  expect(await whole()).toBe(true);
  expect(await oneRow()).toBe(true);
  // a crazy long one is cut short, and the row doesn't wrap
  await page.evaluate(() => { (0, eval)('seqRamSource = "' + 'Very Long Name '.repeat(12) + '.syx"'); (window as any).seqShowRamName(); });
  expect(await whole()).toBe(false);
  expect(await oneRow()).toBe(true);
});

test('every slider is as wide as the others, and ← → nudge one that was clicked', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/luma1/');
  const check = async (where: string) => {
    const sliders = page.locator('input[type=range]:not(.seq-vol-sl):not(.seq-pitch-sl)');
    const n = await sliders.count();
    let seen = 0;
    for (let i = 0; i < n; i++) {
      const s = sliders.nth(i);
      if (!(await s.isVisible())) continue;
      seen++;
      const id = await s.evaluate(e => e.id);
      expect((await s.boundingBox())!.width, `${where} ${id}`).toBeCloseTo(80, 0);
      await s.click();
      // from the middle, where it was clicked: one step right, two left
      const at = await s.evaluate(e => +(e as HTMLInputElement).value);
      await page.keyboard.press('ArrowRight');
      expect(await s.evaluate(e => +(e as HTMLInputElement).value), `${where} ${id} →`).toBeGreaterThan(at);
      await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
      expect(await s.evaluate(e => +(e as HTMLInputElement).value), `${where} ${id} ←`).toBeLessThan(at);
    }
    return seen;
  };
  expect(await check('Sample Editor')).toBeGreaterThan(0);
  await page.click('#pattern_editor_tab_button');
  await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
  expect(await check('Pattern Editor')).toBe(8); // BPM, HH Decay, Luma-Sim's pitch, Autopilot's 5
});
