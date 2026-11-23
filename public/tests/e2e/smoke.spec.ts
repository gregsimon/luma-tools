import { test, expect } from '@playwright/test';

test('has title', async ({ page }) => {
  await page.goto('/luma1/');
  await expect(page).toHaveTitle(/Luma-1 Tools/);
});

test('can switch modes', async ({ page }) => {
  await page.goto('/luma1/');
  
  const modeSelect = page.locator('#device_mode');
  await modeSelect.selectOption('lumamu');
  
  await expect(page).toHaveTitle(/Luma-Mu Tools/);
  await expect(page.locator('#lumamu_editor_frame')).toBeVisible();
  await expect(page.locator('#luma1_sample_editor')).toBeHidden();
  await expect(page.frameLocator('#lumamu_editor_frame').locator('#bank_title')).toHaveText('Voice Bank');
});

test('starts without Web MIDI, as when opened by an address other than localhost', async ({ page }) => {
  // http://192.168.… isn't a secure page, so the browser has no navigator.requestMIDIAccess
  await page.addInitScript(() => { delete (Navigator.prototype as any).requestMIDIAccess; });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/luma1/');
  expect(await page.evaluate('typeof navigator.requestMIDIAccess')).toBe('undefined');
  await page.click('#pattern_editor_tab_button');
  await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
  // The Pattern Editor started: Space plays and stops
  await page.keyboard.press('Space');
  expect(await page.evaluate('seqPlaying')).toBe(true);
  await page.keyboard.press('Space');
  expect(await page.evaluate('seqPlaying')).toBe(false);
  expect(errors).toEqual([]);
});
