import { test, expect, Page } from '@playwright/test';

// Chains (luma_sequencer.js): pick one of the 8, then Play or Edit. Editing drags patterns from
// Pattern Selection into the chain's links, moves links and deletes them. The chain is 100
// bytes of the patterns' 8 KB: its links are bytes 1–99 (the Luma-1 never plays byte 0), ABh
// after the last.

const ev = (page: Page, expr: string) => page.evaluate(expr);
const links = (page: Page, chain = 1) => page.evaluate(c => (window as any).seqGetChainLinks((0, eval)('seqCurrentRam'), c), chain) as Promise<number[]>;
const chainBytes = (page: Page, chain: number) => page.evaluate(c => {
  const ev = (0, eval), off = ev('SEQ_CHAIN_BASE') + (c - 1) * 100;
  return Array.from(ev('seqCurrentRam').slice(off, off + 100)) as number[];
}, chain);
const linkTile = (page: Page, i: number) => page.locator(`#seqChLinks .seq-chain-link[data-i="${i}"]`);
const endTile = (page: Page) => page.locator('#seqChLinks .seq-ch-slot').first();
const pattern = (page: Page, slot: number) => page.locator(`.seq-pp-btn[data-slot="${slot}"]`);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/luma1/');
  await page.click('#pattern_editor_tab_button');
  await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
});

test('a chain\'s links are bytes 1–99, ending at ABh; byte 0 is never a link', async ({ page }) => {
  // The default bank's chain 1: byte 0 is 52h, then patterns 00–24, then ABh
  const raw = await chainBytes(page, 1);
  expect(raw[0]).toBe(0x52);
  expect(await links(page, 1)).toEqual(Array.from({ length: 25 }, (_, i) => i));
  // its other chains are as a Luma-1 leaves them: one link, pattern 00
  for (let c = 2; c <= 8; c++) expect(await links(page, c)).toEqual([0]);
  const r = await page.evaluate(() => {
    const w = window as any, ev = (0, eval), start: Uint8Array = ev('seqCurrentRam');
    const off = ev('SEQ_CHAIN_BASE') + 2 * 100;
    const out: any = {};
    // writing chain 3 changes only its bytes 1–99
    const ram: Uint8Array = w.seqRamWithChain(start, 3, [5, 7, 99]);
    out.changed = [...ram.keys()].filter(i => ram[i] !== start[i]).every(i => i > off && i < off + 100);
    out.bytes = Array.from(ram.slice(off, off + 6));
    out.links = w.seqGetChainLinks(ram, 3);
    out.tail = ram.slice(off + 4, off + 100).every((b: number) => b === 0xAB);
    // 99 links fill it, with no end mark
    const full = w.seqRamWithChain(start, 3, Array.from({ length: 99 }, (_, i) => i));
    out.full = w.seqGetChainLinks(full, 3).length;
    // a number over 99 plays as pattern 00
    const odd = new Uint8Array(start); odd[off + 1] = 0xC8; odd[off + 2] = 0xAB;
    out.odd = w.seqGetChainLinks(odd, 3);
    // all zeros: empty
    out.empty = w.seqGetChainLinks(w.seqRamWithChain(start, 3, []), 3);
    return out;
  });
  expect(r.changed).toBe(true);
  expect(r.bytes).toEqual([0xAB, 5, 7, 99, 0xAB, 0xAB]);
  expect(r.links).toEqual([5, 7, 99]);
  expect(r.tail).toBe(true);
  expect(r.full).toBe(99);
  expect(r.odd).toEqual([0]);
  expect(r.empty).toEqual([]);
});

