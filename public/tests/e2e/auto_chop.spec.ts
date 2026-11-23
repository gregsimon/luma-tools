import { test, expect, Page } from '@playwright/test';

// Auto Chop: finding the sounds in a multisample and dragging one to a slot

// Five decaying tones at 24 kHz: gaps between the first four, none between the
// last two. Returns the editor bytes and where each sound really starts.
async function loadMultisample(page: Page) {
  const bytes = await page.evaluate(() => {
    const out: number[] = [];
    const hit = (len: number, f: number) => { for (let i = 0; i < len; i++) out.push(Math.sin(i * f) * Math.exp(-i / (len / 5)) * 0.9); };
    const gap = (len: number) => { for (let i = 0; i < len; i++) out.push(0); };
    hit(4000, 0.05); gap(800); hit(3000, 0.3); gap(500); hit(6000, 0.02); gap(600); hit(2500, 0.2); hit(3500, 0.1);
    const u = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) u[i] = ~(window as any).linear_to_ulaw(Math.round(out[i] * 32767));
    return Array.from(u);
  });
  await page.evaluate((b) => (window as any).openInSampleEditor(new Uint8Array(b).buffer, 'Kit.bin'), bytes);
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(bytes.length);
  return [0, 4800, 8300, 14900, 17400];
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 }); // the slots are on screen
  await page.goto('/luma1/');
});

test('finds each sound, including two that touch', async ({ page }) => {
  const starts = await loadMultisample(page);
  await page.click('#auto_chop_button');
  await expect(page.locator('#auto_chop_button')).toHaveValue('Auto Chop On');
  await expect(page.locator('.drive-toast')).toHaveText('Found 5 sounds');
  const regions = await page.evaluate('chopRegions') as { start: number, end: number }[];
  expect(regions).toHaveLength(5);
  // Each starts within 2 ms (48 samples) before the sound, never after it. A sound
  // after silence starts on its first sample that isn't zero (these begin on one).
  regions.forEach((r, i) => {
    expect(r.start).toBeLessThanOrEqual(starts[i] + 1);
    expect(r.start).toBeGreaterThanOrEqual(starts[i] - 48);
    if (i > 0) expect(r.start).toBeGreaterThan(regions[i - 1].end);
  });
  // Silence after a sound isn't part of it
  expect(regions[0].end).toBeLessThan(4000);
});

test('a low note is not split at its zero crossings', async ({ page }) => {
  const regions = await page.evaluate(() => {
    const rate = 24000, n = rate; // 1 s of 40 Hz, fading out
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = Math.sin(2 * Math.PI * 40 * i / rate) * Math.exp(-i / (n / 4));
    return (window as any).findChopRegions(x, rate);
  });
  expect(regions).toHaveLength(1);
});

test('a sound that swells up out of the last one\'s tail is separate; a wobbling cymbal is not', async ({ page }) => {
  const result = await page.evaluate(() => {
    const rate = 24000;
    let seed = 7;
    const noise = () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;
    // A hit that dies away, then a swell that rises out of its tail (no silence, no sudden jump)
    const a = new Float32Array(rate);
    for (let i = 0; i < rate; i++) {
      const t = i / rate;
      const hit = Math.exp(-t / 0.02);
      const swell = t < 0.2 ? 0 : Math.min(1, (t - 0.2) / 0.15) * Math.exp(-(t - 0.35) / 0.4);
      a[i] = noise() * (0.8 * hit + 0.6 * swell);
    }
    // A cymbal whose loudness wobbles a few dB as it decays
    const b = new Float32Array(rate);
    for (let i = 0; i < rate; i++) {
      const t = i / rate;
      b[i] = noise() * Math.exp(-t / 0.3) * (1 + 0.4 * Math.sin(t * 2 * Math.PI * 9));
    }
    const w = window as any;
    return { swell: w.findChopRegions(a, rate), cymbal: w.findChopRegions(b, rate) };
  });
  expect(result.swell).toHaveLength(2);
  expect(result.swell[1].start / 24000).toBeGreaterThan(0.1);
  expect(result.swell[1].start / 24000).toBeLessThan(0.3);
  expect(result.cymbal).toHaveLength(1);
});

