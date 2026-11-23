import { test, expect } from '@playwright/test';

// Pattern Editor playback: steps are scheduled on the audio clock, and moving the BPM slider while
// playing changes the speed from the next step on (it used to need Stop + Play).

test('BPM changes while the pattern plays', async ({ page }) => {
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  const r = await page.evaluate(async () => {
    const w = window as any, sleep = (ms: number) => new Promise(res => setTimeout(res, ms));
    w.eval('audio_init()'); await w.eval('actx.resume()');
    if (w.eval('actx.state') !== 'running') return { skipped: true };
    w.eval(`seqSetStepCount(16);
      for (let v = 0; v < SEQ_NV; v++) for (let s = 0; s < 32; s++) { seqSteps[v][s] = 0; seqShifts[v][s] = 0; seqRatchet[v][s] = 1; }
      for (let s = 0; s < 16; s++) seqSteps[0][s] = 2;
      window.__hits = []; seqPlayVoice = (v, val, when) => { if (v === 0) window.__hits.push(when); };`);
    const bpm = document.getElementById('seqBpmIn') as HTMLInputElement;
    bpm.value = '120'; bpm.dispatchEvent(new Event('input', { bubbles: true }));
    w.eval('seqStartPlay()'); await sleep(1200);
    const at = w.eval('actx.currentTime');
    bpm.value = '240'; bpm.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(1200); w.eval('seqStopPlay()');
    const h: number[] = w.__hits, gaps = h.slice(1).map((t, i) => Math.round(10000 * (t - h[i])) / 10);
    return { skipped: false,
      before: [...new Set(gaps.filter((g, i) => h[i + 1] < at - 0.15))],
      after: [...new Set(gaps.filter((g, i) => h[i] > at + 0.15))] };
  });
  test.skip(r.skipped, 'audio context could not start in this browser');
  expect(r.before).toEqual([125]);   // 120 BPM: a 1/16 step is 125 ms
  expect(r.after).toEqual([62.5]);   // 240 BPM: 62.5 ms, without stopping
});
