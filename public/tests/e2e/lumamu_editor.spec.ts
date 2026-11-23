import { test, expect, Page } from '@playwright/test';

// The Luma-Mu editor (mu/index.html, in the Sample Editor tab in Luma-Mu mode):
// the same design language as the Luma-1 editor, with Auto Chop and the Drum Synth

const frame = (page: Page) => page.frameLocator('#lumamu_editor_frame');
// Runs code in the editor's window
const mu = (page: Page, code: string) => page.evaluate(c =>
  ((document.getElementById('lumamu_editor_frame') as HTMLIFrameElement).contentWindow as any).eval(c), code);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/luma1/');
  await page.selectOption('#device_mode', 'lumamu');
  await page.waitForFunction(() => {
    const f = document.getElementById('lumamu_editor_frame') as HTMLIFrameElement;
    return !!(f?.contentWindow as any)?.LumaMuBridge;
  });
  await expect(frame(page).locator('button.shell-storage:has-text("Load Sample")')).toBeVisible();
});

// Three hits with silence between them, at the Luma-Mu's rate, into the editor
async function loadThreeHits(page: Page) {
  await mu(page, `(() => {
    const rate = LUMA_REFERENCE_RATE, pcm = new Float32Array(rate);
    for (const start of [0.05, 0.4, 0.75]) {
      const at = Math.round(start * rate);
      for (let i = 0; i < rate * 0.1; i++) pcm[at + i] = Math.sin(i / 3) * Math.exp(-i / (rate * 0.02)) * 0.9;
    }
    loadEditorSound(LumaSound.create(pcm, rate), 'kit', 0);
  })()`);
}

test('uses the Luma-1 page\'s stylesheet and toggle buttons', async ({ page }) => {
  const f = frame(page);
  // The design language's tokens are there
  expect(await mu(page, `getComputedStyle(document.documentElement).getPropertyValue('--control-w').trim()`)).toBe('92px');
  for (const [id, off, on] of [['#loop_playback_button', 'Loop Off', 'Loop On'], ['#zero_crossing_snap_button', 'Snap Zero Off', 'Snap Zero On'], ['#emu_enable', 'Luma-Sim Off', 'Luma-Sim On']]) {
    await expect(f.locator(id)).toHaveText(off);
    if (id !== '#emu_enable') await loadThreeHits(page);
    await f.locator(id).click();
    await expect(f.locator(id)).toHaveText(on);
    await expect(f.locator(id)).toHaveClass(/loop_active/);
  }
  // Luma-Sim's knob shows to its right
  await expect(f.locator('#emu_controls')).toBeVisible();
  expect(await mu(page, 'lumaSimOn()')).toBe(true);
  // Write Bank to PicoROM is a red device button, as wide as two narrow controls
  const write = f.locator('#program_picorom');
  await expect(write).toHaveClass(/red_button/);
  expect((await write.boundingBox())!.width).toBeCloseTo(192, 0);
});

test('rows start in the same columns as the Luma-1 editor', async ({ page }) => {
  const f = frame(page);
  const right = async (sel: string) => { const b = await f.locator(sel).boundingBox(); return b!.x + b!.width; };
  const add = await right('#copy_selection_mu');
  expect(Math.abs(await right('#editor_crop_selection') - add)).toBeLessThan(1);
  expect(Math.abs(await right('#loop_playback_button') - add)).toBeLessThan(1);
  expect(Math.abs(await right('#read_picorom') - add)).toBeLessThan(1);
  // Sel Index, Pitch, Which Slot and Bank Name boxes line up
  const lefts = await Promise.all(['#in_point', '#editor_pitch', '#slotId_mu', '#bank_name_mu'].map(async s => (await f.locator(s).boundingBox())!.x));
  for (const x of lefts) expect(Math.abs(x - lefts[0])).toBeLessThan(1);
  // The logotype is the app's, in its tab bar, not the editor's own
  await expect(f.locator('.editor_logo')).toBeHidden();
  await expect(page.locator('.top-logo')).toBeVisible();
  // The frame shows the whole editor: the page scrolls, not the frame
  const sizes = await mu(page, `[document.documentElement.scrollHeight, innerHeight]`) as number[];
  expect(sizes[0]).toBeLessThanOrEqual(sizes[1] + 1);
});

test('turning on Luma-Sim or Auto Chop moves nothing', async ({ page }) => {
  const f = frame(page);
  const where = () => mu(page, `['.sample_toolbar', '#auto_chop_button', '#editor_percussion_panel']
    .map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.x, r.y]; })`);
  const before = await where();
  await f.locator('#emu_enable').click();
  await f.locator('#auto_chop_button').click();
  await expect(f.locator('#chop_sliders')).toBeVisible();
  expect(await where()).toEqual(before);
});

