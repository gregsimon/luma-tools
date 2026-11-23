import { test, expect, Page } from '@playwright/test';

// Autosave (luma_autosave.js): the work is kept in the browser, and unsaved work from
// an earlier visit is offered back when the page opens

const bar = (page: Page) => page.locator('#autosave_dialog');
// Saved work, not counting open pages' heartbeats
const records = (page: Page) => page.evaluate(async () =>
  ((await (window as any).autosaveStore('readonly', (s: any) => s.getAll())) as any[])
    .filter(r => !r.id.startsWith('alive:')).length);

async function open(page: Page) {
  await page.goto('/luma1/');
  await page.waitForFunction('typeof autosaveReady !== "undefined" && autosaveReady');
}

// Waits until what's on the page has been saved
async function saved(page: Page) {
  await page.evaluate('historyCheckpoint()');
  await page.evaluate('autosaveNow()');
}

// Puts a different ramp in each of slots 0..n-1, one Undo step each
async function fillSlots(page: Page, n: number) {
  for (let i = 0; i < n; i++) {
    await page.evaluate(i => {
      const w = window as any, b = (0, eval)('bank');
      b[i].sampleData = new Uint8Array(2048).map((_, j) => (j * (i + 3)) & 0xff);
      b[i].sampleLength = 2048;
      b[i].name = 'Ramp ' + i;
      w.redrawAllWaveforms();
      w.historyCheckpoint();
    }, i);
  }
}

const slotNames = (page: Page) => page.evaluate('bank.slice(0, 4).map(b => b.name)') as Promise<string[]>;

test.beforeEach(async ({ page }) => {
  test.setTimeout(60000); // each test opens the page several times
  await page.setViewportSize({ width: 1280, height: 1000 });
  await open(page);
});

test('a bank is offered back after leaving, with its Undo steps', async ({ page }) => {
  await expect(bar(page)).toBeHidden();
  await fillSlots(page, 3);
  await page.fill('#bank_name', 'Kit A');
  await saved(page);
  const before = await page.evaluate('bank.slice(0, 3).map(b => Array.from(b.sampleData))');

  await open(page);
  await expect(bar(page)).toBeVisible();
  await expect(page.locator('#autosave_text')).toContainText('the bank');
  expect(await page.evaluate('bank[0].sampleLength')).toBe(0);

  await page.click('#autosave_restore');
  await expect(bar(page)).toBeHidden();
  expect(await page.evaluate('bank.slice(0, 3).map(b => Array.from(b.sampleData))')).toEqual(before);
  await expect(page.locator('#bank_name')).toHaveValue('Kit A');

  // Undo walks back through the steps from before leaving, then to the empty page
  await page.click('#undo_button');
  expect(await slotNames(page)).toEqual(['Ramp 0', 'Ramp 1', 'untitled', 'untitled']);
  await page.click('#undo_button');
  await page.click('#undo_button');
  expect(await page.evaluate('bank[0].sampleLength')).toBe(0);
  await page.click('#redo_button');
  expect(await slotNames(page)).toEqual(['Ramp 0', 'untitled', 'untitled', 'untitled']);

  // Restored, it's no longer offered from that visit; this page keeps it now
  await saved(page);
  await open(page);
  await expect(bar(page)).toBeVisible();
  await page.click('#autosave_discard');
  await expect.poll(() => records(page)).toBe(0);
  await open(page);
  await expect(bar(page)).toBeHidden();
});

test('a loaded bank and an edited pattern come back after closing the window', async ({ page, context }) => {
  // A bank file, made by the app
  const zip = await page.evaluate(`(async () => {
    audio_init();
    for (let i = 0; i < 4; i++) { bank[i].sampleData = new Uint8Array(3000).map((_, j) => (j * (i + 3)) & 0xff); bank[i].sampleLength = 3000; }
    return Array.from(new Uint8Array(await (await bankZipBlob('Kit')).arrayBuffer()));
  })()`) as number[];
  await open(page);
  await page.evaluate(z => (window as any).openInSampleEditor(new Uint8Array(z).buffer, 'Kit.zip'), zip);
  await expect.poll(() => page.evaluate('bank[3].sampleLength')).toBeGreaterThan(0);
  const slots = await page.evaluate('bank.slice(0, 4).map(b => Array.from(b.sampleData))');

  await page.click('#pattern_editor_tab_button');
  await page.locator('.seq-st').nth(3).click();
  const grid = await page.evaluate('JSON.stringify(seqSteps)');
  await page.click('#seqPlayBtn');
  await page.waitForTimeout(1500);
  await page.close(); // still playing

  const again = await context.newPage();
  await open(again);
  // Only what's there: loading a bank leaves the sample editor empty
  await expect(again.locator('#autosave_text')).toContainText('(the bank and the patterns)');
  await again.click('#autosave_restore');
  expect(await again.evaluate('bank.slice(0, 4).map(b => Array.from(b.sampleData))')).toEqual(slots);
  expect(await again.evaluate('JSON.stringify(seqSteps)')).toEqual(grid);
});

