import { test, expect, Page } from '@playwright/test';

// Pattern Editor MIDI sync (luma_midisync.js): the Sync menu beside BPM picks Internal sync or a MIDI
// input; with an input, its clock (24 per quarter note, 6 per step) moves the steps and sets the tempo,
// and Start / Stop / Continue / Song Position play and stop the pattern.

async function openWithMockMidi(page: Page, savedInput = '') {
  await page.addInitScript((saved) => {
    const listeners = new Set<(e: any) => void>();
    const input: any = {
      id: 'clock-in', name: 'Mock Clock', manufacturer: 'Test', state: 'connected', connection: 'open', type: 'input',
      onmidimessage: null,
      addEventListener: (_t: string, f: any) => listeners.add(f),
      removeEventListener: (_t: string, f: any) => listeners.delete(f),
    };
    const access: any = { inputs: new Map([['clock-in', input]]), outputs: new Map(), sysexEnabled: true, onstatechange: null };
    (navigator as any).requestMIDIAccess = () => Promise.resolve(access);
    // Sends one message; ts: its time stamp (performance.now ms), now by default
    (window as any).__send = (bytes: number[], ts?: number) => {
      const e = { data: new Uint8Array(bytes), timeStamp: ts ?? performance.now() };
      listeners.forEach(f => f(e));
      if (input.onmidimessage) input.onmidimessage(e);
    };
    (window as any).__listeners = () => listeners.size;
    if (saved) localStorage.setItem('seqSyncInput', saved);
  }, savedInput);
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  // the default pattern bank loads first (its status message would cover the ones checked here)
  await page.waitForFunction(() => (window as any).eval('!!seqCurrentRam'));
  return page.evaluate(async () => {
    const w = window as any;
    w.eval('audio_init()'); await w.eval('actx.resume()');
    // a kick on every step, its times collected instead of played
    w.eval(`seqSetStepCount(16);
      for (let v = 0; v < SEQ_NV; v++) for (let s = 0; s < 32; s++) { seqSteps[v][s] = 0; seqShifts[v][s] = 0; seqRatchet[v][s] = 1; }
      for (let s = 0; s < 16; s++) seqSteps[0][s] = 2;
      window.__hits = []; seqPlayVoice = (v, val, when) => { if (v === 0) window.__hits.push(when); };`);
    return w.eval('actx.state') === 'running';
  });
}

test('the Sync menu lists Internal sync and the MIDI inputs, and is remembered', async ({ page }) => {
  await openWithMockMidi(page);
  const sel = page.locator('#seqSyncSel');
  await expect(sel.locator('option')).toHaveText(['Internal sync', 'Mock Clock']);
  await expect(sel).toHaveValue('');
  await expect(page.locator('#seqBpmIn')).toBeEnabled();

  await sel.selectOption('Mock Clock');
  expect(await page.evaluate(() => localStorage.getItem('seqSyncInput'))).toBe('Mock Clock');
  expect(await page.evaluate(() => (window as any).__listeners())).toBe(1);
  await expect(page.locator('#seqBpmIn')).toBeDisabled();
  await expect(page.locator('#seqBpmLbl')).toHaveText('--');   // no clock yet

  await sel.selectOption('');
  expect(await page.evaluate(() => (window as any).__listeners())).toBe(0);
  await expect(page.locator('#seqBpmIn')).toBeEnabled();
  await expect(page.locator('#seqBpmLbl')).toHaveText(await page.locator('#seqBpmIn').inputValue());
});

test('a saved input that is not plugged in stays listed', async ({ page }) => {
  await openWithMockMidi(page, 'Old Interface');
  await expect(page.locator('#seqSyncSel option')).toHaveText(['Internal sync', 'Mock Clock', 'Old Interface (not connected)']);
  await expect(page.locator('#seqSyncSel')).toHaveValue('Old Interface');
});