test('Play and Edit wait for a chain to be picked; Edit opens its links in view of Pattern Selection', async ({ page }) => {
  await expect(page.locator('#seqPlayChainBtn')).toBeDisabled();
  await expect(page.locator('#seqEditChainBtn')).toBeDisabled();
  await expect(page.locator('#seqChEdit')).toBeHidden();
  await page.click('.seq-ch-btn[data-chain="1"]');
  await expect(page.locator('.seq-ch-btn[data-chain="1"]')).toHaveClass(/seq-ch-active/);
  await expect(page.locator('#seqPlayChainBtn')).toBeEnabled();
  await expect(page.locator('#seqEditChainBtn')).toBeEnabled();
  await page.click('#seqEditChainBtn');
  await expect(page.locator('#seqEditChainBtn')).toHaveValue('Done');
  await expect(page.locator('#seqChEdit')).toBeVisible();
  await expect(page.locator('#seqChCount')).toHaveText('Chain 1: 25 of 99 links.');
  // a picture of each link's pattern over its number, then empty links to the end of the row
  await expect(page.locator('#seqChLinks .seq-chain-link[data-i] img')).toHaveCount(25);
  expect(await page.locator('#seqChLinks .seq-chain-link[data-i] .seq-chain-num').allInnerTexts())
    .toEqual(Array.from({ length: 25 }, (_, i) => String(i).padStart(2, '0')));
  expect(await page.locator('#seqChLinks .seq-ch-slot').count()).toBeGreaterThan(0);
  // the page scrolls so the Chains row is near the top: the grid partly off the top
  await expect.poll(async () => (await page.locator('#seqChHeading').boundingBox())!.y).toBeLessThan(80);
  const pp = (await page.locator('#seqPpGrid').boundingBox())!;
  expect(pp.y + 30).toBeLessThan(900); // Pattern Selection's buttons in view too
  expect((await page.locator('#seqc_0_0').boundingBox())!.y).toBeLessThan(0);
  // Done closes it
  await page.click('#seqEditChainBtn');
  await expect(page.locator('#seqChEdit')).toBeHidden();
  await expect(page.locator('#seqEditChainBtn')).toHaveValue('Edit');
});

test('dragging patterns in, links about, and Delete; each one Undo step', async ({ page }) => {
  await page.click('.seq-ch-btn[data-chain="1"]');
  await page.click('#seqEditChainBtn');
  const start = Array.from({ length: 25 }, (_, i) => i);
  // a pattern onto a link goes there; the rest move along
  await pattern(page, 40).dragTo(linkTile(page, 2));
  await expect.poll(() => links(page)).toEqual([0, 1, 40, ...start.slice(2)]);
  await expect(linkTile(page, 2)).toHaveClass(/selected/);
  // onto an empty link: added at the end
  await pattern(page, 7).dragTo(endTile(page));
  await expect.poll(() => links(page)).toEqual([0, 1, 40, ...start.slice(2), 7]);
  await expect(page.locator('#seqChCount')).toHaveText('Chain 1: 27 of 99 links.');
  // a link onto another takes its place
  await linkTile(page, 2).dragTo(linkTile(page, 5));
  await expect.poll(() => links(page)).toEqual([0, 1, 2, 3, 4, 40, ...start.slice(5), 7]);
  // ...and onto an empty one goes to the end
  await linkTile(page, 0).dragTo(endTile(page));
  await expect.poll(() => links(page)).toEqual([1, 2, 3, 4, 40, ...start.slice(5), 7, 0]);
  // click one, Delete removes it
  await linkTile(page, 4).click();
  await page.keyboard.press('Delete');
  await expect.poll(() => links(page)).toEqual([1, 2, 3, 4, ...start.slice(5), 7, 0]);
  await expect(linkTile(page, 4)).toHaveClass(/selected/); // the next one
  await page.keyboard.press('Backspace');
  await expect.poll(() => links(page)).toEqual([1, 2, 3, 4, ...start.slice(6), 7, 0]);
  // the chain buttons follow
  await expect(page.locator('.seq-ch-btn[data-chain="1"]')).toContainText('25 links');
  // the byte after the last link is the end mark, byte 0 as it was
  const raw = await chainBytes(page, 1);
  expect(raw[0]).toBe(0x52);
  expect(raw[26]).toBe(0xAB);
  // Undo walks back each step, the patterns too
  for (let k = 0; k < 6; k++) await page.click('#seqUndoBtn');
  await expect.poll(() => links(page)).toEqual(start);
  await page.click('#seqRedoBtn');
  await expect.poll(() => links(page)).toEqual([0, 1, 40, ...start.slice(2)]);
});

