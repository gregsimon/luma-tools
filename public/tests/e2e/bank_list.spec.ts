import { test, expect, Page } from '@playwright/test';

// Luma-1 Banks (luma_banklist.js, Luma-1 firmware 0.948+): the bank-list SysEx (request 0x0E, reply 0x06:
// 32-byte header + 100 entries of 32 bytes) and remote control with Bank Select (CC 0) + Program Change.
// A fake Luma-1 on midiOut answers the list requests the way the firmware does: 0.948 (header bytes
// 4–6 zero; the MIDI channel read with parameter 0x01) or 0.949 (MENU 79 and the channel in the header,
// MENU 79 also as parameter 0x0A).

async function openWithFakeLuma(page: Page, { answer = true, v949 = false, pc = 1, chan = 0, fw = 'v0.948' } = {}) {
  await page.goto('/luma1/');
  await page.evaluate(({ answer, v949, pc, chan, fw }) => {
    const w = window as any;
    w.__sent = [];
    w.__lumaNoConfirm = true;
    w.eval(`luma_firmware_version = "${fw}"`);
    // The SD card's bank names; a rename (name utility set, 0x05) changes them as the firmware does:
    // voice banks always, pattern banks from 0.951
    const lists: Record<number, Record<number, string>> = {
      0: { 0: 'FACTORY', 13: 'Elektro2', 31: 'Acid Kit', 40: '', 82: 'Crunch Breaks', 99: 'TWENTY-THREE CHARS LONG' },
      1: { 0: 'FACTRY.BIN', 31: 'ACIDKT.BIN', 82: 'CRUNCH.BIN' },
    };
    const fake = {
      send(msg: number[]) {
        const m = Array.from(msg);
        w.__sent.push(m);
        if (!answer || m[0] !== 0xf0) return;
        const d = Array.from(w.eval('unpack_sysex')(m.slice(2, -1))) as number[];
        const answerWith = (buf: number[]) => {
          const reply = [0xf0, 0x69, ...w.eval('pack_sysex')(buf, true), 0xf7];
          setTimeout(() => w.eval('onMIDIMessageReceived')({ data: Uint8Array.from(reply) }), 200);
        };
        if (d[0] === 0x04 && d[1] === 0x0a) { pc = d[2]; return; }                 // set MENU 79
        if (d[0] === 0x05 && (d[26] === 0 || (d[26] === 1 && fw >= 'v0.951'))) {   // rename (no reply)
          const end = d.indexOf(0, 1);
          lists[d[26]][d[25]] = String.fromCharCode(...d.slice(1, end > 0 && end < 25 ? end : 25));
          return;
        }
        if (d[0] === 0x0c && (d[1] === 0x01 || (d[1] === 0x0a && v949))) {        // get a parameter
          answerWith([0x04, d[1], d[1] === 0x01 ? chan : pc, ...new Array(29).fill(0)]); return;
        }
        if (d[0] !== 0x0e) return;
        const type = d[1], buf = new Array(3232).fill(0);
        buf[0] = 0x06; buf[1] = type; buf[2] = 100; buf[3] = type === 0 ? 31 : 0xff;
        if (v949) { buf[4] = pc; buf[5] = chan; buf[6] = 1; }
        const names = lists[type];
        for (const [n, name] of Object.entries(names)) {
          const o = 32 + +n * 32; buf[o] = 1;
          [...name].forEach((c, i) => { buf[o + 1 + i] = c.charCodeAt(0); });
        }
        answerWith(buf);
      },
    };
    w.eval('(f) => { midiOut = f; }')(fake);
  }, { answer, v949, pc, chan, fw });
}
const sysexSent = (page: Page) => page.evaluate(() => {
  const w = window as any;
  return w.__sent.filter((m: number[]) => m[0] === 0xf0).map((m: number[]) => Array.from(w.eval('unpack_sysex')(m.slice(2, -1))).slice(0, 2));
});
const rows = (page: Page, type: number) => page.locator(`.banklist-list-${type} .banklist-row`);

