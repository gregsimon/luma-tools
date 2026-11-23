import { test, expect, Page } from '@playwright/test';

// A .bin sample can be read as Luma uLaw, or as raw 8-bit PCM, unsigned or signed

// One cycle of a sine, as signed 8-bit samples
const signed = Array.from({ length: 64 }, (_, i) => Math.round(Math.sin(i / 64 * 2 * Math.PI) * 127));
const unsigned = signed.map(s => s + 128);
const asBytes = (values: number[]) => values.map(v => v & 0xff);

async function loadBin(page: Page, bytes: number[]) {
  await page.evaluate((bytes) => (window as any).openInSampleEditor(new Uint8Array(bytes).buffer, 'raw.bin'), bytes);
  await expect.poll(() => page.evaluate('editorSampleData ? editorSampleData.length : 0')).toBeGreaterThan(0);
}

const editorSample = (page: Page) => page.evaluate(`Array.from(editorSampleData.slice(0, ${signed.length}))`) as Promise<number[]>;

test('Int8 PCM reads signed samples like the same sound in UInt8 PCM', async ({ page }) => {
  await page.goto('/luma1/');
  await loadBin(page, unsigned);
  await page.selectOption('#binaryFormat', 'pcm_u8'); // one loud cycle is too little to tell the format from
  const fromUnsigned = await editorSample(page);

  await loadBin(page, asBytes(signed));
  await page.selectOption('#binaryFormat', 'pcm_s8');
  expect(await editorSample(page)).toEqual(fromUnsigned);
  // Silence is 0 signed, so it isn't the same as reading the bytes unsigned
  await page.selectOption('#binaryFormat', 'pcm_u8');
  expect(await editorSample(page)).not.toEqual(fromUnsigned);
});

test('changing the format reads the file again, not the last conversion', async ({ page }) => {
  await page.goto('/luma1/');
  await loadBin(page, asBytes(signed));
  await page.selectOption('#binaryFormat', 'ulaw_u8'); // it would be read as Int8, which it is
  expect(await editorSample(page)).toEqual(asBytes(signed)); // uLaw: the bytes as they are
  await page.selectOption('#binaryFormat', 'pcm_s8');
  const fromSigned = await editorSample(page);
  await page.selectOption('#binaryFormat', 'pcm_u8');
  await page.selectOption('#binaryFormat', 'pcm_s8');
  expect(await editorSample(page)).toEqual(fromSigned);
  await page.selectOption('#binaryFormat', 'ulaw_u8');
  expect(await editorSample(page)).toEqual(asBytes(signed));
});

test('a .bin is read in the format it was most likely written in', async ({ page }) => {
  await page.goto('/luma1/');
  // A decaying tone written each way
  const results = await page.evaluate(() => {
    const w = window as any;
    const x = Array.from({ length: 8000 }, (_, i) => Math.sin(i * 0.07) * Math.exp(-i / 1500) * 0.9);
    const enc: any = {
      ulaw_u8: (v: number) => ~w.linear_to_ulaw(Math.round(v * 32767)) & 0xff,
      pcm_u8: (v: number) => Math.round(v * 127) + 128,
      pcm_s8: (v: number) => Math.round(v * 127) & 0xff
    };
    const out: any = {};
    for (const k of Object.keys(enc)) out[k] = w.detectBinaryFormat(Uint8Array.from(x.map(enc[k])));
    return out;
  });
  expect(results).toEqual({ ulaw_u8: 'ulaw_u8', pcm_u8: 'pcm_u8', pcm_s8: 'pcm_s8' });

  // Loading one sets the menu
  await page.evaluate(() => {
    const x = Array.from({ length: 8000 }, (_, i) => Math.round(Math.sin(i * 0.07) * Math.exp(-i / 1500) * 115) & 0xff);
    (window as any).openInSampleEditor(new Uint8Array(x).buffer, 'signed.bin');
  });
  await expect(page.locator('#binaryFormat')).toHaveValue('pcm_s8');
});


test('Raw Sample Format sits on the sample row, set apart to the right of Sample Name', async ({ page }) => {
  await page.goto('/luma1/');
  await expect(page.locator('#luma1_sample_controls label', { hasText: 'Raw Sample Format' }).locator('#binaryFormat')).toBeVisible();
  const name = await page.locator('#sample_name').boundingBox();
  const label = await page.locator('label', { hasText: 'Raw Sample Format' }).boundingBox();
  expect(Math.round(label!.x - (name!.x + name!.width))).toBe(16); // --space-m
  expect(Math.abs((label!.y + label!.height / 2) - (name!.y + name!.height / 2))).toBeLessThan(3);
});