test('a sound ROM laid out on a grid: each sound starts exactly on its line', async ({ page }) => {
  // Like an old drum machine's 16 KB ROM (the Solton P24's): sounds on 2 KB lines,
  // as unsigned 8-bit PCM. A table of values runs straight into a kick, whose low
  // tail dies away and comes back a little; a few samples of silence come before a
  // tom and a snare that start while the last sound's tail is still there; and a
  // stretch of silence a step off zero comes before the last.
  const regions = await page.evaluate(() => {
  const rate = 24000, x = new Float32Array(16384);
  let seed = 3;
  const noise = () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;
  const q = v => Math.round(Math.max(-1, Math.min(127 / 128, v)) * 128) / 128; // 8-bit steps
  // 0: a table of values, a buzz far off center, running straight into...
  for (let i = 0; i < 2048; i++) x[i] = q(-0.6 + 0.3 * Math.sign(Math.sin(2 * Math.PI * i / 32)) + 0.1 * Math.sin(2 * Math.PI * i / 8));
  // 2048: a kick, whose low tail dies away and then comes back a little
  for (let i = 0; i < 1600; i++) { const t = i / rate; x[2048 + i] = q(0.9 * Math.exp(-i / 350) * Math.sin(2 * Math.PI * (50 * t + 1500 * t * Math.exp(-t * 40) / 40))); }
  for (let i = 0; i < 400; i++) x[3600 + i] = q(0.03 * Math.sin(Math.PI * i / 400) * Math.sin(2 * Math.PI * 45 * i / rate));
  // 4096, after 8 zeros: a tom whose tail is still there at...
  for (let i = 0; i < 4088; i++) x[4096 + i] = q(0.8 * Math.max(Math.exp(-i / 700), 0.025) * Math.sin(2 * Math.PI * 110 * i / rate + 0.3));
  // 8192, after 8 zeros: a snare that comes up no faster than the tom's tail went down
  for (let i = 0; i < 2000; i++) x[8192 + i] = q(Math.min(1, (i + 80) / 240) * 0.25 * Math.exp(-i / 500) * noise());
  // then silence a step above zero, until 10240: a hit
  for (let i = 9000; i < 10240; i++) x[i] = 1 / 128;
  for (let i = 0; i < 4000; i++) x[10240 + i] = q(0.7 * Math.exp(-i / 800) * Math.sin(2 * Math.PI * 300 * i / rate + 0.3));
    return (window as any).findChopRegions(x, rate);
  }) as { start: number, end: number }[];
  expect(regions.map(r => r.start)).toEqual([0, 2048, 4096, 8192, 10240]);
  // The silence before each sound isn't part of the one before it
  expect(regions[1].end).toBeLessThan(4088);
  expect(regions[2].end).toBeLessThan(8184);
  expect(regions[3].end).toBeLessThan(9000);
});