test('the window reads both bank lists, one request at a time, and shows the names', async ({ page }) => {
  await openWithFakeLuma(page);
  await page.click('#luma1_controls input[value="Luma-1 Banks…"]');
  await expect(page.locator('.banklist-dialog')).toBeVisible();
  // the pattern list is asked for only after the voice list has arrived
  expect(await sysexSent(page)).toEqual([[0x0e, 0]]);
  await expect(rows(page, 1)).toHaveCount(3);
  // firmware 0.948: the channel comes from parameter 0x01, asked once after the first list
  expect(await sysexSent(page)).toEqual([[0x0e, 0], [0x0c, 0x01], [0x0e, 1]]);
  await expect(page.locator('.banklist-remote')).toHaveText('Luma-1 on omni');

  await expect(rows(page, 0)).toHaveText([/00\s*FACTORY/, /13\s*Elektro2/, /31\s*Acid Kit\s*loaded/, /40\s*\(no name\)/, /82\s*Crunch Breaks/, /99\s*TWENTY-THREE CHARS LONG/]);
  await expect(page.locator('.banklist-list-0 .banklist-active')).toHaveAttribute('data-bank', '31');
  await expect(rows(page, 1)).toHaveText([/00\s*FACTRY\.BIN/, /31\s*ACIDKT\.BIN/, /82\s*CRUNCH\.BIN/]);
  await expect(page.locator('.banklist-status')).toHaveText('Pattern banks: 3 of 100 in use');

  // empty banks on request, dimmed and without Load / Read
  await page.check('.banklist-show-empty');
  await expect(rows(page, 0)).toHaveCount(100);
  const empty = page.locator('.banklist-list-0 .banklist-row[data-bank="1"]');
  await expect(empty).toContainText('— empty');
  await expect(empty.locator('.banklist-load')).toBeDisabled();

  // the lists are kept: opening again asks for nothing
  await page.click('.banklist-dialog input[value="Close"]');
  await page.click('#luma1_controls input[value="Luma-1 Banks…"]');
  await expect(rows(page, 0)).toHaveCount(6);
  expect((await sysexSent(page)).length).toBe(3);
});

test('Load and Select send Bank Select + Program Change on the chosen channel', async ({ page }) => {
  await openWithFakeLuma(page);
  await page.click('#pattern_editor_tab_button');
  // the Pattern Bank menu's last entry opens the window; the menu stays on its bank
  await page.selectOption('#ram_bankId', '5');
  await page.selectOption('#ram_bankId', 'banks');
  await expect(page.locator('#ram_bankId')).toHaveValue('5');
  await expect(page.locator('#ram_bank_name_field')).toBeVisible();
  await expect(rows(page, 1)).toHaveCount(3);
  await page.selectOption('.banklist-channel', '10');
  expect(await page.evaluate(() => localStorage.getItem('lumaRemoteChannel'))).toBe('10');
  const short = () => page.evaluate(() => (window as any).__sent.filter((m: number[]) => m[0] !== 0xf0));

  await page.click('.banklist-list-0 .banklist-row[data-bank="82"] .banklist-load');
  expect(await short()).toEqual([[0xb9, 0, 1], [0xc9, 82]]);             // CC0 = 1: voice bank
  await page.click('.banklist-list-1 .banklist-row[data-bank="31"] .banklist-load');
  expect((await short()).slice(2)).toEqual([[0xb9, 0, 2], [0xc9, 31]]);   // CC0 = 2: pattern bank
  await page.selectOption('.banklist-pattern', '7');
  await page.click('.banklist-dialog input[value="Select on Luma-1"]');
  expect((await short()).slice(4)).toEqual([[0xb9, 0, 0], [0xc9, 7]]);    // CC0 = 0: pattern
  await expect(page.locator('.banklist-status')).toContainText('select pattern 07');
});

