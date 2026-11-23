import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

// The Google Drive browser (luma_drive_browser.js) against a fake Drive:
// Firebase, gapi and the Drive REST API are stubbed, and a Drive token is put
// in sessionStorage so the app starts out connected.

const FOLDER = 'application/vnd.google-apps.folder';

type DriveFile = { id: string; name: string; mimeType: string; parents: string[]; content?: string | Buffer; modifiedTime: string; size?: string };

function seedDrive(): Map<string, DriveFile> {
  const files = new Map<string, DriveFile>();
  const add = (id: string, name: string, mimeType: string, parent: string, content?: string | Buffer) =>
    files.set(id, { id, name, mimeType, parents: [parent], content, modifiedTime: '2026-10-01T12:00:00Z', size: content ? String(content.length) : undefined });
  add('app', 'LumaTools', FOLDER, 'root');
  add('banks', 'Banks', FOLDER, 'app');
  add('kit1', 'Kit1.zip', 'application/zip', 'banks', 'not really a zip');
  add('kick', 'kick.wav', 'audio/wav', 'app', 'RIFF');
  add('notes', 'notes.txt', 'text/plain', 'app', 'hello');
  add('patterns', 'Patterns', FOLDER, 'app');
  add('ram', 'Grooves.syx', 'application/octet-stream', 'patterns', ramSyx());
  add('snarebin', 'snare.bin', 'application/octet-stream', 'patterns', Buffer.alloc(1000)); // a sound, not RAM
  return files;
}

// The bundled default pattern bank (8 KB RAM image), wrapped as a Luma-1 .syx:
// F0 69, 8-to-7 packed (32-byte header + RAM), F7
function ramSyx(): Buffer {
  const js = fs.readFileSync(path.join(__dirname, '../../luma1/data/default_ram.js'), 'utf8');
  // base64: 'AAAZ…' + 'oDv+…' + … (one string per line)
  const base64 = js.slice(js.indexOf('base64:')).match(/'[A-Za-z0-9+\/=]+'/g)!.map(q => q.slice(1, -1)).join('');
  const ram = Buffer.from(base64, 'base64');
  if (ram.length !== 8192) throw new Error('default_ram.js: expected 8192 bytes, got ' + ram.length);
  const data = Buffer.concat([Buffer.alloc(32), ram]);
  const packed: number[] = [];
  for (let i = 0; i < data.length; i += 7) {
    const chunk = data.subarray(i, i + 7);
    let msbs = 0;
    chunk.forEach((b, j) => { if (b & 0x80) msbs |= 1 << (chunk.length - 1 - j); }); // as unpack_sysex reads them
    packed.push(msbs, ...Array.from(chunk, b => b & 0x7f));
  }
  return Buffer.from([0xf0, 0x69, ...packed, 0xf7]);
}

type Requests = { method: string; url: string }[];

