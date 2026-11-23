import { test, expect, Page } from '@playwright/test';

// Loading a RAM file in the Pattern Editor shows which file is loaded, and
// says so when the file has the same patterns as before.

async function ramFile(page: Page, build: string): Promise<Buffer> {
  return Buffer.from(await page.evaluate(build) as number[]);
}

test('loading a RAM file shows its name and what changed', async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  const ramName = page.locator('#seqRamName');
  const status = page.locator('#seqStatus');
  await expect(ramName).toHaveText('Pseudo-Factory Patts');

  // The default bank with pattern 00 replaced by pattern 01
  const swapped = await ramFile(page,
    'const ram = new Uint8Array(ram_dump); Array.from(seqInsertPattern(ram, 0, seqAnalyzeRam(ram)[1].bytes))');
  const pattern01 = await page.evaluate('seqDecodePatternBytes(seqAnalyzeRam(ram_dump)[1].bytes).grid');

  await page.setInputFiles('#seqBinFile', { name: 'Grooves.bin', mimeType: 'application/octet-stream', buffer: swapped });
  await expect(ramName).toHaveText('Grooves');
  await expect(status).toHaveText(/^Loaded Grooves\.bin — \d+ patterns, showing pattern 00$/);
  const grid = await page.evaluate('seqSteps.map(row => row.slice(0, 32))');
  expect(grid).toEqual((pattern01 as number[][]).map(row => row.slice(0, 32)));

  // The same patterns again: nothing changes on screen, so the status says so
  await page.setInputFiles('#seqBinFile', { name: 'Grooves copy.bin', mimeType: 'application/octet-stream', buffer: swapped });
  await expect(ramName).toHaveText('Grooves copy');
  await expect(status).toContainText('same patterns as before');

  // RAM with no patterns clears the grid instead of leaving the old pattern up
  const empty = await ramFile(page,
    'const ram = new Uint8Array(ram_dump); for (let s = 0; s < 100; s++) { const a = seqAnalyzeRam(ram)[s]; if (a.hasData) ram.set(seqInsertPattern(ram, s, new Uint8Array(0))); } Array.from(ram)');
  await page.setInputFiles('#seqBinFile', { name: 'Empty.bin', mimeType: 'application/octet-stream', buffer: empty });
  await expect(status).toHaveText('Loaded Empty.bin — 0 patterns');
  expect(await page.evaluate('seqSteps.every(row => row.every(v => v === SEQ_OFF))')).toBe(true);
});

test('writing a shorter pattern into a slot keeps the patterns 8 KB, and a file saved short loads', async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  // Pattern 00 replaced by an emptier one: fewer bytes than were there
  const before = await page.evaluate('seqAnalyzeRam(seqCurrentRam)[0].bytes.length') as number;
  await page.evaluate(`seqClearGrid(); seqSteps[0][0] = 2; seqWriteSlot(0)`);
  expect(await page.evaluate('seqAnalyzeRam(seqCurrentRam)[0].bytes.length')).toBeLessThan(before);
  expect(await page.evaluate('[seqCurrentRam.length, ram_dump.length]')).toEqual([8192, 8192]);
  const grid = await page.evaluate('JSON.stringify(seqSteps)');

  // A patterns file saved short by the old bug (it cut the RAM by the bytes saved)
  const short = await ramFile(page, `Array.from(seqCurrentRam.slice(0, 8192 - ${before} + seqAnalyzeRam(seqCurrentRam)[0].bytes.length))`);
  expect(short.length).toBeLessThan(8192);
  await page.evaluate('seqClearGrid()');
  await page.setInputFiles('#seqBinFile', { name: 'Short.bin', mimeType: 'application/octet-stream', buffer: short });
  await expect(page.locator('#seqStatus')).toContainText("Loaded Short.bin");
  expect(await page.evaluate('JSON.stringify(seqSteps)')).toEqual(grid);
  expect(await page.evaluate('[seqCurrentRam.length, ram_dump.length]')).toEqual([8192, 8192]);
  // and the Load dialogs offer it as patterns
  expect(await page.evaluate(`fileLoadKinds('Short.bin', ${short.length})`)).toContain('ram');
});