test('Read copies a bank into the editor with the existing read', async ({ page }) => {
  await openWithFakeLuma(page);
  await page.click('#luma1_controls input[value="Luma-1 Banks…"]');
  await expect(rows(page, 1)).toHaveCount(3);
  await page.click('.banklist-list-1 .banklist-row[data-bank="82"] .banklist-read');
  await expect(page.locator('.banklist-dialog')).toHaveCount(0);
  await expect(page.locator('#ram_bankId')).toHaveValue('82');
  expect((await sysexSent(page)).pop()).toEqual([0x0a, 0]);                // CMD_RAM_BANK | REQUEST

  await page.click('#sample_editor_tab_button');
  await page.click('#luma1_controls input[value="Luma-1 Banks…"]');
  await page.click('.banklist-list-0 .banklist-row[data-bank="31"] .banklist-read');
  await expect(page.locator('#bankId2')).toHaveValue('31');
  await expect(page.locator('#bank_name')).toHaveValue('Acid Kit');
  const sent = await sysexSent(page);
  expect(sent.slice(-2)).toEqual([[0x0d, 0], [0x08, 0]]);                   // bank name, then the first sample
});

test('no reply: the window says what the Luma-1 needs', async ({ page }) => {
  test.setTimeout(30000);
  await openWithFakeLuma(page, { answer: false });
  await page.evaluate(() => (window as any).eval('luma_firmware_version = "v0.947"'));
  await page.click('#luma1_controls input[value="Luma-1 Banks…"]');
  // firmware known to be too old: a warning, and nothing is asked
  await expect(page.locator('.banklist-status')).toHaveText('The Luma-1 reports firmware v0.947: bank lists and remote loading need 0.948 or later.');
  await expect(page.locator('.banklist-status')).toHaveClass(/error/);
  expect(await sysexSent(page)).toEqual([]);
  // Refresh asks anyway; with no reply the window says so after a few seconds
  await page.click('.banklist-dialog input[value="Refresh"]');
  await expect(page.locator('.banklist-status')).toContainText('Reading the voice bank list');
  await expect(page.locator('.banklist-status')).toContainText('No reply from the Luma-1 for its voice bank list — it reports firmware v0.947', { timeout: 12000 });
  await expect(page.locator('.banklist-status')).toHaveClass(/error/);
  expect(await sysexSent(page)).toEqual([[0x0e, 0]]);   // the pattern list isn't asked for after no reply
  await expect(rows(page, 1)).toHaveCount(0);
  await expect(page.locator('.banklist-list-1')).toHaveText('Not read yet');
});

test('firmware 0.949: MENU 79 off shows Turn On, and the Luma-1\'s channel is used', async ({ page }) => {
  await openWithFakeLuma(page, { v949: true, pc: 0, chan: 10 });
  await page.evaluate(() => (window as any).eval('luma_firmware_version = "v0.949"'));
  await page.click('#luma1_controls input[value="Luma-1 Banks…"]');
  await expect(rows(page, 1)).toHaveCount(3);
  expect(await sysexSent(page)).toEqual([[0x0e, 0], [0x0e, 1]]);               // no parameter asked: it's in the header
  await expect(page.locator('.banklist-remote')).toContainText('Program Change receive is off (MENU 79)');
  await expect(page.locator('.banklist-remote')).toContainText('Luma-1 on channel 10');
  await expect(page.locator('.banklist-channel')).toHaveValue('10');
  expect(await page.evaluate(() => localStorage.getItem('lumaRemoteChannel'))).toBe('10');
  const short = () => page.evaluate(() => (window as any).__sent.filter((m: number[]) => m[0] !== 0xf0));

  // while it's off, Load sends nothing and says why
  await page.click('.banklist-list-0 .banklist-row[data-bank="82"] .banklist-load');
  expect(await short()).toEqual([]);
  await expect(page.locator('.banklist-status')).toContainText('press Turn On');

  // Turn On: set parameter 0x0A to 1, read it back
  await page.click('.banklist-enable');
  await expect(page.locator('.banklist-remote')).toContainText('Program Change receive on');
  const sent = await page.evaluate(() => (window as any).__sent.filter((m: number[]) => m[0] === 0xf0)
    .map((m: number[]) => Array.from((window as any).eval('unpack_sysex')(m.slice(2, -1))).slice(0, 3)));
  expect(sent.slice(2)).toEqual([[0x04, 0x0a, 1], [0x0c, 0x0a, 0]]);
  await expect(page.locator('.banklist-enable')).toHaveCount(0);

  await page.click('.banklist-list-0 .banklist-row[data-bank="82"] .banklist-load');
  expect(await short()).toEqual([[0xb9, 0, 1], [0xc9, 82]]);                 // on the Luma-1's channel 10
});

