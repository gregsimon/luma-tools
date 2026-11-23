import { test, expect, Page } from '@playwright/test';

// A bank whose slots hold parts of a longer sample (Auto Chop, a selection)
// saves and loads those parts, not the whole sample

// The editor holds a ramp; the slot gets samples 1000..2999 of it
async function chopIntoSlot(page: Page, slot: number) {
  await page.evaluate(() => {
    const u = new Uint8Array(8000);
    for (let i = 0; i < u.length; i++) u[i] = (i * 7) & 0xff || 1;
    (window as any).openInSampleEditor(u.buffer, 'Multi.bin');
  });
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(8000);
  await page.evaluate(`editor_in_point = 1000; editor_out_point = 2999; copyWaveFormBetweenSlots(255, ${slot})`);
  return page.evaluate('Array.from(editorSampleData.slice(1000, 3000))') as Promise<number[]>;
}

const slotSound = (page: Page, slot: number) =>
  page.evaluate(`Array.from(bank[${slot}].sampleData.slice(0, bank[${slot}].sampleLength))`) as Promise<number[]>;

async function loadZip(page: Page, zip: number[]) {
  await page.evaluate((z) => (window as any).openInSampleEditor(new Uint8Array(z).buffer, 'Bank.zip'), zip);
  await page.waitForFunction('!isImporting');
}

test.beforeEach(async ({ page }) => {
  await page.goto('/luma1/');
  await page.evaluate('audio_init()');
});

test('a slot holding part of a sample saves that part as its .bin, and loads back the same', async ({ page }) => {
  const part = await chopIntoSlot(page, 7);
  const zip = await page.evaluate(`bankZipBlob("Chopped").then(b => b.arrayBuffer()).then(a => Array.from(new Uint8Array(a)))`) as number[];
  const folderName = await page.evaluate('slot_names[7]') as string;
  const bin = await page.evaluate(async ([z, folder]) => {
    const zip = await (window as any).JSZip.loadAsync(new Uint8Array(z as number[]));
    const file = Object.values(zip.files).find((f: any) => f.name.startsWith(folder + '/') && f.name.endsWith('.bin')) as any;
    return Array.from(await file.async('uint8array'));
  }, [zip, folderName] as [number[], string]);
  expect(bin).toEqual(part);

  // Clear the slot, then load the bank: the part comes back, padded to a whole 1 KB
  await page.evaluate('bank[7].sampleData = null; bank[7].sampleLength = 0');
  await loadZip(page, zip);
  const sound = await slotSound(page, 7);
  expect(sound.slice(0, part.length)).toEqual(part);
  expect(sound.length).toBe(2048);
});

test('a bank saved before the fix, with the whole sample in a slot\'s .bin, loads the part from its .wav', async ({ page }) => {
  const part = await chopIntoSlot(page, 7);
  // What Save Bank used to write: the whole editor sample as the .bin, the part as the .wav
  const zip = await page.evaluate(`(async () => {
    const zip = new JSZip();
    zip.file('BANKNAME.TXT', 'Old');
    const folder = zip.folder(slot_names[7]);
    folder.file('Multi.bin', editorSampleData.slice());
    const audio = createAudioBufferFromBytes(bank[7].sampleData, 24000);
    const encoder = new WavAudioEncoder(24000, 1);
    encoder.encode([audio.getChannelData(0)]);
    folder.file('Multi.wav', encoder.finish());
    return Array.from(new Uint8Array(await zip.generateAsync({ type: 'uint8array' })));
  })()`) as number[];
  await page.evaluate('bank[7].sampleData = null; bank[7].sampleLength = 0');
  await loadZip(page, zip);
  const sound = await slotSound(page, 7);
  expect(sound.length).toBe(2048); // not 8192, the whole sample
  // The .wav round trip through 16-bit audio is exact for uLaw bytes, except signed zero
  const same = sound.slice(0, part.length).filter((b, i) => b === part[i] || (b & 0x7f) === 0 && (part[i] & 0x7f) === 0).length;
  expect(same).toBe(part.length);
});
