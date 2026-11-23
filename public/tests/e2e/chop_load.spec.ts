import { test, expect, Page } from '@playwright/test';

// Loading a sound into the Sample Editor as a chop: it goes after what's there as a chop
// of its own (Auto Chop on), and a chop dragged along the waveform moves there.
// Or Replace, which loads it in place of what's there, as before.

// A 16-bit mono WAV of a decaying tone
function wav(frames: number, rate: number, freq: number): number[] {
  const b = Buffer.alloc(44 + frames * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + frames * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) b.writeInt16LE(Math.round(Math.sin(i * freq) * Math.exp(-i / (frames / 4)) * 26000), 44 + i * 2);
  return Array.from(b);
}

// A .bin: n bytes counting up from v, so where each part went can be found
const bin = (n: number, v: number) => Array.from({ length: n }, (_, i) => (v + i * 7) & 0xff);

const open = (page: Page, bytes: number[], name: string, choice?: string) =>
  page.evaluate(([b, n, c]) => (window as any).openInSampleEditor(new Uint8Array(b as number[]).buffer, n, c),
    [bytes, name, choice] as const);
const state = (page: Page) => page.evaluate(() => {
  const ev = (0, eval);
  return {
    length: ev('editorSampleLength') as number, chop: ev('chopEnabled') as boolean,
    regions: ev('chopRegions') as { start: number, end: number }[],
    sel: [ev('editor_in_point'), ev('editor_out_point')] as number[],
    name: (document.getElementById('sample_name') as HTMLInputElement).value,
  };
});
const bytes = (page: Page) => page.evaluate(() => Array.from((0, eval)('editorSampleData').subarray(0, (0, eval)('editorSampleLength'))) as number[]);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/luma1/');
  await page.selectOption('#sample_rate_picker', '24000');
});

test('Add as Chop puts the sound after what\'s there, as a chop of its own; Replace replaces it', async ({ page }) => {
  await open(page, wav(3000, 24000, 0.05), 'Kick.wav');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(3000);
  expect((await state(page)).chop).toBe(false);
  await open(page, wav(2000, 24000, 0.3), 'Snare.wav', 'chop');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(5000);
  let s = await state(page);
  expect(s.chop).toBe(true);
  await expect(page.locator('#auto_chop_button')).toHaveValue('Auto Chop On');
  expect(s.regions.length).toBeGreaterThanOrEqual(2);
  expect(s.regions[s.regions.length - 1]).toEqual({ start: 3000, end: 4999 }); // the whole sound, not what Auto Chop would find
  expect(s.regions[0].start).toBeLessThan(3000);
  expect(s.sel).toEqual([3000, 4999]); // selected, to play or drag
  expect(s.name).toBe('Kick'); // the editor's name stays
  await expect(page.locator('.drive-toast').last()).toContainText(`Added as chop ${s.regions.length}`);
  // At another rate it's made the editor's, so it keeps its pitch: 2000 frames at 48 kHz are 1000 at 24 kHz
  await open(page, wav(2000, 48000, 0.3), 'Hat.wav', 'chop');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(6000);
  s = await state(page);
  expect(s.regions[s.regions.length - 1]).toEqual({ start: 5000, end: 5999 });
  expect(await page.inputValue('#sample_rate_picker')).toBe('24000');
  // Replace: just this one, as before
  await open(page, wav(1500, 24000, 0.1), 'Tom.wav', 'replace');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1500);
  expect((await state(page)).name).toBe('Tom');
});

test('the chops already there, edited by hand, stay as they were', async ({ page }) => {
  await open(page, bin(1000, 0x20), 'A.bin');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1000);
  await page.click('#auto_chop_button');
  await page.evaluate(() => { (0, eval)('chopRegions = [{start: 0, end: 399}, {start: 400, end: 999}]'); });
  await open(page, bin(500, 0x40), 'B.bin', 'chop');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1500);
  expect((await state(page)).regions).toEqual([{ start: 0, end: 399 }, { start: 400, end: 999 }, { start: 1000, end: 1499 }]);
  // With nothing in the editor, it's the only chop
  await page.reload();
  await open(page, bin(700, 0x30), 'C.bin', 'chop');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(700);
  const s = await state(page);
  expect(s.chop).toBe(true);
  expect(s.regions).toEqual([{ start: 0, end: 699 }]);
  expect(s.name).toBe('C');
});