test('the Librarian has a Luma-1 place: the same lists, with Write', async ({ page }) => {
  await openWithFakeLuma(page);
  await page.click('#librarian_tab_button');
  const luma = page.locator('.drive-sidebar-item', { hasText: 'Luma-1' });
  await expect(luma).toBeVisible();
  await luma.click();
  await expect(page.locator('.drive-path')).toHaveText('Luma-1');
  const panel = page.locator('.banklist-panel');
  await expect(panel.locator('.banklist-list-1 .banklist-row')).toHaveCount(3);
  await expect(panel.locator('.banklist-list-0 .banklist-row')).toHaveText([/00\s*FACTORY/, /13\s*Elektro2/, /31\s*Acid Kit\s*loaded/, /40/, /82/, /99/]);
  await expect(panel.locator('.banklist-status')).toHaveText('Pattern banks: 3 of 100 in use');

  // Load works as in the window
  await panel.locator('.banklist-list-0 .banklist-row[data-bank="13"] .banklist-load').click();
  expect(await page.evaluate(() => (window as any).__sent.filter((m: number[]) => m[0] !== 0xf0))).toEqual([[0xb0, 0, 1], [0xc0, 13]]);

  // Write the Pattern Editor's patterns into an empty pattern bank: the list shows it straight away
  await page.evaluate(() => (window as any).eval('ram_dump = new Uint8Array(8192)'));
  await panel.locator('.banklist-show-empty').check();
  const row5 = panel.locator('.banklist-list-1 .banklist-row[data-bank="5"]');
  await expect(row5).toContainText('— empty');
  await row5.locator('.banklist-write').click();
  await expect(row5).toContainText(/05\s*PATTRN\.BIN/);
  const last = await page.evaluate(() => {
    const w = window as any, m = w.__sent.filter((x: number[]) => x[0] === 0xf0).pop();
    return Array.from(w.eval('unpack_sysex')(m.slice(2, -1))) as number[];
  });
  expect(last[0]).toBe(0x02);   // CMD_RAM_BANK: write
  expect(last[25]).toBe(5);
  expect(String.fromCharCode(...last.slice(1, 24)).replace(/\0.*$/, '')).toBe('/RAMBANKS/05/PATTRN.BIN');

  // Save in the toolbar doesn't start in Drive from here; going back to This Computer shows it again
  await page.locator('.drive-sidebar-item', { hasText: 'This Computer' }).click();
  await expect(panel).toHaveCount(0);
  await page.locator('.drive-tool[title="Back"]').click();
  await expect(page.locator('.banklist-panel .banklist-list-1 .banklist-row')).toHaveCount(100);   // kept, with the empty banks shown
});

test('the Librarian\'s Luma-1 place is not there in Luma-Mu mode', async ({ page }) => {
  await openWithFakeLuma(page);
  await page.selectOption('#device_mode', 'lumamu');
  await page.click('#librarian_tab_button');
  await expect(page.locator('.drive-sidebar-item', { hasText: 'This Computer' })).toBeVisible();
  await expect(page.locator('.drive-sidebar-item', { hasText: 'Luma-1' })).toHaveCount(0);
});

// Name utility sets (cmd 0x05) sent, unpacked: [bank, name type, name]
const renamesSent = (page: Page) => page.evaluate(() => {
  const w = window as any;
  return w.__sent.filter((m: number[]) => m[0] === 0xf0).map((m: number[]) => Array.from(w.eval('unpack_sysex')(m.slice(2, -1))) as number[])
    .filter((d: number[]) => d[0] === 0x05).map((d: number[]) => {
      const end = d.indexOf(0, 1);
      return [d[25], d[26], String.fromCharCode(...d.slice(1, end))];
    });
});