test('a chain keeps one link, holds 99 at most, and an empty one can be built', async ({ page }) => {
  await page.click('.seq-ch-btn[data-chain="2"]');
  await page.click('#seqEditChainBtn');
  await expect(page.locator('#seqChCount')).toHaveText('Chain 2: 1 of 99 links.');
  await linkTile(page, 0).click();
  await page.keyboard.press('Delete');
  await expect(page.locator('#seqStatus')).toContainText('at least one link');
  expect(await links(page, 2)).toEqual([0]);
  // a new bank's all-zero chain is empty: Play waits, Edit builds it
  await page.evaluate(() => {
    const w = window as any, ev = (0, eval);
    ev('(r => { ram_dump = r; seqCurrentRam = r; })')(w.seqRamWithChain(ev('seqCurrentRam'), 3, []));
    w.seqRenderChainPicker(ev('seqCurrentRam'));
  });
  await page.click('.seq-ch-btn[data-chain="3"]');
  await expect(page.locator('#seqPlayChainBtn')).toBeDisabled();
  await expect(page.locator('#seqChCount')).toHaveText('Chain 3: 0 of 99 links.');
  await pattern(page, 12).dragTo(endTile(page));
  await expect.poll(() => links(page, 3)).toEqual([12]);
  await expect(page.locator('#seqPlayChainBtn')).toBeEnabled();
  // full at 99: no empty links left, and nothing more goes in
  await page.evaluate(() => {
    const w = window as any, ev = (0, eval);
    ev('(r => { ram_dump = r; seqCurrentRam = r; })')(w.seqRamWithChain(ev('seqCurrentRam'), 3, Array.from({ length: 99 }, (_, i) => i % 26)));
    w.seqRenderChainPicker(ev('seqCurrentRam'));
  });
  await expect(page.locator('#seqChCount')).toHaveText('Chain 3: 99 of 99 links.');
  await expect(page.locator('#seqChLinks .seq-ch-slot')).toHaveCount(0);
  await page.evaluate(() => (window as any).seqChainDrop({ slot: 3 }, 0)); // as a drop does
  await expect(page.locator('#seqStatus')).toContainText('Chain 3 is full');
  expect((await links(page, 3)).length).toBe(99);
});

test('Play plays the chain: the grid and Pattern Selection follow each pattern', async ({ page }) => {
  await page.evaluate(() => {
    const w = window as any, ev = (0, eval);
    ev('(r => { ram_dump = r; seqCurrentRam = r; })')(w.seqRamWithChain(ev('seqCurrentRam'), 4, [3, 9]));
    w.seqRenderChainPicker(ev('seqCurrentRam'));
    ev('seqBpm = 300');
  });
  await page.click('.seq-ch-btn[data-chain="4"]');
  await page.click('#seqEditChainBtn');
  await page.click('#seqPlayChainBtn');
  await expect(page.locator('#seqPlayChainBtn')).toHaveText('Stop');
  await expect(page.locator('.seq-ch-btn[data-chain="4"]')).toHaveClass(/seq-ch-playing/);
  await expect(pattern(page, 3)).toHaveClass(/seq-pp-playing/);
  await expect(page.locator('#seqChProgress')).toHaveText('Playing chain 4: link 1 of 2, pattern 03.');
  await expect(linkTile(page, 0)).toHaveClass(/playing/);
  // a line on the playing link's picture follows the grid's step; the other links have none
  const cursor = linkTile(page, 0).locator('.seq-ch-cursor');
  await expect(cursor).toBeVisible();
  await expect(linkTile(page, 1).locator('.seq-ch-cursor')).toBeHidden();
  const at = () => page.evaluate(() => {
    const l = document.querySelector('#seqChLinks .seq-chain-link.playing') as HTMLElement;
    const c = document.querySelector('.seq-st.seq-cur') as HTMLElement;
    return { left: parseFloat((l.querySelector('.seq-ch-cursor') as HTMLElement).style.left), ns: +l.dataset.ns!, s: c ? +c.dataset.s! : -1 };
  });
  const seen = new Set<number>();
  for (let k = 0; k < 6; k++) {
    const r = await at();
    if (r.s >= 0) { expect(r.left).toBeCloseTo(Math.min(r.s, r.ns - 1) / r.ns * 100, 1); seen.add(r.left); }
    await page.waitForTimeout(60);
  }
  expect(seen.size).toBeGreaterThan(1); // it moves
  // the next pattern at the end of this one
  await expect(pattern(page, 9)).toHaveClass(/seq-pp-playing/, { timeout: 15000 });
  await expect(page.locator('#seqChProgress')).toHaveText('Playing chain 4: link 2 of 2, pattern 09.');
  await expect(linkTile(page, 1)).toHaveClass(/playing/);
  expect(await ev(page, 'seqActiveSlot')).toBe(9);
  await page.click('#seqPlayChainBtn');
  await expect(page.locator('#seqPlayChainBtn')).toHaveText('Play');
  await expect(page.locator('#seqChProgress')).toHaveText('');
});