async function setUpFakeDrive(page: Page, files: Map<string, DriveFile>, requests: Requests) {
  await page.route('https://www.gstatic.com/firebasejs/**', route => {
    const body = route.request().url().includes('auth')
      ? `(() => {
          const user = { uid: 'test-user', displayName: 'Test User' };
          const auth = { currentUser: user, onAuthStateChanged: cb => setTimeout(() => cb(user)), signOut: async () => {} };
          firebase.auth = Object.assign(() => auth, { GoogleAuthProvider: class { addScope() {} } });
        })();`
      : 'window.firebase = { initializeApp() {} };';
    return route.fulfill({ contentType: 'text/javascript', body });
  });
  await page.route('https://apis.google.com/**', route =>
    route.fulfill({ contentType: 'text/javascript', body: 'window.gapi = { load() {} };' }));

  let nextId = 1;
  const meta = (f: DriveFile) => ({ id: f.id, name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime, size: f.size });
  const sortFolderName = (a: DriveFile, b: DriveFile) =>
    Number(b.mimeType === FOLDER) - Number(a.mimeType === FOLDER) || a.name.localeCompare(b.name);

  await page.route('https://www.googleapis.com/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({ method: request.method(), url: request.url() });
    const json = (body: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });

    // Download
    if (url.pathname.startsWith('/drive/v3/files/') && url.searchParams.get('alt') === 'media') {
      const file = files.get(url.pathname.split('/').pop()!);
      return file ? route.fulfill({ body: file.content || '' }) : route.fulfill({ status: 404, body: '{}' });
    }
    // List
    if (url.pathname === '/drive/v3/files' && request.method() === 'GET') {
      const q = url.searchParams.get('q')!;
      let result = [...files.values()];
      let m;
      if ((m = q.match(/^name = '([^']*)' and mimeType = '[^']*' and '([^']*)' in parents/))) {
        result = result.filter(f => f.name === m[1] && f.mimeType === FOLDER && f.parents.includes(m[2]));
      } else if ((m = q.match(/^'([^']*)' in parents/))) {
        result = result.filter(f => f.parents.includes(m[1])).sort(sortFolderName);
      } else if (q.startsWith('mimeType != ')) {
        result = result.filter(f => f.mimeType !== FOLDER);
      } else if ((m = q.match(/^name contains '([^']*)'/))) {
        result = result.filter(f => f.name.includes(m[1])).sort(sortFolderName);
      }
      return json({ files: result.map(meta) });
    }
    // Create folder
    if (url.pathname === '/drive/v3/files' && request.method() === 'POST') {
      const body = JSON.parse(request.postData()!);
      const file: DriveFile = { id: 'new' + nextId++, name: body.name, mimeType: body.mimeType, parents: body.parents, modifiedTime: new Date().toISOString() };
      files.set(file.id, file);
      return json(meta(file));
    }
    // Upload (multipart create)
    if (url.pathname === '/upload/drive/v3/files' && request.method() === 'POST') {
      const [metadataPart, content] = multipartParts(request.postDataBuffer()!, request.headers()['content-type']);
      const metadata = JSON.parse(metadataPart.toString());
      const file: DriveFile = { id: 'up' + nextId++, name: metadata.name, mimeType: metadata.mimeType, parents: metadata.parents, content, modifiedTime: new Date().toISOString(), size: String(content.length) };
      files.set(file.id, file);
      return json(meta(file));
    }
    // Upload (replace content)
    if (url.pathname.startsWith('/upload/drive/v3/files/') && request.method() === 'PATCH') {
      const file = files.get(url.pathname.split('/').pop()!)!;
      file.content = request.postDataBuffer()!;
      file.size = String(file.content.length);
      return json(meta(file));
    }
    return route.fulfill({ status: 500, body: '{"error":{"message":"unexpected request"}}' });
  });

  await page.addInitScript(() => {
    sessionStorage.setItem('driveAccessToken', JSON.stringify({ token: 'fake-token', expiry: Date.now() + 3600 * 1000 }));
  });
}

// The bodies of a multipart/form-data request's parts
function multipartParts(body: Buffer, contentType: string): Buffer[] {
  const boundary = Buffer.from('--' + contentType.match(/boundary=(.+)$/)![1]);
  const parts: Buffer[] = [];
  let start = body.indexOf(boundary) + boundary.length;
  for (let end; (end = body.indexOf(boundary, start)) !== -1; start = end + boundary.length) {
    const part = body.subarray(start, end - 2); // drop the CRLF before the boundary
    parts.push(part.subarray(part.indexOf('\r\n\r\n') + 4));
  }
  return parts;
}

// A column of the Librarian's browser, or of the open dialog's
function column(page: Page, index: number, scope = '#librarian_content') {
  return page.locator(`${scope} .drive-columns > .drive-column`).nth(index);
}