test('large work, which the browser keeps in a file of its own, is offered back', async ({ page }) => {
  // A full bank of noise: too big, and too random, to store inline
  await page.evaluate(() => {
    const b = (0, eval)('bank');
    for (let i = 0; i < 10; i++) {
      b[i].sampleData = crypto.getRandomValues(new Uint8Array(16384));
      b[i].sampleLength = 16384;
    }
    (window as any).redrawAllWaveforms();
  });
  await saved(page);
  const before = await page.evaluate('bank.map(b => Array.from(b.sampleData.slice(0, 64)))');
  await open(page);
  await expect(bar(page)).toBeVisible();
  await page.click('#autosave_restore');
  expect(await page.evaluate('bank.map(b => Array.from(b.sampleData.slice(0, 64)))')).toEqual(before);
});

test('restoring the latest work forgets older work from closed pages', async ({ page }) => {
  await fillSlots(page, 1);
  await saved(page);
  await open(page);   // offered; leave it, and make newer work
  await fillSlots(page, 2);
  await saved(page);
  await open(page);
  await expect(page.locator('#autosave_text')).toBeVisible();
  await page.click('#autosave_restore');
  await saved(page);
  // Only this page's own work is left
  await expect.poll(() => page.evaluate(async () =>
    ((await (window as any).autosaveStore('readonly', (s: any) => s.getAll())) as any[])
      .filter(r => !r.id.startsWith('alive:')).map(r => r.id))).toEqual([await page.evaluate('autosaveId')]);
});