test('a chop moves to where it\'s dropped; the others close up and make room; Undo puts it back', async ({ page }) => {
  await open(page, bin(1000, 0x11), 'A.bin');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1000);
  await open(page, bin(600, 0x22), 'B.bin', 'chop');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1600);
  await open(page, bin(400, 0x33), 'C.bin', 'chop');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(2000);
  // (A's chops, as Auto Chop finds them, may be more than one: only where B and C are matters)
  await page.evaluate(() => (0, eval)('chopRegions = [{start: 0, end: 999}, {start: 1000, end: 1599}, {start: 1600, end: 1999}]'));
  expect((await state(page)).regions).toEqual([{ start: 0, end: 999 }, { start: 1000, end: 1599 }, { start: 1600, end: 1999 }]);
  await page.waitForTimeout(600); // the step settles
  const before = await bytes(page);

  // Drag C (selected, it was just added) to the left part of A
  const box = (await page.locator('#editor_canvas').boundingBox())!;
  const xOf = (s: number) => box.x + (s / 2000) * box.width;
  await page.mouse.move(xOf(1800), box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(xOf(1700), box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(xOf(200), box.y + box.height / 2, { steps: 8 });
  expect(await page.evaluate('chopMoveTo')).toBe(0); // the marker shows where it goes
  await page.mouse.up();
  await expect.poll(() => page.evaluate('chopRegions')).toEqual([{ start: 0, end: 399 }, { start: 400, end: 1399 }, { start: 1400, end: 1999 }]);
  const after = await bytes(page);
  expect(after.slice(0, 400)).toEqual(before.slice(1600));
  expect(after.slice(400, 1400)).toEqual(before.slice(0, 1000));
  expect(after.slice(1400)).toEqual(before.slice(1000, 1600));
  expect((await state(page)).sel).toEqual([0, 399]); // it's still selected
  expect(await page.evaluate('chopMoveFrom')).toBe(-1);
  expect(await page.evaluate('editorCanvasMouseIsDown')).toBe(false); // the drag took the mouse-up
  await page.waitForTimeout(600); // the move is a step of its own

  // In code: the first to after the last, then one onto itself (nothing)
  expect(await page.evaluate('chopMove(0, 3)')).toBe(true);
  expect((await state(page)).regions).toEqual([{ start: 0, end: 999 }, { start: 1000, end: 1599 }, { start: 1600, end: 1999 }]);
  expect(await bytes(page)).toEqual(before);
  expect(await page.evaluate('chopMove(1, 2)')).toBe(false);

  // Undo: back to the drag, then to before it
  await page.waitForTimeout(600);
  await page.click('#undo_button');
  expect(await bytes(page)).toEqual(after);
  await page.click('#undo_button');
  expect(await bytes(page)).toEqual(before);
  expect((await state(page)).regions).toEqual([{ start: 0, end: 999 }, { start: 1000, end: 1599 }, { start: 1600, end: 1999 }]);
});

test('silence between chops stays where it is when one moves', async ({ page }) => {
  await open(page, bin(1000, 0x11), 'A.bin');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1000);
  await page.click('#auto_chop_button');
  // A (0..299), silence, B (500..799), silence, C (900..999)
  await page.evaluate(() => (0, eval)('chopRegions = [{start: 0, end: 299}, {start: 500, end: 799}, {start: 900, end: 999}]'));
  const data = await bytes(page);
  expect(await page.evaluate('chopMove(2, 0)')).toBe(true);
  expect(await page.evaluate('chopRegions')).toEqual([{ start: 0, end: 99 }, { start: 100, end: 399 }, { start: 600, end: 899 }]);
  const moved = await bytes(page);
  expect(moved.slice(0, 100)).toEqual(data.slice(900, 1000));
  expect(moved.slice(100, 400)).toEqual(data.slice(0, 300));
  expect(moved.slice(400, 600)).toEqual(data.slice(300, 500));
  expect(moved.slice(900)).toEqual(data.slice(800, 900));
});