test('editing the chain while it plays: 400 random drops, moves and deletes keep it all in step', async ({ page }) => {
  const problems = await page.evaluate(() => {
    const w = window as any, ev = (0, eval);
    const set = (k: string, v: any) => ev(`(v => { ${k} = v; })`)(v);
    const get = (k: string) => ev(k);
    let seed = 777; // mulberry32
    const rand = (n: number) => {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const problems: string[] = [];
    // chain 2 playing (without the audio), its editor open; the model tracks each link by an id
    const start: Uint8Array = ev('seqCurrentRam');
    const fixed = (r: Uint8Array) => Array.from(r).filter((_, i) => i < ev('SEQ_CHAIN_BASE') + 100 || i >= ev('SEQ_CHAIN_BASE') + 200).join(',');
    const fixedStart = fixed(start);
    set('seqSelectedChain', 2);
    w.seqSetChainEditing(true);
    w.seqSetChainLinks([3, 4, 5]);
    set('seqChainMode', true); set('seqPlayingChain', 2); set('seqChainLinks', [3, 4, 5]); set('seqChainLinkIdx', 1);
    let model = [{ id: 1, p: 3 }, { id: 2, p: 4 }, { id: 3, p: 5 }], nextId = 4;
    let playing: number | null = 2;   // id of the link playing (null: it was deleted)
    let next: number | null = null;   // id to play next when it was
    for (let step = 0; step < 400; step++) {
      const n = model.length, op = rand(10);
      const where = `step ${step} (op ${op}, ${n} links)`;
      if (op < 4 && n < 99) {           // a pattern dropped on a link, or on the end
        const at = rand(3) ? rand(n) : -1, p = rand(100);
        w.seqChainDrop({ slot: p }, at);
        model.splice(at < 0 ? n : at, 0, { id: nextId++, p });
      } else if (op < 7) {              // a link moved
        const from = rand(n), at = rand(3) ? rand(n) : -1, to = at < 0 ? n - 1 : at;
        w.seqChainDrop({ link: from }, at);
        const [x] = model.splice(from, 1); model.splice(to, 0, x);
      } else if (op < 9 && n > 1) {     // one deleted
        const i = rand(n);
        set('seqChainSel', i); w.seqChainDeleteSel();
        const [x] = model.splice(i, 1);
        // the next is the link that came after it, the first after the last
        if (x.id === playing) { playing = null; next = model[i % model.length].id; }
        if (x.id === next) next = model[i % model.length].id;
      } else {                          // the pattern ends: on to the next link
        const p = w.seqChainAdvance(); w.seqUpdateChainProgress(); // as playback does at a pattern's end
        const k = playing === null ? model.findIndex(m => m.id === next) : (model.findIndex(m => m.id === playing) + 1) % model.length;
        playing = model[k].id; next = null;
        if (p !== model[k].p) problems.push(`${where}: played ${p}, not ${model[k].p}`);
      }
      // the bytes, the links the player has, the editor and the model agree
      const ram: Uint8Array = ev('seqCurrentRam');
      const links = w.seqGetChainLinks(ram, 2), want = model.map(m => m.p);
      if (links.join() !== want.join()) problems.push(`${where}: chain ${links} not ${want}`);
      if (get('seqChainLinks').join() !== want.join()) problems.push(`${where}: player has ${get('seqChainLinks')}`);
      const off = ev('SEQ_CHAIN_BASE') + 100;
      if (want.length < 99 && ram[off + 1 + want.length] !== 0xAB) problems.push(`${where}: no end mark`);
      if (fixed(ram) !== fixedStart) problems.push(`${where}: something besides chain 2 changed`);
      const idx = get('seqChainLinkIdx');
      const wantIdx = playing === null ? -1 : model.findIndex(m => m.id === playing);
      if (idx !== wantIdx) problems.push(`${where}: playing link ${idx}, not ${wantIdx}`);
      const tiles = document.querySelectorAll('#seqChLinks .seq-chain-link[data-i]');
      if (tiles.length !== want.length) problems.push(`${where}: ${tiles.length} tiles`);
      const lit = [...tiles].findIndex(t => t.classList.contains('playing'));
      if (lit !== wantIdx) problems.push(`${where}: tile ${lit} lit, not ${wantIdx}`);
      if (problems.length > 5) break;
    }
    // Undo as far as it keeps steps: the player follows the chain it puts back, still playable
    for (let k = 0; k < 450; k++) w.seqUndo();
    const back = w.seqGetChainLinks(ev('seqCurrentRam'), 2);
    if (get('seqChainLinks').join() !== back.join()) problems.push('undo: player has ' + get('seqChainLinks') + ', chain ' + back);
    const i = get('seqChainLinkIdx');
    if (i >= get('seqChainLinks').length) problems.push('undo: playing link ' + i + ' past the end');
    w.seqChainAdvance();
    return problems;
  });
  expect(problems).toEqual([]);
});

test('Play opens the chain\'s links; Stop, Space or the grid\'s Play close them', async ({ page }) => {
  await page.click('.seq-ch-btn[data-chain="1"]');
  await expect(page.locator('#seqChEdit')).toBeHidden();
  await page.click('#seqPlayChainBtn');
  await expect(page.locator('#seqChEdit')).toBeVisible();
  await expect(linkTile(page, 0)).toHaveClass(/playing/);
  await page.click('#seqPlayChainBtn');
  await expect(page.locator('#seqChEdit')).toBeHidden();
  await page.click('#seqPlayChainBtn');
  await expect(page.locator('#seqChEdit')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(page.locator('#seqChEdit')).toBeHidden();
  await expect(page.locator('#seqPlayChainBtn')).toHaveText('Play');
});

test('the Play buttons\' ▶ and ■ are as tall as each other', async ({ page }) => {
  await page.click('.seq-ch-btn[data-chain="1"]');
  const icon = (sel: string) => page.locator(`${sel} .seq-play-icon`).boundingBox().then(b => b!.height);
  const play = await icon('#seqPlayChainBtn');
  await page.click('#seqPlayChainBtn');
  await expect(page.locator('#seqPlayChainBtn')).toHaveText('Stop');
  expect(await icon('#seqPlayChainBtn')).toBe(play);
  expect(await icon('#seqPlayBtn')).toBe(play); // the grid's Play shows Stop too
  await expect(page.locator('#seqPlayBtn')).toHaveText('Stop');
  const h = await page.locator('#seqPlayChainBtn').boundingBox().then(b => b!.height);
  expect(h).toBe(await page.locator('#seqEditChainBtn').boundingBox().then(b => b!.height));
  await page.click('#seqPlayChainBtn');
});

test('while a chain plays: Undo of a chain edit changes only the chain, and the lit link stays on the pattern playing', async ({ page }) => {
  const r = await page.evaluate(() => {
    const w = window as any, ev = (0, eval), set = (k: string, v: any) => ev(`(v => { ${k} = v; })`)(v);
    set('seqSelectedChain', 2);
    w.seqSetChainEditing(true);
    w.seqSetChainLinks([3, 4, 5]);
    // chain 2 playing link 2 (pattern 04), without the audio; the grid shows pattern 04
    set('seqChainMode', true); set('seqPlayingChain', 2); set('seqChainLinks', [3, 4, 5]); set('seqChainLinkIdx', 1); set('seqPlayingSlot', 4);
    const grid = () => JSON.stringify(ev('seqSteps'));
    const before = grid(), slot = ev('seqActiveSlot');
    const out: any = {};
    // delete link 1 (03): pattern 04 is now link 1
    set('seqChainSel', 0); w.seqChainDeleteSel();
    out.afterDelete = [ev('seqChainLinks').join(), ev('seqChainLinkIdx')];
    // something on the grid changes in the meantime
    ev('seqSteps[0][0] = seqSteps[0][0] === 0 ? 2 : 0');
    const edited = grid();
    w.seqUndo(); // the delete
    out.afterUndo = [w.seqGetChainLinks(ev('seqCurrentRam'), 2).join(), ev('seqChainLinks').join(), ev('seqChainLinkIdx')];
    out.gridKept = grid() === edited && ev('seqActiveSlot') === slot;
    out.lit = [...document.querySelectorAll('#seqChLinks .seq-chain-link.playing')].map(e => (e as HTMLElement).dataset.i);
    w.seqRedo();
    out.afterRedo = [w.seqGetChainLinks(ev('seqCurrentRam'), 2).join(), ev('seqChainLinkIdx')];
    out.before = before !== edited;
    return out;
  });
  expect(r.afterDelete).toEqual(['4,5', 0]);
  expect(r.afterUndo).toEqual(['3,4,5', '3,4,5', 1]); // still on pattern 04
  expect(r.gridKept).toBe(true);
  expect(r.lit).toEqual(['1']);
  expect(r.afterRedo).toEqual(['4,5', 0]);
});

test('deleting the last link while it plays goes on to the first', async ({ page }) => {
  const next = await page.evaluate(() => {
    const w = window as any, ev = (0, eval), set = (k: string, v: any) => ev(`(v => { ${k} = v; })`)(v);
    set('seqSelectedChain', 2);
    w.seqSetChainEditing(true);
    w.seqSetChainLinks([3, 4, 5]);
    set('seqChainMode', true); set('seqPlayingChain', 2); set('seqChainLinks', [3, 4, 5]); set('seqChainLinkIdx', 2);
    set('seqChainSel', 2); w.seqChainDeleteSel();
    return w.seqChainAdvance();
  });
  expect(next).toBe(3);
});

test('Play opens the links where the page is; Edit brings them up', async ({ page }) => {
  await page.click('.seq-ch-btn[data-chain="1"]');
  const y = await page.evaluate(() => scrollY);
  await page.click('#seqPlayChainBtn');
  await expect(page.locator('#seqChEdit')).toBeVisible();
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => scrollY)).toBe(y);
  await page.click('#seqPlayChainBtn');
});

test('the chain pictures use the stylesheet\'s colors, the overwrite dialog\'s', async ({ page }) => {
  const r = await page.evaluate(() => {
    const w = window as any;
    // the overwrite dialog's cells and the canvas pictures' fill colors, for each kind of cell
    const cols = w.seqThumbColors(), out: Record<string, [string, string]> = {};
    const rgb = (c: string) => { const el = document.createElement('div'); el.style.background = c; document.body.append(el);
      const v = getComputedStyle(el).backgroundColor; el.remove(); return v; };
    for (const kind of ['off', 'beat', 'soft', 'loud', 'open']) {
      const cell = document.createElement('span');
      cell.className = 'seq-thumb-cell' + (kind === 'off' ? '' : ' ' + kind); document.body.append(cell);
      out[kind] = [getComputedStyle(cell).backgroundColor, rgb(cols[kind])]; cell.remove();
    }
    return out;
  });
  for (const [kind, [cell, canvas]] of Object.entries(r)) expect(canvas, kind).toBe(cell);
  expect(new Set(Object.values(r).map(v => v[0])).size).toBe(5);
});