test('the dialog: Return restores, Escape leaves it for next time', async ({ page }) => {
  await fillSlots(page, 1);
  await saved(page);
  await open(page);
  await expect(bar(page)).toBeVisible();
  await expect(page.locator('#autosave_restore')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(bar(page)).toBeHidden();
  expect(await page.evaluate('bank[0].sampleLength')).toBe(0);

  await open(page);
  await expect(bar(page)).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.locator('#autosave_discard')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(bar(page)).toBeHidden();
  expect(await slotNames(page)).toEqual(['Ramp 0', 'untitled', 'untitled', 'untitled']);
});

test('the controls\' settings come back', async ({ page }) => {
  const set = (id: string, value: string) => page.evaluate(([id, value]) => {
    const el = document.getElementById(id) as HTMLInputElement;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, [id, value]);
  await set('hh_decay', '900');
  await page.click('#hh_random');
  await page.click('#emu_enable');
  await set('emu_pitch', '60');
  await page.click('#loop_playback_button');
  await set('sample_rate_picker', await page.evaluate(`[...document.getElementById('sample_rate_picker').options].at(-1).value`));
  await page.evaluate(`dsParams = { ...dsParams, decay: 777 }; dsShowParams(); dsCheckpoint();`);
  await page.click('#pattern_editor_tab_button');
  await page.click('#seqApAutoTempo');
  await set('seqApStyle', '5');
  await set('seqApLuckyN', '9');
  // Each voice's Volume and Pitch (no ids: found by kind and voice)
  await page.evaluate(() => {
    for (const [sel, value] of [['.seq-pitch-sl[data-v="0"]', '-3.5'], ['.seq-vol-sl[data-v="4"]', '120']] as const) {
      const el = document.querySelector(sel) as HTMLInputElement;
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  const before = await page.evaluate('settingsSnapshot()');
  await page.evaluate('autosaveNow()');

  await open(page);
  await expect(page.locator('#autosave_text')).toContainText('(the control settings)');
  expect(await page.evaluate('hhSettings.decayMs')).not.toBe(900);
  await page.click('#autosave_restore');
  expect(await page.evaluate('settingsSnapshot()')).toBe(before);
  // and what they set, not only the controls
  expect(await page.evaluate('[hhSettings.decayMs, seqHhDecayMs, hhSettings.randomStart, apLuckyHits, dsParams.decay]'))
    .toEqual([900, 900, true, 9, 777]);
  expect(await page.evaluate('[seqTuneSt[0], seqVol[4]]')).toEqual([-3.5, 1.2]);
  await expect(page.locator('#seqHhDecayR')).toHaveValue('900');
  await expect(page.locator('#emu_enable')).toHaveValue('Luma-Sim On');
});

test('the Luma-Mu editor\'s controls come back', async ({ page }) => {
  const mu = (code: string) => page.evaluate(c =>
    ((document.getElementById('lumamu_editor_frame') as HTMLIFrameElement).contentWindow as any).eval(c), code);
  await page.selectOption('#device_mode', 'lumamu');
  await page.waitForFunction(() => !!((document.getElementById('lumamu_editor_frame') as HTMLIFrameElement)?.contentWindow as any)?.LumaMuBridge);
  await expect.poll(() => page.evaluate('!!autosaveMuBaseSettings')).toBe(true);
  const frame = page.frameLocator('#lumamu_editor_frame');
  await frame.locator('#emu_enable').click();
  await frame.locator('#loop_playback_button').click();
  await mu(`(() => { const el = document.getElementById('emu_pitch'); el.value = '70'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const before = await mu('settingsSnapshot()');
  await expect.poll(() => page.evaluate('autosaveMuSettings')).toBe(before);
  await page.evaluate('autosaveNow()');

  await open(page);
  await expect(page.locator('#autosave_text')).toContainText('(the control settings)');
  await page.click('#autosave_restore');
  await expect.poll(() => mu('typeof settingsSnapshot === "function" && settingsSnapshot()')).toBe(before);
  await expect(frame.locator('#emu_enable')).toHaveText('Luma-Sim On');
});

test('saved or untouched work is not offered', async ({ page }) => {
  // Nothing changed
  await saved(page);
  await open(page);
  await expect(bar(page)).toBeHidden();

  // Changed, then saved
  await fillSlots(page, 1);
  await page.evaluate('autosaveSaved("bank")');
  await saved(page);
  await open(page);
  await expect(bar(page)).toBeHidden();

  // Changed, then undone back to how it was
  await fillSlots(page, 1);
  await page.click('#undo_button');
  await saved(page);
  await open(page);
  await expect(bar(page)).toBeHidden();
});

test('only the last 20 Undo steps are kept, sharing the slots that did not change', async ({ page }) => {
  await fillSlots(page, 1);
  // 30 more steps, each changing only slot 1's name
  for (let i = 0; i < 30; i++) await page.evaluate(i => {
    (0, eval)('bank')[1].name = 'Step ' + i;
    (window as any).historyCheckpoint();
  }, i);
  await saved(page);
  const record = await page.evaluate(async () => {
    const r = await (window as any).autosaveStore('readonly', (s: any) => s.get((0, eval)('autosaveId')));
    return { steps: r.luma1.stack.length, index: r.luma1.index,
      shared: r.luma1.stack.every((s: any) => s.slots[0].data === r.luma1.stack[0].slots[0].data) };
  });
  expect(record).toEqual({ steps: 21, index: 20, shared: true });
});

test('the Pattern Editor\'s grid and Undo come back', async ({ page }) => {
  page.on('dialog', d => d.accept());
  await page.click('#pattern_editor_tab_button');
  await page.selectOption('#seqApStyle', { label: 'Funk' });
  await page.click('#seqApGenBtn');
  await page.click('#seqApMore');
  await page.click('#seqApMore');
  const grid = await page.evaluate('JSON.stringify(seqSteps)');
  const undoSteps = await page.evaluate('seqUndoStack.length');
  await saved(page);

  await open(page);
  await expect(page.locator('#autosave_text')).toContainText('the patterns');
  await page.click('#autosave_restore');
  expect(await page.evaluate('JSON.stringify(seqSteps)')).toEqual(grid);
  expect(await page.evaluate('seqUndoStack.length')).toBe(undoSteps);
  await page.click('#pattern_editor_tab_button');
  await page.click('#seqUndoBtn');
  expect(await page.evaluate('JSON.stringify(seqSteps)')).not.toEqual(grid);
});

test('the tab showing comes back with the work', async ({ page }) => {
  await page.click('#pattern_editor_tab_button');
  await page.click('#seqc_0_1');
  await saved(page);
  await open(page);
  await expect(page.locator('#sample_editor_tab')).toBeVisible(); // a new page starts on the Sample Editor
  await page.click('#autosave_restore');
  await expect(page.locator('#pattern_editor_tab')).toBeVisible();
  await expect(page.locator('#sample_editor_tab')).toBeHidden();

  // and the tab last shown, after the last edit, is the one kept
  await page.click('#seqc_0_3');
  await page.click('#midi_monitor_tab_button');
  await saved(page);
  await open(page);
  await page.click('#autosave_restore');
  await expect(page.locator('#midi_monitor_tab')).toBeVisible();
});

test('a page that is still open is not offered to another', async ({ page, context }) => {
  await fillSlots(page, 1);
  await saved(page);
  const other = await context.newPage();
  await open(other);
  await expect(bar(other)).toBeHidden();
  await page.close();
  await open(other);
  await expect(bar(other)).toBeVisible();
});

test('a window that was still closing when the page opened is offered once it has closed', async ({ page }) => {
  await fillSlots(page, 2);
  await saved(page);
  // Its work, with a heartbeat from just now, as a window closed a moment ago leaves it
  await page.evaluate(async () => {
    const w = window as any, id = (0, eval)('autosaveId');
    const mine = await w.autosaveStore('readonly', (s: any) => s.get(id));
    await w.autosaveStore('readwrite', (s: any) => s.put({ ...mine, id: 'closing' }));
    await w.autosaveStore('readwrite', (s: any) => s.put({ id: 'alive:closing', time: Date.now() }));
    await w.autosaveStore('readwrite', (s: any) => s.delete(id));
  });
  await open(page);
  await expect(bar(page)).toBeHidden();
  await expect(bar(page)).toBeVisible({ timeout: 10000 });
  await page.click('#autosave_restore');
  expect(await slotNames(page)).toEqual(['Ramp 0', 'Ramp 1', 'untitled', 'untitled']);
});

test('the Luma-Mu editor\'s work comes back', async ({ page }) => {
  const mu = (code: string) => page.evaluate(c =>
    ((document.getElementById('lumamu_editor_frame') as HTMLIFrameElement).contentWindow as any).eval(c), code);
  await page.selectOption('#device_mode', 'lumamu');
  await page.waitForFunction(() => !!((document.getElementById('lumamu_editor_frame') as HTMLIFrameElement)?.contentWindow as any)?.LumaMuBridge);
  await mu(`(() => {
    const rate = LUMA_REFERENCE_RATE, pcm = new Float32Array(rate / 4);
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin(i / 5) * Math.exp(-i / 2000) * 0.8;
    loadEditorSound(LumaSound.create(pcm, rate), 'zap', 0);
  })()`);
  await expect.poll(() => page.evaluate('autosaveMu && autosaveMu.length')).toBeGreaterThan(0);
  await page.evaluate('autosaveNow()');

  await page.selectOption('#device_mode', 'luma1');
  await open(page);
  await expect(page.locator('#autosave_text')).toContainText('the Luma-Mu bank');
  await page.click('#autosave_restore');
  // Back in the mode it was left in (Luma-1), with the Luma-Mu editor's work in its editor
  await expect(page.locator('#device_mode')).toHaveValue('luma1');
  await expect.poll(() => mu('typeof editorSound !== "undefined" && editorSound ? sampleName : null')).toBe('zap');
});

test('a tab Chrome unloaded to save memory gets its work back without asking when it loads again', async ({ page }) => {
  page.on('dialog', d => d.accept());
  await fillSlots(page, 1);
  await page.click('#pattern_editor_tab_button');
  await page.click('#seqc_0_1');
  await page.click('.seq-pp-btn[data-slot="1"]');
  const ram = await page.evaluate('Array.from(seqCurrentRam).join()');
  await saved(page);

  // Chrome's reload of a discarded tab: the same tab (its sessionStorage), with document.wasDiscarded
  await page.addInitScript(() => Object.defineProperty(Document.prototype, 'wasDiscarded', { get: () => true }));
  await page.reload();
  await page.waitForFunction('typeof autosaveReady !== "undefined" && autosaveReady');
  await expect.poll(() => page.evaluate('seqCurrentRam && Array.from(seqCurrentRam).join()')).toBe(ram);
  await expect(bar(page)).toBeHidden();
  expect(await slotNames(page)).toContain('Ramp 0');
  expect(await page.evaluate('seqActiveSlot')).toBe(1);
});