test('Load Sample asks Replace or Add as Chop when there\'s a sound in the editor, and remembers', async ({ page }) => {
  await page.click('input[value="Load Sample"]');
  await expect(page.locator('.drive-dialog')).toBeVisible();
  await expect(page.locator('.drive-load-choice')).toHaveCount(0); // nothing to add it to
  await page.keyboard.press('Escape');
  await open(page, bin(800, 0x20), 'A.bin');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(800);
  await page.click('input[value="Load Sample"]');
  const choice = page.locator('.drive-load-choice');
  await expect(choice).toHaveValue('replace');
  await expect(choice.locator('option')).toHaveText(['Replace', 'Add']);
  await expect(page.locator('.drive-choice-note')).toHaveText('Replace buffer with loaded file(s) or Add files as Chop(s).');
  await choice.selectOption('chop');
  // This Computer: Choose File, picked as the system dialog would
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.drive-dialog button', { hasText: 'Choose File' }).click();
  await (await chooser).setFiles({ name: 'B.bin', mimeType: 'application/octet-stream', buffer: Buffer.from(bin(300, 0x40)) });
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1100);
  expect((await state(page)).regions.at(-1)).toEqual({ start: 800, end: 1099 });
  await page.click('input[value="Load Sample"]');
  await expect(page.locator('.drive-load-choice')).toHaveValue('chop');
  await page.keyboard.press('Escape');
});

test('a file dropped on the bottom half of the middle is added as a chop; the top half replaces', async ({ page }) => {
  await open(page, bin(800, 0x20), 'A.bin');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(800);
  const drop = (y: number, type: string) => page.evaluate(([y, type]) => {
    const el = document.querySelector('.editor_waveform')!;
    const canvas = document.getElementById('editor_canvas')!.getBoundingClientRect();
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(300).fill(0x40)], 'B.bin'));
    el.dispatchEvent(new DragEvent(type as string, { bubbles: true, cancelable: true, dataTransfer: dt,
      clientX: canvas.left + canvas.width / 2, clientY: canvas.top + canvas.height * (y as number) }));
    return (0, eval)('currentDropZone');
  }, [y, type] as const);
  expect(await drop(0.25, 'dragover')).toBe('center');
  expect(await drop(0.75, 'dragover')).toBe('chop');
  await drop(0.75, 'drop');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1100);
  expect((await state(page)).regions.at(-1)).toEqual({ start: 800, end: 1099 });
  expect((await state(page)).name).toBe('A');
  await drop(0.25, 'drop');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(300);
});

// Several files picked at once: each becomes a chop of its own, in the order picked.
// Add as Chop keeps what's there; Replace (or an empty editor) starts over with them.
const pickFiles = async (page: Page, choice: string | null, files: { name: string, bytes: number[] }[]) => {
  await page.click('input[value="Load Sample"]');
  if (choice) await page.locator('.drive-load-choice').selectOption(choice);
  else await expect(page.locator('.drive-load-choice')).toHaveCount(0);
  await expect(page.locator('.drive-dialog .drive-local')).toContainText('To load several, select them all in the file chooser');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.drive-dialog button', { hasText: 'Choose File' }).click();
  const fc = await chooser;
  expect(fc.isMultiple()).toBe(true);
  await fc.setFiles(files.map(f => ({ name: f.name, mimeType: 'application/octet-stream', buffer: Buffer.from(f.bytes) })));
};
const three = [{ name: 'Kick.bin', bytes: bin(300, 0x10) }, { name: 'Snare.wav', bytes: wav(400, 24000, 0.3) }, { name: 'Hat.bin', bytes: bin(500, 0x50) }];

