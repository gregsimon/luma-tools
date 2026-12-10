import { test, expect, Page } from '@playwright/test';

// Luma-Mu Advanced tab (mu/advanced.html): PicoROM FW Update Mode. As `picorom usb-boot <name>` (PicoROM v1.7) does: open the serial
// port, read "PicoROM Hello", send the Bootsel packet F9 00 (no reply), so the PicoROM restarts as the
// RPI-RP2 drive for a new firmware (DAC or PicoROM ROM). A warning dialog comes first.

async function openWithMockPicoROM(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__written = [] as number[];
    w.__requested = 0;
    const enc = new TextEncoder();
    let push: ((b: Uint8Array) => void) | null = null;
    const port: any = {
      open: async () => {},
      close: async () => {},
      setSignals: async ({ dataTerminalReady }: any) => { if (dataTerminalReady) push?.(enc.encode('PicoROM Hello')); },
      get readable() {
        return new ReadableStream({ start(c) { push = (b) => c.enqueue(b); } });
      },
      get writable() {
        return new WritableStream({
          write(chunk: Uint8Array) {
            w.__written.push(...chunk);
            // ParameterGet "name" → Parameter "LumaMu"
            if (chunk[0] === 21) { const v = enc.encode('LumaMu\0'); push?.(new Uint8Array([22, v.length, ...v])); }
          },
        });
      },
    };
    // navigator.serial is a read-only getter in Chrome: replace it with defineProperty
    Object.defineProperty(navigator, 'serial', { configurable: true,
      value: { requestPort: async () => { w.__requested++; return port; }, getPorts: async () => [port] } });
  });
  await page.goto('/luma1/mu/advanced.html');
  await expect(page.locator('#usb_boot_picorom')).toHaveText('PicoROM FW Update Mode');
  // It says which firmware it works from, and how to leave the DAC firmware
  await expect(page.locator('#advanced_page')).toContainText('PicoROM MIDI firmware');
  await expect(page.locator('#advanced_page')).toContainText('USB');
  await expect(page.locator('#advanced_page')).toContainText('GND');
}

test('Cancel in the warning sends nothing to the PicoROM', async ({ page }) => {
  await openWithMockPicoROM(page);
  await page.click('#usb_boot_picorom');
  const dialog = page.locator('#usb_boot_dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('RPI-RP2');
  await expect(dialog).toContainText('may be lost');
  await dialog.locator('button[value="cancel"]').click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => (window as any).__requested)).toBe(0);
  expect(await page.evaluate(() => (window as any).__written.length)).toBe(0);
  await expect(page.locator('#app_status')).toContainText('canceled');
});

test('Confirming sends the Bootsel packet (F9 00) after the greeting, as picorom usb-boot does', async ({ page }) => {
  await openWithMockPicoROM(page);
  await page.click('#usb_boot_picorom');
  await page.locator('#usb_boot_dialog button[value="boot"]').click();
  await expect(page.locator('#app_status')).toContainText('PicoROM "LumaMu" is in firmware update mode');
  const written: number[] = await page.evaluate(() => (window as any).__written);
  // ParameterGet "name" (for the message), then Bootsel
  expect(written.slice(0, 2)).toEqual([21, 5]);
  expect(written.slice(-2)).toEqual([0xf9, 0x00]);
  await expect(page.locator('#usb_boot_picorom')).toBeEnabled();
});