test('Auto Chop finds the sounds; a click selects one and a drag takes it to a slot', async ({ page }) => {
  const f = frame(page);
  await loadThreeHits(page);
  await f.locator('#auto_chop_button').click();
  await expect(f.locator('#auto_chop_button')).toHaveValue('Auto Chop On');
  await expect(f.locator('#app_status')).toHaveText('Found 3 sounds.');
  const regions = await mu(page, 'editorChopRegions()') as { start: number, end: number }[];
  expect(regions).toHaveLength(3);

  // Click the second sound: it's selected, and stays selected
  const canvas = f.locator('#editor_canvas');
  const box = (await canvas.boundingBox())!;
  const length = await mu(page, 'editorSampleLength') as number;
  const xOf = (s: number) => box.x + (s / length) * box.width;
  const mid = (regions[1].start + regions[1].end) / 2;
  await page.mouse.click(xOf(mid), box.y + box.height / 2);
  expect(await mu(page, '[editor_in_point, editor_out_point]')).toEqual([regions[1].start, regions[1].end]);

  // Drag it down to SLOT 3: the slot is named for its number
  const slot = (await f.locator('#canvas_slot_0').boundingBox())!; // SLOT 3 is slot id 0
  await page.mouse.move(xOf(mid), box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(xOf(mid), box.y + box.height + 40, { steps: 5 });
  await page.mouse.move(slot.x + slot.width / 2, slot.y + slot.height / 2, { steps: 10 });
  await page.mouse.up();
  expect(await mu(page, 'bank[0].name')).toBe('kit 2');
  expect(await mu(page, 'bank[0].sampleLength')).toBeGreaterThan(0);
});

test('Auto Chop: an edge drags, double-click splits, keys join', async ({ page }) => {
  const f = frame(page);
  await loadThreeHits(page);
  await f.locator('#auto_chop_button').click();
  const regions = await mu(page, 'editorChopRegions()') as { start: number, end: number }[];
  const box = (await f.locator('#editor_canvas').boundingBox())!;
  const length = await mu(page, 'editorSampleLength') as number;
  const xOf = (s: number) => box.x + (s / length) * box.width;

  // Drag the third sound's start 200 samples earlier
  const y = box.y + box.height / 2;
  await page.mouse.move(xOf(regions[2].start), y);
  await page.mouse.down();
  await page.mouse.move(xOf(regions[2].start - 200), y, { steps: 5 });
  await page.mouse.up();
  const moved = (await mu(page, 'chopRegions[2].start')) as number;
  expect(Math.abs(moved - (regions[2].start - 200))).toBeLessThan(length / box.width * 2);

  // Double-click in the middle of the first: two sounds
  await page.mouse.dblclick(xOf((regions[0].start + regions[0].end) / 2), y);
  expect(await mu(page, 'chopRegions.length')).toBe(4);
  // J over the first joins it with the next
  await page.mouse.move(xOf(regions[0].start + 10), y);
  await page.keyboard.press('j');
  expect(await mu(page, 'chopRegions.length')).toBe(3);
});

test('the Drum Synth makes a sound into the editor, one shots only', async ({ page }) => {
  const f = frame(page);
  await f.locator('#ds_toggle').click();
  await expect(f.locator('#ds_preset')).toBeVisible();
  // No LM-1 hi-hat loop here: it needs the Luma-1's HIHAT slot
  const presets = await f.locator('#ds_preset option').allTextContents();
  expect(presets).toContain('Snare');
  expect(presets).not.toContain('LM-1 Hihat');
  await expect(f.locator('#ds_type')).toHaveCount(0);

  // Always a whole 16 KB slot: no Length control
  await expect(f.locator('#ds_length')).toHaveCount(0);
  await f.locator('#ds_preset').selectOption('Snare');
  await expect(f.locator('#sample_name_mu')).toHaveValue('snare');
  expect(await mu(page, 'editorSampleLength')).toBe(16384);

  // Replacing a sound of yours is one step for Undo; adjusting the synth isn't more
  await loadThreeHits(page);
  await f.locator('#ds_generate').click();
  await f.locator('#ds_preset').selectOption('Tom');
  await expect(f.locator('#sample_name_mu')).toHaveValue('tom');
  await f.locator('#editor_undo').click();
  await expect(f.locator('#sample_name_mu')).toHaveValue('kit');
});

test('Load Sample and Save Sample open the shell\'s dialog', async ({ page }) => {
  const f = frame(page);
  const save = f.locator('#shell_save_sample');
  await expect(save).toBeDisabled();
  await loadThreeHits(page);
  await expect(save).toBeEnabled();
  await save.click();
  const dialog = page.locator('.drive-dialog');
  await expect(dialog.locator('.drive-dialog-title')).toHaveText('Save Sample');
  await page.keyboard.press('Escape');
  await f.locator('button.shell-storage:has-text("Load Sample")').click();
  await expect(dialog.locator('.drive-dialog-title')).toHaveText('Load Sample');
});

// A raw .bin of length bytes, from a decaying tone written as format
function rawBin(length: number, format: 'pcm_s8' | 'pcm_u8') {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const v = Math.round(Math.sin(i / 7) * Math.exp(-(i % 8192) / 1500) * 120);
    bytes[i] = format === 'pcm_s8' ? (v + 256) & 255 : v + 128;
  }
  return Array.from(bytes);
}
const openFile = (page: Page, bytes: number[], name: string) => page.evaluate(([b, n]) => {
  const w = (document.getElementById('lumamu_editor_frame') as HTMLIFrameElement).contentWindow as any;
  return w.importFiles([new File([new Uint8Array(b as number[])], n as string)]);
}, [bytes, name] as const);