test('several files with Add as Chop: each a chop of its own, after the chops already there', async ({ page }) => {
  await open(page, bin(800, 0x20), 'Loop.bin');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(800);
  await page.click('#auto_chop_button');
  await page.evaluate(() => (0, eval)('chopRegions = [{start: 0, end: 349}, {start: 350, end: 799}]'));
  await pickFiles(page, 'chop', three);
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(2000);
  const s = await state(page);
  expect(s.regions).toEqual([{ start: 0, end: 349 }, { start: 350, end: 799 },
    { start: 800, end: 1099 }, { start: 1100, end: 1499 }, { start: 1500, end: 1999 }]);
  expect(s.name).toBe('Loop');
  await expect(page.locator('.drive-toast').last()).toHaveText('Loaded 3 sounds as chops, after what was there');
});

test('several files with Replace, or into an empty editor: they replace what\'s there, each a chop', async ({ page }) => {
  await open(page, bin(800, 0x20), 'Loop.bin');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(800);
  await pickFiles(page, 'replace', three);
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1200);
  let s = await state(page);
  expect(s.chop).toBe(true);
  expect(s.regions).toEqual([{ start: 0, end: 299 }, { start: 300, end: 699 }, { start: 700, end: 1199 }]);
  expect(s.name).toBe('Kick'); // the first one's
  await expect(page.locator('.drive-toast').last()).toHaveText('Loaded 3 sounds as chops');
  // Empty editor: no menu, the same
  await page.evaluate(() => { (0, eval)('editorSampleData = null; editorSampleLength = 0; chopEnabled = false; chopShowButton(); drawEditorCanvas()'); });
  await pickFiles(page, null, three.slice(0, 2));
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(700);
  s = await state(page);
  expect(s.regions).toEqual([{ start: 0, end: 299 }, { start: 300, end: 699 }]);
  // One file with Replace is a plain Replace, as before (Auto Chop, on now, finds its sounds)
  await pickFiles(page, 'replace', three.slice(2));
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(500);
  expect((await state(page)).name).toBe('Hat');
});

test('several files dropped: the bottom half adds them as chops, the top half replaces with them', async ({ page }) => {
  await open(page, bin(800, 0x20), 'Loop.bin');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(800);
  const drop = (y: number, type: string) => page.evaluate(([y, type]) => {
    const el = document.querySelector('.editor_waveform')!;
    const canvas = document.getElementById('editor_canvas')!.getBoundingClientRect();
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(300).fill(0x40)], 'B.bin'));
    dt.items.add(new File([new Uint8Array(200).fill(0x60)], 'C.bin'));
    // At the far left: with several files there are no Insert/Append zones
    el.dispatchEvent(new DragEvent(type as string, { bubbles: true, cancelable: true, dataTransfer: dt,
      clientX: canvas.left + 10, clientY: canvas.top + canvas.height * (y as number) }));
    return (0, eval)('currentDropZone');
  }, [y, type] as const);
  expect(await drop(0.25, 'dragover')).toBe('center');
  expect(await drop(0.75, 'dragover')).toBe('chop');
  await drop(0.75, 'drop');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1300);
  expect((await state(page)).regions.slice(-2)).toEqual([{ start: 800, end: 1099 }, { start: 1100, end: 1299 }]);
  await drop(0.25, 'drop');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(500);
  expect((await state(page)).regions).toEqual([{ start: 0, end: 299 }, { start: 300, end: 499 }]);
});

test('turning Auto Chop off selects the whole sound again', async ({ page }) => {
  await open(page, bin(1000, 0x11), 'A.bin');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1000);
  await open(page, bin(400, 0x22), 'B.bin', 'chop');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1400);
  expect((await state(page)).sel).toEqual([1000, 1399]); // the new chop
  await page.click('#auto_chop_button');
  await expect(page.locator('#auto_chop_button')).toHaveValue('Auto Chop Off');
  expect((await state(page)).sel).toEqual([0, 1399]);
  await expect(page.locator('#in_point')).toHaveValue('0');
  await expect(page.locator('#out_point')).toHaveValue('1399');
});
