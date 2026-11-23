import { test, expect } from '@playwright/test';

// The Drum Synth section of the Sample Editor

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/luma1/');
});

test('every preset makes a sound of its length, peaking just under full scale', async ({ page }) => {
  const results = await page.evaluate(`Object.keys(DS_PRESETS).map(name => {
    const p = { ...DS_DEFAULTS, ...DS_PRESETS[name] };
    const x = dsRender(p, 24000);
    let peak = 0, crossings = 0;
    for (let i = 0; i < x.length; i++) {
      peak = Math.max(peak, Math.abs(x[i]));
      if (i && (x[i] >= 0) !== (x[i - 1] >= 0)) crossings++;
    }
    return { name, length: x.length, expected: dsLengthSamples(p.length), peak, crossingsPerMs: crossings / (x.length / 24) };
  })`) as { name: string, length: number, expected: number, peak: number, crossingsPerMs: number }[];
  for (const r of results) {
    expect(r.length, r.name).toBe(r.expected);
    expect(r.peak, r.name).toBeCloseTo(0.95, 2);
  }
  // A kick is low, a hi-hat is bright
  const rate = (name: string) => results.find(r => r.name === name)!.crossingsPerMs;
  expect(rate('Bass')).toBeLessThan(0.5);
  expect(rate('Hihat')).toBeGreaterThan(5);
});

test('the same settings make the same sample', async ({ page }) => {
  const same = await page.evaluate(`(() => {
    const p = { ...DS_DEFAULTS, ...DS_PRESETS.Snare };
    const a = dsRender(p, 24000), b = dsRender(p, 24000);
    return a.every((v, i) => v === b[i]);
  })()`);
  expect(same).toBe(true);
});

test('choosing a preset puts it in the editor; a control changes it; the synth\'s Undo goes back', async ({ page }) => {
  await page.click('#ds_toggle');
  await expect(page.locator('#ds_preset')).toBeVisible();
  await page.selectOption('#ds_preset', 'Snare');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(8192);
  await expect(page.locator('#sample_name')).toHaveValue('snare');
  const snare = await page.evaluate('Array.from(editorSampleData)');

  // Longer decay on the noise: moving a slider makes the sound again
  await page.locator('#ds_noiseDecay').fill('700'); // one move: input, then change
  await expect.poll(() => page.evaluate('dsParams.noiseDecay')).toBeGreaterThan(180);
  await expect.poll(async () => JSON.stringify(await page.evaluate('Array.from(editorSampleData)')) !== JSON.stringify(snare)).toBe(true);
  await expect(page.locator('#ds_noiseDecay_value')).toHaveText(/^\d+ ms$/);
  const longer = await page.evaluate('dsParams.noiseDecay');

  // Length: a slot size
  await page.selectOption('#ds_length', '2k');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(2048);

  // The synth's Undo steps back through its settings, making the sound again
  await page.click('#ds_undo');
  await expect(page.locator('#ds_length')).toHaveValue('8k');
  expect(await page.evaluate('dsParams.noiseDecay')).toBe(longer);
  await page.click('#ds_undo');
  await expect(page.locator('#ds_noiseDecay_value')).toHaveText('180 ms');
  expect(await page.evaluate('Array.from(editorSampleData)')).toEqual(snare);
  await page.click('#ds_redo');
  expect(await page.evaluate('dsParams.noiseDecay')).toBe(longer);
});

test('Repeat plays the sound over and over until turned off or the section closes', async ({ page }) => {
  await page.click('#ds_toggle');
  await page.click('#ds_repeat');
  await expect(page.locator('#ds_repeat')).toHaveValue('Repeat On');
  expect(await page.evaluate('dsRepeatTimer !== null')).toBe(true);
  await page.click('#ds_repeat');
  await expect(page.locator('#ds_repeat')).toHaveValue('Repeat Off');
  expect(await page.evaluate('dsRepeatTimer')).toBeNull();
  await page.click('#ds_repeat');
  await page.click('#ds_toggle'); // close
  expect(await page.evaluate('dsRepeatTimer')).toBeNull();
  await expect(page.locator('#ds_repeat')).toHaveValue('Repeat Off');
});

test('the section opens and closes, and stays as it was left', async ({ page }) => {
  await expect(page.locator('#drum_synth_controls')).toBeHidden();
  await page.click('#ds_toggle');
  await expect(page.locator('#drum_synth_controls')).toBeVisible();
  await page.reload();
  await expect(page.locator('#drum_synth_controls')).toBeVisible();
  await page.click('#ds_toggle');
  await expect(page.locator('#drum_synth_controls')).toBeHidden();
});