test('Rename: voice banks on any firmware; pattern banks need 0.951', async ({ page }) => {
  await openWithFakeLuma(page);
  await page.click('#luma1_controls input[value="Luma-1 Banks…"]');
  await expect(rows(page, 1)).toHaveCount(3);
  // 0.948: pattern banks can't be renamed
  const patRename = rows(page, 1).filter({ hasText: 'ACIDKT.BIN' }).locator('.banklist-rename');
  await expect(patRename).toBeDisabled();
  await expect(patRename).toHaveAttribute('title', /0\.951/);
  // a voice bank can: name type 0, 23 characters at most, read back from the list
  await page.evaluate(() => { (window as any).__lumaPrompt = () => 'Acid Kit Deluxe Edition 2026'; });
  await rows(page, 0).filter({ hasText: 'Acid Kit' }).locator('.banklist-rename').click();
  expect(await renamesSent(page)).toEqual([[31, 0, 'Acid Kit Deluxe Edition']]);
  // the list is read again and shows what the Luma-1 stored
  await expect.poll(() => sysexSent(page).then(s => s.filter(m => m[0] === 0x0e && m[1] === 0).length)).toBe(2);
  await expect(rows(page, 0).filter({ hasText: '31' }).locator('.banklist-name')).toHaveText('Acid Kit Deluxe Edition');
});

test('firmware 0.951: renaming a pattern bank keeps .BIN and the name as FAT holds it', async ({ page }) => {
  await openWithFakeLuma(page, { fw: 'v0.951' });
  await page.click('#luma1_controls input[value="Luma-1 Banks…"]');
  await expect(rows(page, 1)).toHaveCount(3);
  let asked = '';
  await page.exposeFunction('__asked', (v: string) => { asked = v; });
  await page.evaluate(() => { (window as any).__lumaPrompt = (current: string) => { (window as any).__asked(current); return 'Acid: verse/chorus. '; }; });
  await rows(page, 1).filter({ hasText: 'ACIDKT.BIN' }).locator('.banklist-rename').click();
  // the prompt offers the name without its extension; ":" and "/" become "_", the trailing ". " goes
  expect(asked).toBe('ACIDKT');
  expect(await renamesSent(page)).toEqual([[31, 1, 'Acid_ verse_chorus.BIN']]);
  await expect(rows(page, 1).filter({ hasText: '31' }).locator('.banklist-name')).toHaveText('Acid_ verse_chorus.BIN');
  // Load: the Luma-1 stops first if it's playing
  await rows(page, 1).filter({ hasText: '82' }).locator('.banklist-load').click();
  await expect(page.locator('.banklist-dialog .banklist-status')).toContainText('it stops first');
});

test('pattern bank names: 6 characters as a full path on old firmware, 19 + .BIN bare on 0.951', async ({ page }) => {
  await openWithFakeLuma(page);
  const header = (name: string) => page.evaluate((name) => {
    const w = window as any;
    w.eval('ramUpdateNameField')();
    (document.getElementById('ram_bank_name') as HTMLInputElement).value = name;
    return [w.eval('ramHeaderName')(31), (document.getElementById('ram_bank_name') as HTMLInputElement).maxLength];
  }, name);
  expect(await header('Verse and chorus')).toEqual(['/RAMBANKS/31/VERSEA.BIN', 6]);
  await page.evaluate(() => (window as any).eval('luma_firmware_version = "v0.951"'));
  expect(await header('Verse and chorus 2026')).toEqual(['VERSE AND CHORUS 20.BIN', 19]);
  // the active RAM takes the name only
  expect(await page.evaluate(() => (window as any).eval('ramHeaderName')(255))).toBe('VERSE AND CHORUS 20');
  // a name read from the Luma-1 comes into the field whole
  await page.evaluate(() => (window as any).eval('ramSetNameField')('RAM_IMAGE_3879.bin'));
  expect(await page.locator('#ram_bank_name').inputValue()).toBe('RAM_IMAGE_3879');
});