test('clicking a sound selects it; dragging it to a slot puts just that sound there', async ({ page }) => {
  await loadMultisample(page);
  await page.click('#auto_chop_button');
  const regions = await page.evaluate('chopRegions') as { start: number, end: number }[];
  const third = regions[2];
  const canvas = page.locator('#editor_canvas');
  const box = (await canvas.boundingBox())!;
  const length = await page.evaluate('editorSampleLength') as number;
  const x = box.width * (third.start + third.end) / 2 / length;

  await canvas.click({ position: { x, y: box.height / 2 } });
  expect(await page.evaluate('[editor_in_point, editor_out_point]')).toEqual([third.start, third.end]);

  // Drag it to the first slot (CONGA)
  const slotBox = (await page.locator('#canvas_slot_7').boundingBox())!;
  await page.mouse.move(box.x + x, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(slotBox.x + slotBox.width / 2, slotBox.y + slotBox.height / 2, { steps: 20 });
  await page.mouse.up();
  const slot = await page.evaluate('({ name: bank[7].name, data: Array.from(bank[7].sampleData || []) })') as { name: string, data: number[] };
  expect(slot.name).toBe('Kit 3');
  const expected = await page.evaluate(`Array.from(editorSampleData.slice(${third.start}, ${third.end + 1}))`) as number[];
  expect(slot.data.slice(0, expected.length)).toEqual(expected);
  // The rest is the Luma-1's padding to a whole 1 KB
  expect(slot.data.length % 1024).toBe(0);
  expect(slot.data.slice(expected.length).every(b => b === 0)).toBe(true);
});

test('an edge can be dragged; double-click splits a sound, and on a shared edge joins two', async ({ page }) => {
  await loadMultisample(page);
  await page.click('#auto_chop_button');
  const canvas = page.locator('#editor_canvas');
  const box = (await canvas.boundingBox())!;
  const length = await page.evaluate('editorSampleLength') as number;
  const xOf = (s: number) => box.width * s / length;
  const regions = () => page.evaluate('JSON.parse(JSON.stringify(chopRegions))') as Promise<{ start: number, end: number }[]>;
  const before = await regions();
  const y = box.height / 2;

  // Drag the end of sound 1 to the right
  const endX = xOf(before[0].end + 1);
  await page.mouse.move(box.x + endX, box.y + y);
  await page.mouse.down();
  await page.mouse.move(box.x + endX + 20, box.y + y, { steps: 4 });
  await page.mouse.up();
  await page.evaluate('historyCheckpoint()');
  const moved = await regions();
  expect(moved[0].end).toBeGreaterThan(before[0].end + 100);
  expect(moved[0].end).toBeLessThan(moved[1].start); // stops short of the next sound
  expect(moved.length).toBe(before.length);

  // Split sound 3 in the middle
  const mid = Math.round((moved[2].start + moved[2].end) / 2);
  await canvas.dblclick({ position: { x: xOf(mid), y } });
  const split = await regions();
  expect(split.length).toBe(before.length + 1);
  expect(split[3].start).toBe(split[2].end + 1);
  expect(Math.abs(split[3].start - mid)).toBeLessThan(length / box.width * 2);
  // The new sound is selected, ready to drag to a slot
  expect(await page.evaluate('[editor_in_point, editor_out_point]')).toEqual([split[3].start, split[3].end]);

  // Undo puts it back as one; redo splits it again
  await page.evaluate('historyCheckpoint()');
  await page.click('#undo_button');
  expect((await regions()).length).toBe(before.length);
  await page.click('#redo_button');
  expect((await regions()).length).toBe(before.length + 1);

  // Double-click the shared edge: joined again
  await canvas.dblclick({ position: { x: xOf(split[3].start), y } });
  const joined = await regions();
  expect(joined.length).toBe(before.length);
  expect(joined[2]).toEqual({ start: split[2].start, end: split[3].end });
});

test('keys over the waveform: S splits, J joins, [ and ] move edges, Delete forgets, R finds them again', async ({ page }) => {
  await loadMultisample(page);
  await page.click('#auto_chop_button');
  const canvas = page.locator('#editor_canvas');
  const box = (await canvas.boundingBox())!;
  const length = await page.evaluate('editorSampleLength') as number;
  const hover = (s: number) => page.mouse.move(box.x + box.width * s / length, box.y + box.height / 2);
  const regions = () => page.evaluate('JSON.parse(JSON.stringify(chopRegions))') as Promise<{ start: number, end: number }[]>;
  const found = await regions();
  const perPixel = length / box.width;

  // S: split sound 3 where the mouse is
  const mid = Math.round((found[2].start + found[2].end) / 2);
  await hover(mid);
  await page.keyboard.press('s');
  let now = await regions();
  expect(now.length).toBe(found.length + 1);
  expect(Math.abs(now[3].start - mid)).toBeLessThan(perPixel * 2);

  // J: join it back
  await hover(now[2].start + 10);
  await page.keyboard.press('j');
  now = await regions();
  expect(now.length).toBe(found.length);
  expect(now[2]).toEqual(found[2]);

  // [ and ]: sound 2's start and end to the mouse
  const s2 = found[1];
  await hover(s2.start + 200);
  await page.keyboard.press('[');
  await hover(s2.end - 200);
  await page.keyboard.press(']');
  now = await regions();
  expect(Math.abs(now[1].start - (s2.start + 200))).toBeLessThan(perPixel * 2);
  expect(Math.abs(now[1].end - (s2.end - 200))).toBeLessThan(perPixel * 2);

  // Space: selects the sound under the mouse (and plays it)
  await hover(now[3].start + 50);
  await page.keyboard.press(' ');
  expect(await page.evaluate('[editor_in_point, editor_out_point]')).toEqual([now[3].start, now[3].end]);

  // Delete forgets the sound; the audio stays
  const audio = await page.evaluate('editorSampleLength');
  await page.keyboard.press('Delete');
  expect((await regions()).length).toBe(found.length - 1);
  expect(await page.evaluate('editorSampleLength')).toBe(audio);

  // R: found again from scratch
  await page.keyboard.press('r');
  expect(await regions()).toEqual(found);
});

test('Sensitivity and Silence: a gentler swell is found when Sensitivity is up', async ({ page }) => {
  await expect(page.locator('#chop_sliders')).toBeHidden();
  // A hit, then a second sound rising only about 8 dB out of its tail
  await page.evaluate(() => {
    const w = window as any, rate = 24000, n = rate;
    let seed = 3;
    const noise = () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;
    const u = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const level = 0.8 * Math.exp(-t / 0.15) + (t < 0.25 ? 0 : 0.25 * Math.min(1, (t - 0.25) / 0.05) * Math.exp(-(t - 0.3) / 0.3));
      u[i] = ~w.linear_to_ulaw(Math.round(noise() * level * 32767));
    }
    w.openInSampleEditor(u.buffer, 'Two.bin');
  });
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(24000);
  await page.click('#auto_chop_button');
  await expect(page.locator('#chop_sliders')).toBeVisible();
  await expect(page.locator('#chop_sensitivity_value')).toHaveText('5');
  expect(await page.evaluate('chopRegions.length')).toBe(1);

  await page.locator('#chop_sensitivity').fill('9');
  await expect(page.locator('#chop_sensitivity_value')).toHaveText('9');
  expect(await page.evaluate('editorChopRegions().length')).toBe(2);

  // Silence: a lower threshold (further below the peak) keeps quieter tails in their sound
  await page.locator('#chop_silence').fill('60');
  await expect(page.locator('#chop_silence_value')).toHaveText('-60 dB');
  expect(await page.evaluate('chopOptions().quietDb')).toBe(60);
});

test('the drag picture is just the part being dragged', async ({ page }) => {
  await loadMultisample(page);
  await page.click('#auto_chop_button');
  const r = await page.evaluate('chopRegions[2]') as { start: number, end: number };
  await page.evaluate(`editor_in_point = ${r.start}; editor_out_point = ${r.end}`);
  const width = await page.evaluate('selectionDragImage(240).width');
  expect(width).toBe(Math.max(40, Math.min(400, Math.round((r.end - r.start + 1) / 32))));
  await page.evaluate('resetRange()');
  expect(await page.evaluate('selectionDragImage(240).width')).toBe(400);
});

