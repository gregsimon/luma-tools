import { test, expect } from '@playwright/test';

test('drag from editor to slot 1 and back', async ({ page }) => {
  await page.goto('/luma1/');

  // 1. Initialize editor with some dummy data so we can drag it
  await page.evaluate(() => {
    // @ts-ignore
    editorSampleData = new Uint8Array(1024).fill(127);
    // @ts-ignore
    editorSampleLength = 1024;
    // @ts-ignore
    editor_in_point = 0;
    // @ts-ignore
    editor_out_point = 1023;
    // @ts-ignore
    sampleName = "test-drag";
    // @ts-ignore
    if (typeof redrawAllWaveforms === 'function') redrawAllWaveforms();
  });

  const editorCanvas = page.locator('#editor_canvas');
  const slot1Canvas = page.locator('#canvas_slot_1');

  // 2. Drag from editor to slot 1
  // We use manual mouse events because the app sets 'isDraggingWaveform' on mousedown
  const editorBox = await editorCanvas.boundingBox();
  const slot1Box = await slot1Canvas.boundingBox();

  if (!editorBox || !slot1Box) throw new Error('Could not find canvases');

  const editorCenter = {
    x: editorBox.x + editorBox.width / 2,
    y: editorBox.y + editorBox.height / 2
  };
  const slot1Center = {
    x: slot1Box.x + slot1Box.width / 2,
    y: slot1Box.y + slot1Box.height / 2
  };

  // Drag Editor -> Slot 1
  await page.mouse.move(editorCenter.x, editorCenter.y);
  await page.mouse.down();
  await page.mouse.move(slot1Center.x, slot1Center.y, { steps: 5 });
  await page.mouse.up();

  // Verify Slot 1 has the data
  const slot1Data = await page.evaluate(() => {
    // @ts-ignore
    return bank[1].sampleData ? Array.from(bank[1].sampleData.slice(0, 5)) : null;
  });
  expect(slot1Data).not.toBeNull();
  expect(slot1Data).toEqual([127, 127, 127, 127, 127]);

  // 3. Clear editor data to verify drag back works
  await page.evaluate(() => {
    // @ts-ignore
    editorSampleData = null;
    // @ts-ignore
    editorSampleLength = 0;
    // @ts-ignore
    if (typeof redrawAllWaveforms === 'function') redrawAllWaveforms();
  });

  // 4. Drag from slot 1 back to editor
  await page.mouse.move(slot1Center.x, slot1Center.y);
  await page.mouse.down();
  await page.mouse.move(editorCenter.x, editorCenter.y, { steps: 5 });
  await page.mouse.up();

  // Verify Editor has the data again
  const editorData = await page.evaluate(() => {
    // @ts-ignore
    return editorSampleData ? Array.from(editorSampleData.slice(0, 5)) : null;
  });
  expect(editorData).not.toBeNull();
  expect(editorData).toEqual([127, 127, 127, 127, 127]);
});

// Playwright's drag doesn't send the browser's repeated dragover events, so these send
// them as a drag held at a place does
test('dragging near the bottom or top of the window scrolls the page, so every slot can be reached', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 560 });
  await page.goto('/luma1/');
  const hold = (y: number, ms: number) => page.evaluate(async ([y, ms]) => {
    for (let t = 0; t < ms; t += 50) {
      document.body.dispatchEvent(new DragEvent('dragover', { bubbles: true, clientX: 640, clientY: y }));
      await new Promise(r => setTimeout(r, 50));
    }
  }, [y, ms]);
  const scrollY = () => page.evaluate('scrollY') as Promise<number>;

  // In the middle of the window: no scrolling
  await hold(300, 500);
  expect(await scrollY()).toBe(0);
  // Near the bottom: down, until the last slot is in reach
  await hold(550, 1500);
  const scrolled = await scrollY();
  expect(scrolled).toBeGreaterThan(200);
  const last = (await page.locator('#canvas_slot_9').boundingBox())!;
  expect(last.y + last.height / 2).toBeLessThan(560);
  // The drag ends: it stops
  await page.evaluate(() => document.body.dispatchEvent(new DragEvent('dragend', { bubbles: true })));
  await page.waitForTimeout(300);
  expect(await scrollY()).toBe(scrolled);
  // Just under the tab bar: up
  const bar = (await page.locator('#top_bar').boundingBox())!;
  await hold(bar.y + bar.height + 10, 1500);
  expect(await scrollY()).toBeLessThan(scrolled - 200);
});

test('a drag in the Luma-Mu editor near the bottom of the window scrolls the page too', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 560 });
  await page.goto('/luma1/');
  await page.selectOption('#device_mode', 'lumamu');
  await page.waitForFunction(() => !!((document.getElementById('lumamu_editor_frame') as HTMLIFrameElement)?.contentWindow as any)?.LumaMuBridge);
  const top = await page.evaluate(() => document.getElementById('lumamu_editor_frame')!.getBoundingClientRect().top);
  await page.evaluate(async (y) => {
    const doc = (document.getElementById('lumamu_editor_frame') as HTMLIFrameElement).contentDocument!;
    for (let t = 0; t < 1500; t += 50) {
      // where the window's bottom edge is, in the frame's coordinates (the frame doesn't scroll)
      doc.body.dispatchEvent(new DragEvent('dragover', { bubbles: true, clientX: 300, clientY: y + scrollY }));
      await new Promise(r => setTimeout(r, 50));
    }
  }, 550 - top);
  expect(await page.evaluate('scrollY')).toBeGreaterThan(200);
});
