import { test, expect, Page } from '@playwright/test';

// Luma-Mu mode's tabs: Sample Editor, Librarian, MIDI Editor (mu/midi/, for the PicoROM MIDI firmware)
// and Advanced (mu/advanced.html, PicoROM FW Update Mode, moved out of the Sample Editor).

const visibleTabs = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll('.tab_button')].filter(b => (b as HTMLElement).offsetParent).map(b => b.textContent));

test('Luma-Mu mode has MIDI Editor and Advanced tabs, last; Luma-1 mode has neither', async ({ page }) => {
  await page.goto('/luma1/');
  await page.selectOption('#device_mode', 'lumamu');
  const tabs = await visibleTabs(page);
  expect(tabs.slice(-2)).toEqual(['MIDI Editor', 'Advanced']);
  expect(tabs.indexOf('Librarian')).toBe(tabs.length - 3);

  // The Sample Editor no longer has the Advanced section
  await page.click('#sample_editor_tab_button');
  const mu = page.frameLocator('#lumamu_editor_frame');
  await expect(mu.locator('#program_picorom')).toBeAttached();
  await expect(mu.locator('#usb_boot_picorom')).toHaveCount(0);

  await page.selectOption('#device_mode', 'luma1');
  const luma1 = await visibleTabs(page);
  expect(luma1).not.toContain('MIDI Editor');
  expect(luma1).not.toContain('Advanced');
});

test('Advanced shows FW Update Mode and the note on the DAC firmware, sized to its page', async ({ page }) => {
  await page.goto('/luma1/');
  await page.selectOption('#device_mode', 'lumamu');
  // Not loaded until its tab opens
  expect(await page.locator('#mu_advanced_frame').getAttribute('src')).toBeNull();
  await page.click('#mu_advanced_tab_button');
  await expect(page.locator('#mu_advanced_tab')).toBeVisible();
  const adv = page.frameLocator('#mu_advanced_frame');
  await expect(adv.locator('#usb_boot_picorom')).toHaveText('PicoROM FW Update Mode');
  await expect(adv.locator('#advanced_page')).toContainText('original PicoROM firmware');
  await expect(adv.locator('#advanced_page')).toContainText('DAC firmware');
  // Leaving the DAC firmware: the voice-knob sequence right after power-on, with USB unplugged
  await expect(adv.locator('#advanced_page ol li')).toHaveCount(3);
  await expect(adv.locator('#advanced_page')).toContainText('0 → 7 → 0 → 7 → 5');
  await expect(adv.locator('#advanced_page')).toContainText('3 seconds');
  // Where the firmware files are, opening in a new tab
  const link = adv.locator('#mu_firmware_link');
  await expect(link).toHaveAttribute('href', 'https://github.com/Deftaudio/Luma/tree/main/Luma-mu');
  await expect(link).toHaveAttribute('target', '_blank');
  // The frame takes its page's height (not the 480 px default)
  await expect.poll(() => page.locator('#mu_advanced_frame').evaluate(f => parseInt((f as HTMLElement).style.height))).toBeLessThan(400);
  await expect(page.locator('#sample_editor_tab')).toBeHidden();
});

test('MIDI Editor shows the PicoROM MIDI firmware editor; switching to Luma-1 leaves the tab', async ({ page }) => {
  await page.goto('/luma1/');
  await page.selectOption('#device_mode', 'lumamu');
  await page.click('#mu_midi_tab_button');
  const midi = page.frameLocator('#mu_midi_frame');
  await expect(midi.locator('.tabs button')).toHaveText([/Samples/, /Bass/, /Drums/]);
  await expect(midi.locator('#readAll')).toBeAttached();
  // Embedded: no title of its own (the tab names it), and the frame is as tall as the editor
  await expect(midi.locator('h1')).toBeHidden();
  await expect.poll(() => page.locator('#mu_midi_frame').evaluate(f => parseInt((f as HTMLElement).style.height))).toBeGreaterThan(800);

  // What it needs: a PicoROM with the MIDI firmware; the link opens the Advanced tab
  const note = page.locator('#mu_midi_requirement');
  await expect(note).toContainText('PicoROM MIDI firmware');
  await expect(note).toContainText('EPROM');
  await expect(note).toContainText('DAC firmware');
  await note.locator('a', { hasText: 'Advanced' }).click();
  await expect(page.locator('#mu_advanced_tab')).toBeVisible();
  await page.click('#mu_midi_tab_button');

  await page.selectOption('#device_mode', 'luma1');
  await expect(page.locator('#mu_midi_tab')).toBeHidden();
  await expect(page.locator('#sample_editor_tab')).toBeVisible();
});
