import { test, expect, Page } from '@playwright/test';

// Undo and redo in the Sample Editor

async function loadRamp(page: Page, name = 'ramp.bin') {
  const bytes = Array.from({ length: 4096 }, (_, i) => (i * 7) & 0xff);
  await page.evaluate(([b, n]) => (window as any).openInSampleEditor(new Uint8Array(b as number[]).buffer, n), [bytes, name]);
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(4096);
  return bytes;
}

const editorBytes = (page: Page) => page.evaluate('Array.from(editorSampleData || [])') as Promise<number[]>;
// Waits for the change to settle into a step
const settle = (page: Page) => page.evaluate('historyCheckpoint()');

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/luma1/');
});

test('undo and redo an edit, several levels deep', async ({ page }) => {
  await expect(page.locator('#undo_button')).toBeDisabled();
  const original = await loadRamp(page);
  await settle(page);

  // Zero the first half, then reverse
  await page.evaluate('editor_in_point = 0; editor_out_point = 2047');
  await page.selectOption('#function_picker', 'Zero Range');
  await settle(page);
  const zeroed = await editorBytes(page);
  expect(zeroed.slice(0, 2048).every(b => b === 0)).toBe(true);
  await page.selectOption('#function_picker', 'Reverse');
  await settle(page);
  const reversed = await editorBytes(page);

  await page.click('#undo_button');
  expect(await editorBytes(page)).toEqual(zeroed);
  await page.click('#undo_button');
  expect(await editorBytes(page)).toEqual(original);
  await expect(page.locator('#redo_button')).toBeEnabled();

  await page.click('#redo_button');
  expect(await editorBytes(page)).toEqual(zeroed);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  expect(await editorBytes(page)).toEqual(reversed);
  await expect(page.locator('#redo_button')).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+z');
  expect(await editorBytes(page)).toEqual(zeroed);

  // A new change after undo drops the redo steps
  await page.selectOption('#function_picker', 'Clear');
  await settle(page);
  await expect(page.locator('#redo_button')).toBeDisabled();
});

test('undo a drag from the editor to a slot', async ({ page }) => {
  await loadRamp(page);
  await settle(page);
  await page.evaluate('copyWaveFormBetweenSlots(255, 7)');
  await settle(page);
  expect(await page.evaluate('bank[7].sampleLength')).toBe(4096);
  await page.click('#undo_button');
  expect(await page.evaluate('bank[7].sampleData')).toBeNull();
  await page.click('#redo_button');
  expect(await page.evaluate('bank[7].sampleLength')).toBe(4096);
});

test('the hi-hat: undo Flatten, and Original goes back to what was dropped there', async ({ page }) => {
  await loadRamp(page);
  await page.evaluate('copyWaveFormBetweenSlots(255, DRUM_HIHAT)');
  await settle(page);
  const dropped = await page.evaluate('Array.from(bank[DRUM_HIHAT].sampleData)');
  await expect(page.locator('#hh_revert')).toBeDisabled();

  await page.click('#hh_flatten');
  await settle(page);
  await page.locator('#hh_level').fill('40');
  await settle(page);
  const flattened40 = await page.evaluate('Array.from(bank[DRUM_HIHAT].sampleData)');
  expect(flattened40).not.toEqual(dropped);

  await page.click('#hh_revert');
  await expect(page.locator('#hh_flatten')).toHaveValue('Flatten Off');
  expect(await page.evaluate('Array.from(bank[DRUM_HIHAT].sampleData)')).toEqual(dropped);
  await settle(page);

  // Undo brings back the flattened sample and its settings
  await page.click('#undo_button');
  expect(await page.evaluate('Array.from(bank[DRUM_HIHAT].sampleData)')).toEqual(flattened40);
  await expect(page.locator('#hh_flatten')).toHaveValue('Flatten On');
  await expect(page.locator('#hh_level')).toHaveValue('40');
  // and moving a slider flattens from the original, not from the flattened sample
  await page.locator('#hh_level').fill('60');
  await page.locator('#hh_level').fill('40');
  expect(await page.evaluate('Array.from(bank[DRUM_HIHAT].sampleData)')).toEqual(flattened40);
});

test('Cmd/Ctrl-Z in a text field is the field\'s own undo', async ({ page }) => {
  await loadRamp(page);
  await settle(page);
  await page.selectOption('#function_picker', 'Reverse');
  await settle(page);
  const reversed = await editorBytes(page);
  await page.locator('#bank_name').fill('Kit');
  await page.locator('#bank_name').press('ControlOrMeta+z');
  expect(await editorBytes(page)).toEqual(reversed);
});

test('Back stays in the app; leaving after a change asks first', async ({ page }) => {
  await page.goBack();
  await expect(page).toHaveURL(/\/luma1\/$/);
  await expect(page.locator('.drive-toast')).toContainText("Back doesn't leave Luma Tools");
  await expect(page.locator('#sample_editor_tab')).toBeVisible();

  await loadRamp(page);
  await settle(page);
  const dialog = page.waitForEvent('dialog');
  page.close({ runBeforeUnload: true });
  const d = await dialog;
  expect(d.type()).toBe('beforeunload');
  await d.accept();
});