test('MIDI clock sets the step timing and tempo; Start, Stop, Continue and Song Position', async ({ page }) => {
  const audio = await openWithMockMidi(page, 'Mock Clock');
  test.skip(!audio, 'audio context could not start in this browser');
  const r = await page.evaluate(async () => {
    const w = window as any, sleep = (ms: number) => new Promise(res => setTimeout(res, ms));
    const out: any = {};
    // Clocks at 100 BPM (25 ms apart), stamped ahead so the timing is exact
    let t = performance.now() + 50;
    const clocks = (n: number, ms = 25) => { for (let i = 0; i < n; i++) { w.__send([0xF8], t); t += ms; } };
    clocks(24);                                   // running clock, transport stopped: nothing plays
    out.idle = { playing: w.eval('seqPlaying'), hits: w.__hits.length, label: document.getElementById('seqBpmLbl')!.textContent };

    w.__send([0xFA], t);                          // Start
    out.startPlaying = w.eval('seqPlaying');
    clocks(6 * 16);                               // one bar: 16 steps
    const h: number[] = w.__hits;
    out.bar = { n: h.length, gaps: [...new Set(h.slice(1).map((x, i) => Math.round((x - h[i]) * 10000) / 10))] };
    out.label = document.getElementById('seqBpmLbl')!.textContent;

    w.__send([0xFC], t);                          // Stop
    out.stopped = !w.eval('seqPlaying');
    w.__hits.length = 0; clocks(12);
    out.hitsWhileStopped = w.__hits.length;

    // Song Position 4 (1/16 steps), then Continue: the next step heard is step 5
    w.__send([0xF2, 4, 0], t); w.__send([0xFB], t);
    out.contPlaying = w.eval('seqPlaying');
    out.contStep = w.eval('seqPlayStep');
    clocks(6); out.afterOneStep = w.eval('seqPlayStep');
    w.__send([0xFC], t);

    // Tempo change: 150 BPM (≈16.67 ms clocks)
    w.__hits.length = 0; w.__send([0xFA], t); clocks(6 * 8, 50 / 3);
    const h2: number[] = w.__hits;
    out.fastGap = Math.round((h2[h2.length - 1] - h2[1]) / (h2.length - 2) * 10000) / 10;
    w.__send([0xFC], t);
    await sleep(10);
    return out;
  });
  expect(r.idle.playing).toBe(false);
  expect(r.idle.hits).toBe(0);
  expect(r.idle.label).toBe('100.0');            // the clock's tempo shows even while stopped
  expect(r.startPlaying).toBe(true);
  expect(r.bar.n).toBe(16);
  expect(r.bar.gaps).toEqual([150]);             // 100 BPM: a 1/16 step is 150 ms
  expect(r.label).toBe('100.0');
  expect(r.stopped).toBe(true);
  expect(r.hitsWhileStopped).toBe(0);
  expect(r.contPlaying).toBe(true);
  expect(r.contStep).toBe(4);                    // 0-based: step 5 plays first
  expect(r.afterOneStep).toBe(5);
  expect(r.fastGap).toBe(100);                   // 150 BPM: 100 ms
});

test('Play with MIDI sync waits for the clock, and joins it in step', async ({ page }) => {
  const audio = await openWithMockMidi(page, 'Mock Clock');
  test.skip(!audio, 'audio context could not start in this browser');
  const r = await page.evaluate(async () => {
    const w = window as any, sleep = (ms: number) => new Promise(res => setTimeout(res, ms));
    w.eval('seqStartPlay()');
    // Play starts once the audio is running, which can take a moment on a busy machine
    for (let i = 0; i < 150 && !/Waiting for MIDI clock/.test(document.getElementById('seqStatus')!.textContent || ''); i++) await sleep(20);
    const waiting = { playing: w.eval('seqPlaying'), hits: w.__hits.length, status: document.getElementById('seqStatus')!.textContent };
    let t = performance.now() + 50;
    w.__send([0xFA], t);
    for (let i = 0; i < 6 * 4 + 3; i++) { w.__send([0xF8], t); t += 20; }  // 4 steps and half of the 5th
    w.eval('seqStopPlay()');
    const afterStop = w.__hits.length;
    // Play again while the song is at clock 27: the first step heard is step 6 (clock 30)
    w.eval('seqStartPlay()'); await sleep(20);
    const joinStep = w.eval('seqPlayStep');
    w.eval('seqStopPlay()');
    return { waiting, afterStop, joinStep };
  });
  expect(r.waiting.playing).toBe(true);
  expect(r.waiting.hits).toBe(0);
  expect(r.waiting.status).toContain('Waiting for MIDI clock from Mock Clock');
  expect(r.afterStop).toBe(5);
  expect(r.joinStep).toBe(5);
});

test('Internal sync plays from the BPM slider as before', async ({ page }) => {
  const audio = await openWithMockMidi(page);
  test.skip(!audio, 'audio context could not start in this browser');
  const r = await page.evaluate(async () => {
    const w = window as any, sleep = (ms: number) => new Promise(res => setTimeout(res, ms));
    const bpm = document.getElementById('seqBpmIn') as HTMLInputElement;
    bpm.value = '120'; bpm.dispatchEvent(new Event('input', { bubbles: true }));
    w.__send([0xFA]);                     // MIDI from the input is ignored on Internal sync
    const startedByMidi = w.eval('seqPlaying');
    w.eval('seqStartPlay()'); await sleep(700); w.eval('seqStopPlay()');
    const h: number[] = w.__hits;
    return { startedByMidi, gaps: [...new Set(h.slice(1).map((x, i) => Math.round((x - h[i]) * 10000) / 10))] };
  });
  expect(r.startedByMidi).toBe(false);
  expect(r.gaps).toEqual([125]);
});
