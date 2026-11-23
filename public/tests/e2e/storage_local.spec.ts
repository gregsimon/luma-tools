import { test, expect, Page } from '@playwright/test';

// The Load/Save dialog's This Computer location, without signing in to Google.
// The browser's save and folder dialogs are stubbed; without them, saves download.

async function stubSaveDialogs(page: Page) {
  await page.addInitScript(() => {
    const saved: any[] = [];
    (window as any).savedFiles = saved;
    const fileHandle = (name: string) => ({
      name,
      createWritable: async () => ({
        write: async (blob: Blob) => { saved.push({ name, bytes: Array.from(new Uint8Array(await blob.arrayBuffer())) }); },
        close: async () => {}
      })
    });
    (window as any).showSaveFilePicker = async (options: any) => fileHandle(options.suggestedName);
    (window as any).showDirectoryPicker = async () => ({ getFileHandle: async (name: string) => fileHandle(name) });
  });
}

// A 16-bit mono WAV with a short ramp
function wavFile(samples = 64): Buffer {
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE((i - samples / 2) * 500, i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24000, 24); header.writeUInt32LE(48000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const dialog = (page: Page) => page.locator('.drive-dialog');

async function saveInDialog(page: Page, format?: string) {
  await expect(dialog(page).locator('.drive-path')).toHaveText('This Computer');
  if (format) await dialog(page).locator('.drive-format').selectOption({ label: format });
  await dialog(page).locator('.drive-primary:has-text("Save")').click();
  await expect(dialog(page)).toHaveCount(0);
}

async function loadInDialog(page: Page, file: { name: string, mimeType: string, buffer: Buffer }) {
  const chooser = page.waitForEvent('filechooser');
  await dialog(page).locator('.drive-tool:has-text("Choose File")').click();
  await (await chooser).setFiles(file);
  await expect(dialog(page)).toHaveCount(0);
}

test.describe('Load/Save on This Computer', () => {
  test.beforeEach(async ({ page }) => {
    await stubSaveDialogs(page);
    await page.goto('/luma1/');
  });

  test('the dialog starts on This Computer until Drive is connected', async ({ page }) => {
    await page.click('#luma1_controls input[value="Save Bank"]');
    await expect(dialog(page).locator('.drive-dialog-title')).toHaveText('Save Bank');
    await expect(dialog(page).locator('.drive-sidebar-item')).toHaveText(['This Computer', 'LumaTools']);
    await expect(dialog(page).locator('.drive-sidebar-item.selected')).toHaveText('This Computer');
    // Drive asks to connect first
    await dialog(page).locator('.drive-sidebar-item:has-text("LumaTools")').click();
    await expect(dialog(page).locator('.drive-tool:has-text("Connect to Google Drive")')).toBeVisible();
    await expect(dialog(page).locator('.drive-primary')).toBeDisabled();
    await page.keyboard.press('Escape');
  });

  test('Librarian: Load is enabled for what the chosen file can be; Save when there is something to save', async ({ page }) => {
    await page.click('#librarian_tab_button');
    const librarian = page.locator('#librarian_content');
    const button = (label: string) => librarian.locator(`input[value="${label}"]`);
    const labels = await librarian.locator('.drive-librarian-actions input').evaluateAll(els => els.map(el => (el as HTMLInputElement).value));
    expect(labels).toEqual(['Load Sample', 'Add as Chop', 'Load Bank', 'Load Patterns', 'Save Sample', 'Save Bank', 'Save Patterns']);

    // Nothing chosen: no Load; nothing in the editors but a bank
    for (const label of ['Load Sample', 'Add as Chop', 'Load Bank', 'Load Patterns', 'Save Sample', 'Save Patterns']) await expect(button(label)).toBeDisabled();
    await expect(button('Save Bank')).toBeEnabled();

    // The browser starts on This Computer; Google Drive asks to connect
    await expect(librarian.locator('.drive-sidebar-item.selected')).toHaveText('This Computer');
    await librarian.locator('.drive-sidebar-item:has-text("LumaTools")').click();
    await expect(librarian.locator('.drive-tool:has-text("Connect to Google Drive")')).toBeVisible();
    await librarian.locator('.drive-sidebar-item:has-text("This Computer")').click();

    // A chosen WAV can only be a sample
    let chooser = page.waitForEvent('filechooser');
    await librarian.locator('.drive-tool:has-text("Choose File")').click();
    await (await chooser).setFiles({ name: 'ramp.wav', mimeType: 'audio/wav', buffer: wavFile() });
    await expect(librarian.locator('.drive-preview-name')).toHaveText('ramp.wav');
    await expect(button('Load Sample')).toBeEnabled();
    await expect(button('Add as Chop')).toBeDisabled(); // nothing in the editor to add it to
    await expect(button('Load Bank')).toBeDisabled();
    await expect(button('Load Patterns')).toBeDisabled();

    // An 8 KB .bin is RAM (or maybe a sound); loading it fills the Pattern Editor
    const ram = Buffer.from(await page.evaluate('Array.from(Uint8Array.from(atob(LUMA_DEFAULT_RAM.base64), c => c.charCodeAt(0)))') as number[]);
    chooser = page.waitForEvent('filechooser');
    await librarian.locator('.drive-tool:has-text("Choose File")').click();
    await (await chooser).setFiles({ name: 'Local.bin', mimeType: 'application/octet-stream', buffer: ram });
    await expect(button('Load Patterns')).toBeEnabled();
    await expect(button('Load Sample')).toBeEnabled();
    await expect(button('Load Bank')).toBeDisabled();
    await button('Load Patterns').click();
    await expect(page.locator('#seqRamName')).toHaveText('Local');

    // Now there's RAM to save
    await page.click('#librarian_tab_button');
    await expect(button('Save Patterns')).toBeEnabled();
  });

  test('Save RAM writes the RAM, including grid edits', async ({ page }) => {
    // Load the default bank, then edit pattern 00 without writing it into its slot
    await page.click('#pattern_editor_tab_button');
    await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
    await page.locator('#seqc_0_1').click();

    await page.click('#pattern_editor_tab input[value="Save Patterns"]');
    await expect(dialog(page).locator('.drive-save-name')).toHaveValue('Pseudo-Factory Patts');
    await expect(dialog(page).locator('.drive-format')).toHaveCount(0); // only one format
    await saveInDialog(page);
    await expect(page.locator('.drive-toast')).toHaveText('Saved Pseudo-Factory Patts.bin to your computer');
    const [saved] = await page.evaluate('savedFiles') as any[];
    expect(saved.name).toBe('Pseudo-Factory Patts.bin');
    // the 8 KB, then the magic number and the playback controls (pattern_playback_block.spec.ts)
    expect(saved.bytes.slice(0, 8192)).toEqual(await page.evaluate('Array.from(ram_dump)'));
    expect(saved.bytes.slice(8192, 8196)).toEqual([0x69, 0x69, 0x80, 0x08]);
    const pattern00 = await page.evaluate(
      (bytes) => (window as any).seqDecodePatternBytes((window as any).seqAnalyzeRam(new Uint8Array(bytes.slice(0, 8192)))[0].bytes).grid[0][1], saved.bytes);
    expect(pattern00).toBe(await page.evaluate('seqSteps[0][1]'));
  });

  test('Save Bank writes a zip or a ROM image', async ({ page }) => {
    await page.fill('#bank_name', 'My Kit');
    await page.click('#luma1_controls input[value="Save Bank"]');
    await expect(dialog(page).locator('.drive-save-name')).toHaveValue('My Kit');
    await saveInDialog(page);
    await expect(page.locator('.drive-toast')).toHaveText('Saved My Kit.zip to your computer');

    await page.click('#luma1_controls input[value="Save Bank"]');
    await saveInDialog(page, 'ROM image (.bin)');
    await expect(page.locator('.drive-toast').last()).toHaveText('Saved My Kit.bin to your computer');
    const saved = await page.evaluate('savedFiles') as any[];
    expect(saved.map(f => f.name)).toEqual(['My Kit.zip', 'My Kit.bin']);
    expect(Buffer.from(saved[0].bytes.slice(0, 2)).toString()).toBe('PK');
    expect(saved[1].bytes).toHaveLength(131072);
  });

  test('without a save dialog, Save Bank downloads the zip', async ({ page }) => {
    await page.evaluate('delete window.showSaveFilePicker');
    const download = page.waitForEvent('download');
    await page.click('#luma1_controls input[value="Save Bank"]');
    await saveInDialog(page);
    expect((await download).suggestedFilename()).toBe('Untitled.zip');
    await expect(page.locator('.drive-toast')).toHaveText('Downloaded Untitled.zip');
  });

  test('Load Sample opens a local sound; Save Sample writes .wav and .bin into a folder', async ({ page }) => {
    await page.click('#luma1_sample_controls input[value="Load Sample"]');
    await expect(dialog(page).locator('.drive-dialog-title')).toHaveText('Load Sample');
    await loadInDialog(page, { name: 'ramp.wav', mimeType: 'audio/wav', buffer: wavFile() });
    await expect.poll(() => page.evaluate('editorSampleData ? editorSampleData.length : 0')).toBeGreaterThan(0);

    await page.click('#luma1_sample_controls input[value="Save Sample"]');
    await expect(dialog(page).locator('.drive-local')).toContainText('asks for a folder');
    await dialog(page).locator('.drive-save-name').fill('Ramp');
    await saveInDialog(page);
    await expect(page.locator('.drive-toast')).toHaveText('Saved Ramp.wav and Ramp.bin to your computer');
    const saved = await page.evaluate('savedFiles') as any[];
    expect(saved.map(f => f.name)).toEqual(['Ramp.wav', 'Ramp.bin']);
    expect(Buffer.from(saved[0].bytes.slice(0, 4)).toString()).toBe('RIFF');
  });

  test('Load RAM opens a local RAM file in the Pattern Editor', async ({ page }) => {
    const ram = Buffer.from(await page.evaluate('Array.from(Uint8Array.from(atob(LUMA_DEFAULT_RAM.base64), c => c.charCodeAt(0)))') as number[]);
    await page.click('#pattern_editor_tab_button');
    await page.click('#pattern_editor_tab input[value="Load Patterns"]');
    await loadInDialog(page, { name: 'Grooves.bin', mimeType: 'application/octet-stream', buffer: ram });
    await expect(page.locator('#seqRamName')).toHaveText('Grooves');
  });
});