test.describe('Google Drive browser', () => {
  let files: Map<string, DriveFile>;
  let requests: Requests;

  test.beforeEach(async ({ page }) => {
    files = seedDrive();
    requests = [];
    await setUpFakeDrive(page, files, requests);
    await page.goto('/luma1/');
    // The Librarian's browser loads LumaTools once signed in; page loads can be slow here
    await expect(page.locator('#librarian_content .drive-row').first()).toBeAttached({ timeout: 20000 });
  });

  test('Librarian shows the LumaTools folder as Finder-style columns', async ({ page }) => {
    await page.click('#librarian_tab_button');
    const librarian = page.locator('#librarian_content');
    await expect(librarian.locator('.drive-path')).toHaveText('LumaTools');
    await expect(column(page, 0).locator('.drive-row')).toHaveText(['Banks›', 'Patterns›', 'kick.wav', 'notes.txt']);
    // Files the app can't open are dimmed
    await expect(column(page, 0).locator('.drive-row', { hasText: 'notes.txt' })).toHaveClass(/dimmed/);

    // Selecting a folder opens it in the next column, with the path above
    await column(page, 0).locator('.drive-row', { hasText: 'Banks' }).click();
    await expect(librarian.locator('.drive-path')).toHaveText('LumaTools›Banks');
    await expect(column(page, 1).locator('.drive-row')).toHaveText(['Kit1.zip']);

    // Selecting a file shows its details and enables what it can be loaded as
    const loadBank = librarian.locator('input[value="Load Bank"]');
    await expect(loadBank).toBeDisabled();
    await column(page, 1).locator('.drive-row', { hasText: 'Kit1.zip' }).click();
    await expect(page.locator('.drive-preview-name')).toHaveText('Kit1.zip');
    await expect(loadBank).toBeEnabled();
    await expect(librarian.locator('input[value="Load Sample"]')).toBeDisabled();
    await expect(librarian.locator('input[value="Load Patterns"]')).toBeDisabled();

    // Up goes back to the enclosing folder; Back returns to the file
    await page.click('.drive-tool[title^="Enclosing folder"]');
    await expect(librarian.locator('.drive-path')).toHaveText('LumaTools');
    await page.click('.drive-tool[title="Back"]');
    await expect(librarian.locator('.drive-path')).toHaveText('LumaTools›Banks');
    await expect(page.locator('.drive-preview-name')).toHaveText('Kit1.zip');

    // Clicking a folder in the path goes up to it
    await librarian.locator('.drive-path-item', { hasText: 'LumaTools' }).click();
    await expect(page.locator('#librarian_content .drive-columns > .drive-column')).toHaveCount(1);

    // Keyboard: down selects the first item, right goes into the folder
    await page.locator('#librarian_content .drive-browser').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await expect(column(page, 1).locator('.drive-row.selected')).toHaveText('Kit1.zip');
  });

  test('New Folder creates a folder and opens it', async ({ page }) => {
    await page.click('#librarian_tab_button');
    await expect(column(page, 0).locator('.drive-row')).toHaveCount(4);
    await page.click('#librarian_content .drive-tool:has-text("New Folder")');
    const input = page.locator('.drive-rename');
    await input.fill('My Kits');
    await input.press('Enter');
    await expect(page.locator('#librarian_content .drive-path')).toHaveText('LumaTools›My Kits');
    const created = [...files.values()].find(f => f.name === 'My Kits')!;
    expect(created.mimeType).toBe(FOLDER);
    expect(created.parents).toEqual(['app']);
  });

  test('Recent and Search list files the app can see', async ({ page }) => {
    await page.click('#librarian_tab_button');
    await page.click('.drive-sidebar-item:has-text("Recent")');
    await expect(page.locator('#librarian_content .drive-path')).toHaveText('Recent');
    await expect(column(page, 0).locator('.drive-row')).toHaveCount(5);

    await page.fill('#librarian_content .drive-search', 'Kit');
    await page.press('#librarian_content .drive-search', 'Enter');
    await expect(column(page, 0).locator('.drive-row')).toHaveText(['Kit1.zip']);
  });

  test('Save Bank to Drive asks for a name and folder, and asks before replacing', async ({ page }) => {
    // Start the dialog in Banks by browsing there first
    await page.click('#librarian_tab_button');
    await column(page, 0).locator('.drive-row', { hasText: 'Banks' }).click();
    await expect(column(page, 1).locator('.drive-row')).toHaveText(['Kit1.zip']);
    await page.click('#sample_editor_tab_button');

    await page.click('#luma1_controls input[value="Save Bank"]');
    const dialog = page.locator('.drive-dialog');
    await expect(dialog.locator('.drive-dialog-title')).toHaveText('Save Bank');
    await expect(dialog.locator('.drive-path')).toHaveText('LumaTools›Banks');
    const name = dialog.locator('.drive-save-name');
    await expect(name).toHaveValue('Untitled');
    await name.fill('My Bank.zip');
    await dialog.locator('.drive-primary:has-text("Save")').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.drive-toast')).toHaveText('Saved My Bank.zip to “Banks”');
    const saved = [...files.values()].find(f => f.name === 'My Bank.zip')!;
    expect(saved.parents).toEqual(['banks']);

    // Saving under the same name asks first, then replaces the existing file
    await page.click('#luma1_controls input[value="Save Bank"]');
    await name.fill('My Bank');
    await dialog.locator('.drive-primary:has-text("Save")').click();
    const sheet = dialog.locator('.drive-sheet');
    await expect(sheet).toContainText('“My Bank.zip” already exists in “Banks”');
    await sheet.locator('.drive-primary:has-text("Replace")').click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => requests.some(r => r.method === 'PATCH' && r.url.includes(`/files/${saved.id}`))).toBe(true);
    expect((saved.content as Buffer).subarray(0, 2).toString()).toBe('PK'); // the new zip replaced the old content
    expect([...files.values()].filter(f => f.name === 'My Bank.zip')).toHaveLength(1);
  });

  test('Save Bank can save a ROM image instead of a zip', async ({ page }) => {
    await page.click('#luma1_controls input[value="Save Bank"]');
    const dialog = page.locator('.drive-dialog');
    await expect(dialog.locator('.drive-sidebar-item')).toHaveText(['This Computer', 'LumaTools']);
    await expect(dialog.locator('.drive-path')).toHaveText(/^LumaTools/);
    await dialog.locator('.drive-format').selectOption({ label: 'ROM image (.bin)' });
    await dialog.locator('.drive-save-name').fill('Kit ROM');
    await dialog.locator('.drive-primary:has-text("Save")').click();
    await expect(page.locator('.drive-toast')).toHaveText(/^Saved Kit ROM\.bin to/);
    expect(([...files.values()].find(f => f.name === 'Kit ROM.bin')!.content as Buffer).length).toBe(131072);
  });

  test('Clicking an existing file in the Save dialog fills in its name; Escape cancels', async ({ page }) => {
    await page.click('#luma1_controls input[value="Save Bank"]');
    const dialog = page.locator('.drive-dialog');
    await column(page, 0, '.drive-dialog').locator('.drive-row', { hasText: 'Banks' }).click();
    await column(page, 1, '.drive-dialog').locator('.drive-row', { hasText: 'Kit1.zip' }).click();
    await expect(dialog.locator('.drive-save-name')).toHaveValue('Kit1');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  test('Load Bank from Drive downloads the chosen file', async ({ page }) => {
    await page.click('#luma1_controls input[value="Load Bank"]');
    const dialog = page.locator('.drive-dialog');
    await expect(dialog.locator('.drive-primary')).toBeDisabled();
    await expect(dialog.locator('.drive-multi-hint')).toBeHidden(); // a bank is one file
    // Only zips can be opened as a bank
    await expect(column(page, 0, '.drive-dialog').locator('.drive-row', { hasText: 'kick.wav' })).toHaveClass(/dimmed/);
    await column(page, 0, '.drive-dialog').locator('.drive-row', { hasText: 'Banks' }).click();
    await column(page, 1, '.drive-dialog').locator('.drive-row', { hasText: 'Kit1.zip' }).dblclick();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => requests.some(r => r.url.includes('/files/kit1?alt=media'))).toBe(true);
  });

  test('Load Sample from Drive with Load as Add as Chop adds the sound as a chop', async ({ page }) => {
    // A 16-bit mono WAV, 2000 frames at 24 kHz
    const n = 2000, wav = Buffer.alloc(44 + n * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVE', 8); wav.write('fmt ', 12);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(24000, 24);
    wav.writeUInt32LE(48000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(Math.sin(i * 0.2) * 20000), 44 + i * 2);
    files.get('kick')!.content = wav; // (the listing was read before the test began)
    await page.selectOption('#sample_rate_picker', '24000');
    await page.evaluate(() => (window as any).openInSampleEditor(new Uint8Array(1500).fill(0x30).buffer, 'A.bin'));
    await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1500);
    for (const how of ['dblclick', 'Load'] as const) {
      const before = await page.evaluate('editorSampleLength') as number;
      await page.click('input.storage_button[value="Load Sample"]');
      const dialog = page.locator('.drive-dialog');
      await dialog.locator('.drive-load-choice').selectOption('chop');
      const row = column(page, 0, '.drive-dialog').locator('.drive-row', { hasText: 'kick.wav' });
      if (how === 'dblclick') await row.dblclick();
      else { await row.click(); await dialog.locator('.drive-primary').click(); }
      await expect(dialog).toHaveCount(0);
      await expect.poll(() => page.evaluate('editorSampleLength')).toBe(before + n);
      expect((await page.evaluate('chopRegions') as any[]).at(-1)).toEqual({ start: before, end: before + n - 1 });
    }
    // Browse all of Drive: Google's picker opens the file the way the menu says
    await page.evaluate(() => {
      const w = window as any;
      w.google = { picker: { Response: { ACTION: 'a', DOCUMENTS: 'd' }, Action: { PICKED: 'picked' }, Document: { ID: 'id', NAME: 'name', PARENT_ID: 'p' } } };
      // as the real one does before showing Google's picker
      w.showDrivePicker = (kind: string, choice: string) => { (0, eval)(`pickerChoice = ${JSON.stringify(choice)}`); w.pickedWith = [kind, choice]; };
    });
    await page.click('input.storage_button[value="Load Sample"]');
    await page.locator('.drive-dialog .drive-load-choice').selectOption('chop');
    await page.locator('.drive-dialog button', { hasText: 'Browse all of Drive' }).click();
    await expect(page.locator('.drive-dialog')).toHaveCount(0);
    expect(await page.evaluate('pickedWith')).toEqual(['audio', 'chop']);
    const before = await page.evaluate('editorSampleLength') as number;
    await page.evaluate(() => (window as any).pickerCallbackOpen({ a: 'picked', d: [{ id: 'kick', name: 'kick.wav', p: 'app' }] }));
    await expect.poll(() => page.evaluate('editorSampleLength')).toBe(before + n);
  });

  test('Load Sample from Drive: Cmd-click and Shift-click pick several sounds, which load as chops', async ({ page }) => {
    const wav = (n: number) => {
      const b = Buffer.alloc(44 + n * 2);
      b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
      b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(24000, 24);
      b.writeUInt32LE(48000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
      for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i * 0.2) * 20000), 44 + i * 2);
      return b;
    };
    files.get('kick')!.content = wav(1000);
    files.set('hat', { id: 'hat', name: 'hat.wav', mimeType: 'audio/wav', parents: ['app'], content: wav(600), modifiedTime: '2026-10-01T12:00:00Z', size: '1244' });
    files.set('clap', { id: 'clap', name: 'clap.wav', mimeType: 'audio/wav', parents: ['app'], content: wav(300), modifiedTime: '2026-10-01T12:00:00Z', size: '644' });
    await page.evaluate(() => (window as any).driveResetCache());
    await page.selectOption('#sample_rate_picker', '24000');
    await page.evaluate(() => (window as any).openInSampleEditor(new Uint8Array(1500).fill(0x30).buffer, 'A.bin'));
    await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1500);
    const dialog = page.locator('.drive-dialog');
    const row = (name: string) => column(page, 0, '.drive-dialog').locator('.drive-row', { hasText: name });

    // Add as Chop: Cmd-click picks clap and hat (listed clap, hat, kick)
    await page.click('input.storage_button[value="Load Sample"]');
    await dialog.locator('.drive-load-choice').selectOption('chop');
    await expect(dialog.locator('.drive-multi-hint')).toBeVisible();
    await expect(dialog.locator('.drive-multi-hint')).toContainText('-click or Shift-click them');
    await row('clap.wav').click();
    await row('hat.wav').click({ modifiers: ['ControlOrMeta'] });
    await expect(dialog.locator('.drive-row.selected')).toHaveCount(2);
    await expect(dialog.locator('.drive-preview-name')).toHaveText('2 files');
    // and Cmd-click again takes one away, then puts it back
    await row('clap.wav').click({ modifiers: ['ControlOrMeta'] });
    await expect(dialog.locator('.drive-row.selected')).toHaveCount(1);
    await row('clap.wav').click({ modifiers: ['ControlOrMeta'] });
    await dialog.locator('.drive-primary').click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1500 + 300 + 600);
    expect((await page.evaluate('chopRegions') as any[]).slice(-2)).toEqual([{ start: 1500, end: 1799 }, { start: 1800, end: 2399 }]);

    // Replace: Shift-click picks clap through kick; they replace what's there
    await page.click('input.storage_button[value="Load Sample"]');
    await dialog.locator('.drive-load-choice').selectOption('replace');
    await row('clap.wav').click();
    await row('kick.wav').click({ modifiers: ['Shift'] });
    await expect(dialog.locator('.drive-preview-name')).toHaveText('3 files');
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate('editorSampleLength')).toBe(300 + 600 + 1000);
    expect(await page.evaluate('chopRegions')).toEqual([{ start: 0, end: 299 }, { start: 300, end: 899 }, { start: 900, end: 1899 }]);

    // Google's picker, several picked with Add as Chop
    await page.evaluate(() => {
      (window as any).google = { picker: { Response: { ACTION: 'a', DOCUMENTS: 'd' }, Action: { PICKED: 'picked' }, Document: { ID: 'id', NAME: 'name', PARENT_ID: 'p' } } };
      (0, eval)('pickerChoice = "chop"');
    });
    await page.evaluate(() => (window as any).pickerCallbackOpen({ a: 'picked', d: [{ id: 'hat', name: 'hat.wav', p: 'app' }, { id: 'clap', name: 'clap.wav', p: 'app' }] }));
    await expect.poll(() => page.evaluate('editorSampleLength')).toBe(1900 + 600 + 300);
    expect((await page.evaluate('chopRegions') as any[]).slice(-2)).toEqual([{ start: 1900, end: 2499 }, { start: 2500, end: 2799 }]);
  });

  test('Pattern Editor opens and saves RAM files on Drive', async ({ page }) => {
    await page.click('#pattern_editor_tab_button');
    await page.click('#pattern_editor_tab input[value="Load Patterns"]');
    const dialog = page.locator('.drive-dialog');
    await expect(dialog.locator('.drive-dialog-title')).toHaveText('Load Patterns');
    await expect(dialog.locator('.drive-primary')).toHaveText('Load');
    // Only .bin and .syx can be opened, and only an 8 KB .bin
    await expect(column(page, 0, '.drive-dialog').locator('.drive-row', { hasText: 'kick.wav' })).toHaveClass(/dimmed/);
    await column(page, 0, '.drive-dialog').locator('.drive-row', { hasText: 'Patterns' }).click();
    await expect(column(page, 1, '.drive-dialog').locator('.drive-row', { hasText: 'snare.bin' })).toHaveClass(/dimmed/);
    await column(page, 1, '.drive-dialog').locator('.drive-row', { hasText: 'Grooves.syx' }).dblclick();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate('seqRamSource')).toBe('Grooves.syx');
    await expect(page.locator('#seqRamName')).toHaveText('Grooves');

    // Save uses the name of the file it came from, in the folder it was browsed to last
    await page.click('#pattern_editor_tab input[value="Save Patterns"]');
    await expect(dialog.locator('.drive-dialog-title')).toHaveText('Save Patterns');
    await expect(dialog.locator('.drive-path')).toHaveText('LumaTools›Patterns');
    await expect(dialog.locator('.drive-save-name')).toHaveValue('Grooves');
    await dialog.locator('.drive-save-name').fill('Grooves 2');
    await dialog.locator('.drive-primary:has-text("Save")').click();
    await expect(page.locator('.drive-toast')).toHaveText('Saved Grooves 2.bin to “Patterns”');
    expect([...files.values()].find(f => f.name === 'Grooves 2.bin')!.parents).toEqual(['patterns']);
  });

  test('Save to Drive keeps grid edits that were not written to a slot', async ({ page }) => {
    await page.click('#pattern_editor_tab_button');
    await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
    // Edit pattern 00 on the grid, without writing it into its slot
    const cell = page.locator('#seqc_0_1');
    const before = await page.evaluate('seqSteps[0][1]');
    await cell.click();
    const edited = await page.evaluate('seqSteps.map(row => row.slice(0, 32))');
    expect(edited[0][1]).not.toBe(before);

    await page.click('#pattern_editor_tab input[value="Save Patterns"]');
    const dialog = page.locator('.drive-dialog');
    await dialog.locator('.drive-save-name').fill('Edited');
    await dialog.locator('.drive-primary:has-text("Save")').click();
    await expect(page.locator('.drive-toast')).toContainText('Saved Edited.bin');
    await expect(page.locator('#seqStatus')).toHaveText('Wrote your edits into pattern 00');

    // A reload drops the edit; loading the saved file brings it back
    await page.reload();
    await page.click('#pattern_editor_tab_button');
    await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
    expect(await page.evaluate('seqSteps[0][1]')).toBe(before);
    await page.click('#pattern_editor_tab input[value="Load Patterns"]');
    await dialog.locator('.drive-row', { hasText: 'Edited.bin' }).first().dblclick();
    await expect(page.locator('#seqRamName')).toHaveText('Edited');
    expect(await page.evaluate('seqSteps.map(row => row.slice(0, 32))')).toEqual(edited);
  });

  test('Saving untouched patterns leaves the RAM as it was', async ({ page }) => {
    await page.click('#pattern_editor_tab_button');
    await expect(page.locator('#seqRamName')).toHaveText('Pseudo-Factory Patts');
    const ram = await page.evaluate('Array.from(ram_dump)');
    // Pattern 05 re-encodes to different bytes than the bank holds, but has no edits
    await page.click('#seqPpGrid button[data-slot="5"]');
    await expect.poll(() => page.evaluate('seqActiveSlot')).toBe(5);
    expect(await page.evaluate('seqHasUnwrittenEdits()')).toBe(false);
    expect(await page.evaluate('seqCommitEdits()')).toBe(true);
    expect(await page.evaluate('Array.from(ram_dump)')).toEqual(ram);
  });

  test('Librarian opens RAM files in the Pattern Editor and saves the RAM', async ({ page }) => {
    // Load the default pattern bank so there is RAM to save
    await page.click('#pattern_editor_tab_button');
    await page.click('#librarian_tab_button');
    const librarian = page.locator('#librarian_content');
    const openRam = librarian.locator('input[value="Load Patterns"]');
    await expect(openRam).toBeDisabled();

    await librarian.locator('input[value="Save Patterns"]').click();
    const dialog = page.locator('.drive-dialog');
    await expect(dialog.locator('.drive-save-name')).toHaveValue('Pseudo-Factory Patts');
    await page.keyboard.press('Escape');

    // .syx opens in the Pattern Editor on double-click
    await column(page, 0).locator('.drive-row', { hasText: 'Patterns' }).click();
    await column(page, 1).locator('.drive-row', { hasText: 'Grooves.syx' }).click();
    await expect(openRam).toBeEnabled();
    await expect(librarian.locator('input[value="Load Sample"]')).toBeDisabled();
    await column(page, 1).locator('.drive-row', { hasText: 'Grooves.syx' }).dblclick();
    await expect(page.locator('#pattern_editor_tab')).toBeVisible();
    await expect.poll(() => page.evaluate('seqRamSource')).toBe('Grooves.syx');
  });

  test('Pattern RAM controls are hidden in Luma-Mu mode', async ({ page }) => {
    await page.selectOption('#device_mode', 'lumamu');
    await page.click('#librarian_tab_button');
    await expect(page.locator('#librarian_content input[value="Save Bank"]')).toBeVisible();
    await expect(page.locator('#librarian_content input[value="Save Patterns"]')).toBeHidden();
    await expect(page.locator('#librarian_content input[value="Load Patterns"]')).toBeHidden();
  });

  test('Luma-Mu Load Bank and Save Bank open the shell dialog', async ({ page }) => {
    await page.selectOption('#device_mode', 'lumamu');
    const frame = page.frameLocator('#lumamu_editor_frame');
    const saveButton = frame.locator('button.shell-storage:has-text("Save Bank")');
    await expect(saveButton).toBeVisible();
    await expect(frame.locator('#export_bank_zip')).toBeHidden();
    await expect(frame.locator('#export_bank_rom')).toBeHidden();
    await saveButton.click();
    const dialog = page.locator('.drive-dialog');
    await expect(dialog.locator('.drive-dialog-title')).toHaveText('Save Bank');
    await expect(dialog.locator('.drive-save-name')).toHaveValue('Untitled');
    await page.keyboard.press('Escape');

    await frame.locator('button.shell-storage:has-text("Load Bank")').click();
    await expect(dialog.locator('.drive-dialog-title')).toHaveText('Load Bank');
  });
});