test('LM-1 hi-hat loop: loops without a seam; dragged to HIHAT it takes its Decay and Random start', async ({ page }) => {
  await page.click('#ds_toggle');
  await page.selectOption('#ds_preset', 'LM-1 Hihat');
  await expect(page.locator('#ds_type')).toHaveValue('LM-1 hi-hat loop');
  // The one-shot Body is hidden; the Roll and the slot's hi-hat controls are shown
  await expect(page.locator('#ds_bodyLevel')).toBeHidden();
  await expect(page.locator('#ds_rollRate')).toBeVisible();
  await expect(page.locator('#ds_hhDecay')).toBeVisible();
  await page.evaluate(`dsParams.hhDecay = 900; dsParams.hhRandom = "on"; dsShowParams(); dsGenerate()`);
  expect(await page.evaluate('editorSampleLength')).toBe(32768);   // a 16k hi-hat loop would loop with 16 KB of silence on the Luma-1, so it is made 32k

  const loop = await page.evaluate(`(() => {
    const x = ulawBytesToFloat(editorSampleData);
    let typical = 0;
    for (let i = 1; i < x.length; i++) typical += Math.abs(x[i] - x[i - 1]);
    const rms = [];
    for (let i = 0; i + 480 <= x.length; i += 480) {
      let s = 0;
      for (let k = i; k < i + 480; k++) s += x[k] * x[k];
      rms.push(Math.sqrt(s / 480));
    }
    return { seam: Math.abs(x[0] - x[x.length - 1]), typical: typical / (x.length - 1), spread: Math.max(...rms) / Math.min(...rms) };
  })()`) as { seam: number, typical: number, spread: number };
  expect(loop.seam).toBeLessThan(loop.typical * 3);
  expect(loop.spread).toBeLessThan(3); // steady enough to sound the same from anywhere

  await page.evaluate('copyWaveFormBetweenSlots(255, DRUM_HIHAT)');
  expect(await page.evaluate('[hhSettings.decayMs, hhSettings.randomStart, seqHhDecayMs]')).toEqual([900, true, 900]);
  await expect(page.locator('#hh_decay_value')).toHaveText('900 ms');
  await expect(page.locator('#hh_random')).toHaveValue('Random Start On');

  // A one-shot brings nothing along
  await page.selectOption('#ds_preset', 'Snare');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(8192);
  await page.evaluate('copyWaveFormBetweenSlots(255, DRUM_HIHAT)');
  expect(await page.evaluate('hhSettings.decayMs')).toBe(900);
});

test('Effects: echoes are delayed, fading copies; distortion changes the shape', async ({ page }) => {
  const r = await page.evaluate(`(() => {
    // A single click, echoed 3 times 10 ms apart, each copy half as loud
    const p = { ...DS_DEFAULTS, click: 100, length: "2k", echoes: 3, echoDelay: 10, echoFade: 50 };
    const x = dsRender(p, 24000);
    const at = (ms) => Math.max(...Array.from(x.slice(ms * 24, ms * 24 + 12)).map(Math.abs));
    const dry = dsRender({ ...p, echoes: 0 }, 24000);
    const clipped = dsRender({ ...DS_DEFAULTS, ...DS_PRESETS.Bass, length: "4k", distortion: "hard clip", distortionAmount: 80 }, 24000);
    const plain = dsRender({ ...DS_DEFAULTS, ...DS_PRESETS.Bass, length: "4k" }, 24000);
    // Clipping flattens the tops: more samples near the peak
    const nearPeak = (y) => y.filter(v => Math.abs(v) > 0.9).length;
    return { first: at(0), second: at(10), third: at(20), fourth: at(30), fifth: at(40),
      dryLater: Math.max(...Array.from(dry.slice(240)).map(Math.abs)), clipped: nearPeak(clipped), plain: nearPeak(plain) };
  })()`) as any;
  expect(r.second / r.first).toBeCloseTo(0.5, 1);
  expect(r.third / r.second).toBeCloseTo(0.5, 1);
  expect(r.fourth / r.third).toBeCloseTo(0.5, 1);
  expect(r.fifth).toBeLessThan(0.01); // only 3 copies
  expect(r.dryLater).toBeLessThan(0.01);
  expect(r.clipped).toBeGreaterThan(r.plain * 3);
});

test('switching a kick to a hi-hat loop starts as the LM-1 roll, with no click where it loops', async ({ page }) => {
  await page.click('#ds_toggle');
  await page.selectOption('#ds_preset', 'Bass');
  await page.selectOption('#ds_type', 'LM-1 hi-hat loop');
  await expect(page.locator('#ds_preset')).toHaveValue('LM-1 Hihat');
  await expect(page.locator('#ds_rollRate_value')).toHaveText('32 /s');
  await expect(page.locator('#ds_rollHitDecay_value')).toHaveText('90 ms');
  await expect(page.locator('#ds_rollVariation_value')).toHaveText('30 %');
  await expect.poll(() => page.evaluate('editorSampleLength')).toBe(32768);   // hi-hat loops are 4k, 8k or 32k
  const seam = await page.evaluate(`(() => {
    const x = ulawBytesToFloat(editorSampleData);
    let typical = 0;
    for (let i = 1; i < x.length; i++) typical += Math.abs(x[i] - x[i - 1]);
    return Math.abs(x[0] - x[x.length - 1]) / (typical / (x.length - 1));
  })()`) as number;
  expect(seam).toBeLessThan(3);
});

