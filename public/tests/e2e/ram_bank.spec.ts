import { test, expect } from '@playwright/test';

// Pattern Editor: Read/Write RAM to a chosen pattern bank. Luma-1 firmware (joebritt/luma1):
// a write to bank 00-99 deletes /RAMBANKS/NN/* and opens the header's name field as the full file
// path, so it must be "/RAMBANKS/NN/NAME.BIN" (23 characters at most); bank 255 is the active RAM.

const DECODE = `
window.__fwDecode = (m) => {          // the firmware's SysEx receiver, header fields only
  let st = 'F0', idx = 0, b7s = 0; const buf = new Uint8Array(70000);
  for (const b of m) {
    if (st === 'F0') { if (b === 0xF0) st = 'MFR'; continue; }
    if (st === 'MFR') { st = 'B7S'; continue; }
    if (st === 'B7S') { b7s = b; st = 1; continue; }
    if (b === 0xF7) break;
    b7s = (b7s << 1) & 0xFF; buf[idx++] = b | (b7s & 0x80); st = st === 7 ? 'B7S' : st + 1;
  }
  const nb = Array.from(buf.slice(1, 25)), nul = nb.indexOf(0);
  return { cmd: buf[0], bank: buf[25], name: String.fromCharCode(...nb.slice(0, nul < 0 ? 24 : nul)), nul,
           ram: Array.from(buf.slice(32, 32 + 8192)) };
};
window.__fwPack = (src) => {           // the firmware's pack_sysex_data (last group right-aligned)
  const out = []; let i = 0;
  while (i < src.length) { let b7 = 0; const g = []; for (let y = 0; y < 7 && i < src.length; y++) { b7 <<= 1; const w = src[i++]; if (w & 0x80) b7 |= 1; g.push(w & 0x7f); } out.push(b7, ...g); }
  return out;
};`;

test.describe('Pattern RAM banks', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/luma1/');
    await page.click('#pattern_editor_tab_button');
    await page.waitForFunction(() => (window as any).eval('typeof ram_dump !== "undefined" && ram_dump !== null'));
    await page.evaluate(DECODE);
    await page.evaluate(() => (window as any).eval(`window.__lumaNoConfirm = true; window.__sent = [];
      midiOut = { send: m => window.__sent.push(Array.from(m)) };`));
  });

  test('writing to an SD bank sends the full file path the firmware opens', async ({ page }) => {
    await expect(page.locator('#ram_bank_name')).toBeHidden();   // only used for an SD bank
    await page.selectOption('#ram_bankId', '7');
    await expect(page.locator('#ram_bank_name')).toBeVisible();
    await page.fill('#ram_bank_name', 'nusko!');          // the field takes 6 characters; ! is dropped
    await page.click('input[value="Write Patterns to Luma-1"]');
    const r = await page.evaluate(() => (window as any).eval(`(() => { const d = __fwDecode(__sent.at(-1));
      return { cmd: d.cmd, bank: d.bank, name: d.name, nul: d.nul, same: d.ram.every((v, i) => v === ram_dump[i]) }; })()`));
    expect(r).toEqual({ cmd: 2, bank: 7, name: '/RAMBANKS/07/NUSKO.BIN', nul: 22, same: true });
    await expect(page.locator('#seqStatus')).toContainText('pattern bank 07');
  });

  test('writing to ACTIVE sends the plain name to bank 255', async ({ page }) => {
    await page.evaluate(() => { (document.getElementById('ram_bank_name') as HTMLInputElement).value = 'live'; });
    await page.selectOption('#ram_bankId', '255');
    await expect(page.locator('#ram_bank_name')).toBeHidden();
    await page.click('input[value="Write Patterns to Luma-1"]');
    const r = await page.evaluate(() => (window as any).eval(`(() => { const d = __fwDecode(__sent.at(-1)); return [d.bank, d.name]; })()`));
    expect(r).toEqual([255, 'LIVE']);
  });

  test('an empty name still writes a file (never an empty path)', async ({ page }) => {
    await page.selectOption('#ram_bankId', '99');
    await page.fill('#ram_bank_name', '');
    await page.click('input[value="Write Patterns to Luma-1"]');
    const name = await page.evaluate(() => (window as any).eval(`__fwDecode(__sent.at(-1)).name`));
    expect(name).toBe('/RAMBANKS/99/PATTRN.BIN');
  });

  test('reading a bank requests it, and the reply shows its bank and file name', async ({ page }) => {
    await page.selectOption('#ram_bankId', '42');
    await page.click('input[value="Read Patterns from Luma-1"]');
    const rq = await page.evaluate(() => (window as any).eval(`(() => { const d = __fwDecode(__sent.at(-1)); return [d.cmd, d.bank]; })()`));
    expect(rq).toEqual([0x0a, 42]);
    await page.evaluate(() => (window as any).eval(`(() => {
      const reply = new Uint8Array(32 + 8192); reply[0] = 2; reply[25] = 42;
      const nm = 'RAM_IMAGE_0F27.bin'; for (let i = 0; i < nm.length; i++) reply[1 + i] = nm.charCodeAt(i);
      reply.set(ram_dump, 32); reply[32 + 0x300] ^= 1; window.__expect = reply[32 + 0x300];
      onMIDIMessageReceived({ data: Uint8Array.from([0xF0, 0x69, ...__fwPack(Array.from(reply)), 0xF7]) });
    })()`));
    const r = await page.evaluate(() => (window as any).eval(`[seqRamSource, ram_dump[0x300] === window.__expect, ramRequest]`));
    expect(r).toEqual(['Luma-1 bank 42: RAM_IMAGE_0F27.bin', true, null]);
    await expect(page.locator('#ram_bank_name')).toHaveValue('RAM_IM');
  });
});
