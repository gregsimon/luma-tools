import { test, expect } from '@playwright/test';

// Bank ZIPs with pattern RAM: an 8 KB pattern RAM .bin next to BANKNAME.TXT is loaded into the
// Pattern Editor on import, and Export Bank as Zip writes the current pattern RAM there.

test.describe('Pattern RAM in bank ZIPs', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/luma1/');
    await page.evaluate(() => (window as any).eval(`
      if (!actx) audio_init();
      window.__sleep = ms => new Promise(r => setTimeout(r, ms));
      // a bank ZIP (macOS style: inside a folder, with __MACOSX clutter), RAM = default bank with one byte changed
      window.__makeZip = async (withRam, folder) => {
        const z = new JSZip(), p = folder ? folder + '/' : '';
        z.file(p + 'BANKNAME.TXT', 'Test Kit');
        const s = new Uint8Array(2048).fill(0x11); z.file(p + 'BASS/kick.bin', s);
        z.file('__MACOSX/' + p + '._BANKNAME.TXT', 'junk'); z.file(p + '.DS_Store', 'junk');
        const def = Uint8Array.from(atob(window.LUMA_DEFAULT_RAM.base64), c => c.charCodeAt(0));
        const ram = def.slice(); ram[0x200] ^= 1; window.__ram = ram;
        if (withRam) z.file(p + 'test_ram.bin', ram);
        return z.generateAsync({ type: 'arraybuffer' });
      };
      window.__drop = async buf => {
        droppedFileLoadedZip({ target: { result: buf } });
        for (let i = 0; i < 50; i++) { await __sleep(100); if (bank[0].sampleLength) break; }
        await __sleep(300);
      };
      window.__exported = null;
      const gen = JSZip.prototype.generateAsync;
      JSZip.prototype.generateAsync = function (o) {
        return gen.call(this, { type: 'arraybuffer' }).then(ab => { window.__exported = ab; return new Blob([ab]); });
      };
      HTMLAnchorElement.prototype.click = function () {};`));
  });

  test('dropping a bank ZIP with a RAM file loads the samples and the patterns', async ({ page }) => {
    const r = await page.evaluate(() => (window as any).eval(`(async () => {
      await __drop(await __makeZip(true, 'my_kit'));
      return { sample: bank[0].sampleLength, ram: ram_dump.every((v, i) => v === __ram[i]), name: ram_file_name,
               editor: seqCurrentRam.every((v, i) => v === __ram[i]) };
    })()`));
    expect(r).toEqual({ sample: 2048, ram: true, name: 'test_ram.bin', editor: true });
  });

  test('a bank ZIP without a RAM file leaves the patterns alone', async ({ page }) => {
    const r = await page.evaluate(() => (window as any).eval(`(async () => {
      await __drop(await __makeZip(true, ''));          // load some RAM first
      const before = ram_dump.slice();
      await __drop(await __makeZip(false, ''));
      return ram_dump.every((v, i) => v === before[i]);
    })()`));
    expect(r).toBe(true);
  });

  test('a bank zip carries the patterns (8 KB + settings) next to BANKNAME.TXT, and they import back; samples only leaves them out', async ({ page }) => {
    const r = await page.evaluate(() => (window as any).eval(`(async () => {
      await __drop(await __makeZip(true, 'my_kit'));
      __exported = null; exportBankAsZip(); for (let i = 0; i < 30 && !__exported; i++) await __sleep(100);
      const z = await JSZip.loadAsync(__exported), root = Object.keys(z.files).filter(n => !n.includes('/')).sort();
      const ram = await z.file('test_ram.bin').async('uint8array');
      const magic = Array.from(ram.slice(8192, 8196));           // a patterns file: the 8 KB, then 69 69 80 08 + settings
      ram_dump = new Uint8Array(8192);                         // forget it, then import the export
      const ab = __exported; __exported = null; await __drop(ab);
      exportBankAsZip({ patterns: false });
      for (let i = 0; i < 30 && !__exported; i++) await __sleep(100);
      const root2 = Object.keys((await JSZip.loadAsync(__exported)).files).filter(n => !n.includes('/'));
      return { root, same: __ram.every((v, i) => v === ram[i]), magic, back: ram_dump.every((v, i) => v === __ram[i]), root2 };
    })()`));
    expect(r).toEqual({ root: ['BANKNAME.TXT', 'test_ram.bin'], same: true, magic: [0x69, 0x69, 0x80, 0x08], back: true, root2: ['BANKNAME.TXT'] });
  });
});
