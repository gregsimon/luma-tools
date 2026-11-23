import { test, expect, Page } from '@playwright/test';

// The HIHAT slot: Flatten, and the envelope a hit gets

const N = 16384;

// A mallet roll: noise whose loudness swells and fades, with the ends at
// different levels so it clicks where it loops
async function loadRoll(page: Page) {
  await page.evaluate((n) => {
    const x = new Float32Array(n);
    let seed = 1;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647 * 2 - 1;
    for (let i = 0; i < n; i++) x[i] = rand() * (0.15 + 0.8 * Math.abs(Math.sin(i / n * 7))) * (1 - 0.7 * i / n);
    (window as any).rollBytes = (window as any).floatToUlawBytes(x);
  }, N);
  await page.evaluate('bank[DRUM_HIHAT].sampleData = rollBytes; bank[DRUM_HIHAT].sampleLength = rollBytes.length; bank[DRUM_HIHAT].sample_rate = 24000; redrawAllWaveforms()');
}

// Loudness over 10 ms windows: [min, max]
function loudnessRange(page: Page) {
  return page.evaluate(`(() => {
    const x = ulawBytesToFloat(bank[DRUM_HIHAT].sampleData);
    const win = 240, rms = [];
    for (let i = 0; i + win <= x.length; i += win) {
      let s = 0;
      for (let k = i; k < i + win; k++) s += x[k] * x[k];
      rms.push(Math.sqrt(s / win));
    }
    return [Math.min(...rms), Math.max(...rms)];
  })()`) as Promise<number[]>;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/luma1/');
  await loadRoll(page);
});

test('Flatten evens out the loudness, removes the loop click, and turns off again', async ({ page }) => {
  const [lo0, hi0] = await loudnessRange(page);
  expect(hi0 / lo0).toBeGreaterThan(4);

  await page.click('#hh_flatten');
  await expect(page.locator('#hh_flatten')).toHaveValue('Flatten On');
  const [lo1, hi1] = await loudnessRange(page);
  expect(hi1 / lo1).toBeLessThan(2);
  expect(await page.evaluate('bank[DRUM_HIHAT].sampleData.length')).toBe(N);

  // Across the loop point it steps no more than it does between neighbouring samples
  const steps = await page.evaluate(`(() => {
    const x = ulawBytesToFloat(bank[DRUM_HIHAT].sampleData);
    let typical = 0;
    for (let i = 1; i < x.length; i++) typical += Math.abs(x[i] - x[i - 1]);
    return { seam: Math.abs(x[0] - x[x.length - 1]), typical: typical / (x.length - 1) };
  })()`) as { seam: number, typical: number };
  expect(steps.seam).toBeLessThan(steps.typical * 3);

  // Level sets the peak
  await page.locator('#hh_level').fill('50');
  const peak = await page.evaluate('Math.max(...ulawBytesToFloat(bank[DRUM_HIHAT].sampleData).map(Math.abs))') as number;
  expect(peak).toBeGreaterThan(0.45);
  expect(peak).toBeLessThan(0.55);

  await page.click('#hh_flatten');
  expect(await page.evaluate('Array.from(bank[DRUM_HIHAT].sampleData)')).toEqual(await page.evaluate('Array.from(rollBytes)'));
});

test('a sample dropped on the slot while Flatten is on is flattened too', async ({ page }) => {
  await page.click('#hh_flatten');
  await loadRoll(page); // a new sample arrives
  const [lo, hi] = await loudnessRange(page);
  expect(hi / lo).toBeLessThan(2);
});

test('a hit is the loop under a decaying envelope, from a random point', async ({ page }) => {
  const hit = await page.evaluate(() => {
    const w = window as any;
    const x = new Float32Array(1000).fill(0.5);
    const out = w.hhRenderHit(x, 24000, 900, 100);
    return { length: out.length, at1ms: out[24], at100ms: out[2400], wraps: out[100] };
  });
  expect(hit.length).toBeGreaterThan(2400 * 1.5);  // runs past the decay time
  expect(hit.at1ms).toBeCloseTo(0.5, 2);            // the attack is over at 1 ms
  expect(hit.at100ms / 0.5).toBeCloseTo(Math.exp(-5), 2); // -43 dB at the decay time
  expect(hit.wraps).toBeGreaterThan(0);            // reads on past the loop's end

  // Random start is off at first: every hit starts at the beginning
  expect(await page.evaluate('audio_init(); playHihatHit(24000).stop(); hhLastStart')).toBe(0);
  await page.click('#hh_random');
  const starts = await page.evaluate(`(() => {
    audio_init();
    const seen = new Set();
    for (let i = 0; i < 5; i++) { playHihatHit(24000).stop(); seen.add(hhLastStart); }
    return seen.size;
  })()`);
  expect(starts).toBeGreaterThan(1);
});

test('Decay is the same setting as the Pattern Editor HH DECAY', async ({ page }) => {
  await page.locator('#hh_decay').fill('800');
  await expect(page.locator('#hh_decay_value')).toHaveText('800 ms');
  expect(await page.evaluate('seqHhDecayMs')).toBe(800);
  await expect(page.locator('#seqHhDecayR')).toHaveValue('800');

  await page.evaluate(() => {
    const seq = document.getElementById('seqHhDecayR') as HTMLInputElement;
    seq.value = '400';
    seq.dispatchEvent(new Event('input'));
  });
  await expect(page.locator('#hh_decay')).toHaveValue('400');
  expect(await page.evaluate('hhSettings.decayMs')).toBe(400);
});

test('hi-hat controls are hidden in Luma-Mu mode', async ({ page }) => {
  await expect(page.locator('#hh_controls')).toBeVisible();
  await page.selectOption('#device_mode', 'lumamu');
  await expect(page.locator('#hh_controls')).toBeHidden();
});

test('the Controls button hides the controls, and the slot is as tall as the others', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  const height = (id: string) => page.evaluate((i) => document.getElementById(i)!.parentElement!.getBoundingClientRect().height, id);
  expect(await height('canvas_slot_2')).toBeGreaterThan(await height('canvas_slot_3'));
  await page.click('#hh_toggle');
  await expect(page.locator('#hh_flatten')).toBeHidden();
  expect(await height('canvas_slot_2')).toBe(await height('canvas_slot_3'));
  await page.reload();
  await expect(page.locator('#hh_flatten')).toBeHidden();
  await page.click('#hh_toggle');
  await expect(page.locator('#hh_flatten')).toBeVisible();
});