test('a raw .bin of any size opens in the editor, read in the format it was written in', async ({ page }) => {
  const f = frame(page);
  // 66 KB of signed 8-bit PCM
  expect(await openFile(page, rawBin(66 * 1024, 'pcm_s8'), 'loop.bin')).toBe(true);
  expect(await mu(page, 'editorSampleLength')).toBe(66 * 1024);
  await expect(f.locator('#binaryFormat')).toBeEnabled();
  await expect(f.locator('#binaryFormat')).toHaveValue('pcm_s8');
  const peak = (await mu(page, 'Math.max(...editorSound.pcm.subarray(0, 2000).map(Math.abs))')) as number;
  expect(peak).toBeGreaterThan(0.8); // read right: the tone, not noise near full scale at every quiet sample
  expect(peak).toBeLessThan(1);

  // Raw Sample Format reads it again
  await f.locator('#binaryFormat').selectOption('pcm_u8');
  expect(await mu(page, 'rawSample.format')).toBe('pcm_u8');
  await expect(f.locator('#binaryFormat')).toHaveValue('pcm_u8');

  // Unsigned PCM is recognized too; a sound that didn't come from a .bin has no format
  await openFile(page, rawBin(5000, 'pcm_u8'), 'hit.bin');
  await expect(f.locator('#binaryFormat')).toHaveValue('pcm_u8');
  await loadThreeHits(page);
  await expect(f.locator('#binaryFormat')).toBeDisabled();
});

test('every slot is 16 KB of 8-bit uLaw, a shorter sound ending in silence', async ({ page }) => {
  await openFile(page, rawBin(66 * 1024, 'pcm_s8'), 'loop.bin');
  // Select 4,000 samples and add them to SLOT 3
  await mu(page, 'editor_in_point = 0; editor_out_point = 3999; updateStatusBar()');
  await frame(page).locator('#slotId_mu').selectOption({ label: 'SLOT 3' });
  await frame(page).locator('#copy_selection_mu').click();
  const slot = await mu(page, `(() => { const s = bank[0]; return { length: s.sampleData.length, sampleLength: s.sampleLength,
    sound: s.soundLength, tail: Array.from(new Set(s.sampleData.subarray(4000))), first: s.sampleData[10], silence: slotBytes(new Uint8Array([0]))[1] }; })()`) as any;
  expect(slot.length).toBe(16384);
  expect(slot.sampleLength).toBe(16384);
  expect(slot.sound).toBe(4000);
  expect(slot.tail).toEqual([slot.silence]); // uLaw silence after the sound
  // The ROM image holds it at full length
  expect(await mu(page, 'buildMuRomBank().length')).toBe(131072);
  // A .bin dropped on a slot is converted there too
  await page.evaluate((b) => {
    const w = (document.getElementById('lumamu_editor_frame') as HTMLIFrameElement).contentWindow as any;
    return w.importFiles([new File([new Uint8Array(b)], 'short.bin')], 6);
  }, rawBin(3000, 'pcm_u8'));
  expect(await mu(page, '[bank[6].sampleData.length, bank[6].soundLength, bank[6].name]')).toEqual([16384, 3000, 'short']);
});
