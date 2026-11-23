import { test, expect, Page } from '@playwright/test';

// Clear Grid asks first, then removes every event from the pattern in the editor, keeping its slot

const hits = (page: Page) =>
  page.evaluate('seqSteps.reduce((n, row) => n + row.filter(v => v !== SEQ_OFF).length, 0)') as Promise<number>;

test.beforeEach(async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
});

test('does nothing when the confirmation is cancelled', async ({ page }) => {
  const before = await hits(page);
  expect(before).toBeGreaterThan(0);
  let message = '';
  page.once('dialog', d => { message = d.message(); d.dismiss(); });
  await page.click('#seqClrBtn');
  expect(message).toMatch(/^Remove all events from pattern \d\d\?$/);
  expect(await hits(page)).toBe(before);
});

test('when confirmed, empties the pattern, and saving stores it empty in its slot', async ({ page }) => {
  const slot = await page.evaluate('seqActiveSlot') as number;
  const others = await page.evaluate(`seqAnalyzeRam(ram_dump).filter(s => s.hasData && s.slot !== ${slot}).length`);
  expect(await page.evaluate(`seqAnalyzeRam(ram_dump)[${slot}].hasData`)).toBe(true);
  page.once('dialog', d => d.accept());
  await page.click('#seqClrBtn');
  expect(await hits(page)).toBe(0);
  await expect(page.locator('#seqStatus')).toHaveText(`Cleared pattern ${String(slot).padStart(2, '0')}`);
  expect(await page.evaluate('seqActiveSlot')).toBe(slot);

  // What Save Patterns and Write Patterns to Luma-1 do first
  expect(await page.evaluate('seqCommitEdits()')).toBe(true);
  // The slot keeps its length, with no hits in it
  const saved = await page.evaluate(`seqDecodePatternBytes(seqAnalyzeRam(ram_dump)[${slot}].bytes).grid`) as number[][];
  expect(saved.every(row => row.every(v => v === 0))).toBe(true);
  expect(await page.evaluate(`seqAnalyzeRam(ram_dump).filter(s => s.hasData && s.slot !== ${slot}).length`)).toBe(others);
});
