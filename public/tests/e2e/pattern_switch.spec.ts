import { test, expect, Page } from '@playwright/test';

// Picking another pattern keeps the edits made to this one: they go into its slot,
// so going back finds them

const grid = (page: Page) => page.evaluate('JSON.stringify(seqSteps.map(r => r.slice(0, seqNS)))') as Promise<string>;
const pick = (page: Page, slot: number) => page.click(`.seq-pp-btn[data-slot="${slot}"]`);

test.beforeEach(async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
});

test('edits to pattern 00, then a cleared and rebuilt pattern 01, are both there on going back', async ({ page }) => {
  expect(await page.evaluate('seqActiveSlot')).toBe(0);
  // Pattern 00: a few hits changed by hand
  for (const c of ['#seqc_0_1', '#seqc_1_3', '#seqc_2_5']) await page.click(c);
  const edited00 = await grid(page);

  // Pattern 01: cleared, then built from scratch
  await pick(page, 1);
  expect(await page.evaluate('seqActiveSlot')).toBe(1);
  page.once('dialog', d => d.accept());
  await page.click('#seqClrBtn');
  for (const c of ['#seqc_0_0', '#seqc_0_8', '#seqc_1_4']) await page.click(c);
  const built01 = await grid(page);

  await pick(page, 0);
  expect(await grid(page)).toBe(edited00);
  await pick(page, 1);
  expect(await grid(page)).toBe(built01);
  // and what's saved or written to the Luma-1 has them
  expect(await page.evaluate('ram_dump === seqCurrentRam && ram_dump.length')).toBe(8192);

  // Undo goes back through the picks, the edits still there
  await page.evaluate('seqUndo()');
  expect(await grid(page)).toBe(edited00);
});

test('a pattern queued while playing keeps the edits made to the one playing', async ({ page }) => {
  await page.click('#seqPlayBtn');
  await page.click('#seqc_3_2');
  const edited = await grid(page);
  await pick(page, 2);
  await expect.poll(() => page.evaluate('seqActiveSlot'), { timeout: 15000 }).toBe(2);
  await page.click('#seqPlayBtn');
  await pick(page, 0);
  expect(await grid(page)).toBe(edited);
});
