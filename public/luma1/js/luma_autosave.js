// Autosave: keeps the work on the page in the browser (IndexedDB), so leaving by
// accident (a closed tab, a crash, Back past the warning) loses nothing. When the
// page opens and there's unsaved work from an earlier visit, a dialog offers it back.
//
// What's kept, after each change settles:
// - Luma-1 Sample Editor: the editor sample, the ten slots, bank name, HIHAT
//   settings, and the last AUTOSAVE_UNDO_STEPS Undo (and Redo) steps
// - Pattern Editor: the patterns, the grid, BPM, and its last Undo/Redo steps
// - Luma-Mu editor: its project (the same file as its Save Project)
// - Every control's setting (luma_settings.js), on this page and in the Luma-Mu editor
//
// Anything that differs from a new page (a bank or patterns loaded, edits) is offered
// back, until it's saved (Save, or written to the device) or undone. Each page load saves
// under its own id, so two open tabs don't overwrite each other, and a page that's
// still open is never offered to another: an open page writes a heartbeat every few
// seconds. (Not a Web Lock: Chrome can hold a closed window's lock long after it closes.)

const AUTOSAVE_DB = "lumatools-autosave";
const AUTOSAVE_STORE = "work";
const AUTOSAVE_UNDO_STEPS = 20;
const AUTOSAVE_SETTLE_MS = 1000;
const AUTOSAVE_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const AUTOSAVE_BEAT_MS = 2000;      // an open page says so this often
const AUTOSAVE_OPEN_MS = 6000;      // and counts as open until this long after
const AUTOSAVE_ALIVE = "alive:";    // heartbeat records' ids: "alive:" + the page's id


const autosaveId = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
let autosaveDbPromise = null;
let autosaveTimer = null;
let autosaveReady = false;     // nothing is saved until the page has started
let autosaveOffered = null;    // the earlier visit's record the dialog offers
// What was last saved, loaded or written to the device; the work differs from it = unsaved
let autosaveBase = { luma1: null, bankName: "Untitled", ram: null, settings: null };
let autosaveMu = null;         // the Luma-Mu project, as last sent by its editor
let autosaveMuDirty = false;
let autosaveMuSettings = null;      // the Luma-Mu editor's controls, as last sent
let autosaveMuBaseSettings = null;  // and as they were when it opened

let autosaveDbHandle = null;   // once open, so a save starts at once (see autosaveStore)

// The id this tab's page had before it was last loaded: a tab keeps its sessionStorage
// when Chrome unloads and reloads it
const AUTOSAVE_TAB_KEY = "lumatools-autosave-id";
let autosavePreviousId = null;
try {
  autosavePreviousId = sessionStorage.getItem(AUTOSAVE_TAB_KEY);
  sessionStorage.setItem(AUTOSAVE_TAB_KEY, autosaveId);
} catch (e) {}

function autosaveDb() {
  if (!autosaveDbPromise) {
    autosaveDbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(AUTOSAVE_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(AUTOSAVE_STORE, { keyPath: "id" });
      req.onsuccess = () => resolve(autosaveDbHandle = req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return autosaveDbPromise;
}

// One request on the store; resolves to its result. With the database open, the
// request starts before this returns: a save made as the page closes is under way
// before the next page looks, so it can't land after that page discards it.
function autosaveStore(mode, use) {
  const run = db => new Promise((resolve, reject) => {
    const tx = db.transaction(AUTOSAVE_STORE, mode);
    const req = use(tx.objectStore(AUTOSAVE_STORE));
    // Taken when the request succeeds: a large record (kept in a file of its own) can
    // still be arriving when the transaction completes
    let result;
    if (req) req.onsuccess = () => { result = req.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
    // A write commits now rather than when the task ends, so one made as the page closes
    // is done before the next page looks. (Not a read: Chrome then drops a large record.)
    if (mode === "readwrite" && tx.commit) tx.commit();
  });
  return autosaveDbHandle ? run(autosaveDbHandle) : autosaveDb().then(run);
}

// --- What counts as unsaved ---

function autosaveSlotsSame(a, b) {
  return a.slots.length === b.slots.length &&
    a.slots.every((t, i) => t.name === b.slots[i].name && sameBytes(t.data, b.slots[i].data));
}

function autosaveHhSame(a, b) {
  if (!a || !b) return !a && !b;
  return HH_FLATTEN_KEYS.every(k => a[k] === b[k]) && sameBytes(a.source, b.source);
}

function autosaveBankName() {
  const field = document.getElementById("bank_name");
  return field ? field.value : "Untitled";
}

function autosaveDirty() {
  const cur = undoIndex >= 0 ? undoStack[undoIndex] : null, base = autosaveBase.luma1;
  const dirty = { sample: false, bank: false, ram: false, mu: autosaveMuDirty,
    settings: settingsSnapshot() !== autosaveBase.settings ||
      (!!autosaveMuSettings && autosaveMuSettings !== autosaveMuBaseSettings) };
  if (cur && base) {
    // A name with no sound isn't something to restore (loading a bank names the empty editor)
    dirty.sample = !sameBytes(cur.editor.data, base.editor.data) ||
      (!!cur.editor.data && cur.editor.name !== base.editor.name);
    dirty.bank = !autosaveSlotsSame(cur, base) || !autosaveHhSame(cur.hh, base.hh) ||
      autosaveBankName() !== autosaveBase.bankName;
  }
  if (typeof seqCurrentRam !== "undefined" && seqCurrentRam) {
    dirty.ram = !sameBytes(seqCurrentRam, autosaveBase.ram) || seqHasUnwrittenEdits();
  }
  return dirty;
}

// part: "sample", "bank" or "ram" (as in showSaveDialog), or "mu" for the Luma-Mu editor's
// bank. Called when it was saved or written to the device: it's no longer unsaved. ("ram"
// is also called for the default patterns, where a new page starts.)
function autosaveMarkClean(part) {
  if (part === "ram") {
    if (typeof seqCurrentRam !== "undefined" && seqCurrentRam) autosaveBase.ram = seqCurrentRam.slice();
  } else if (part === "mu") {
    autosaveMuDirty = false;
  } else if (typeof historyCheckpoint === "function" && current_mode === "luma1") {
    historyCheckpoint(); // so the state now is a snapshot
    const cur = undoStack[undoIndex], base = autosaveBase.luma1 || cur;
    autosaveBase.luma1 = part === "sample"
      ? { ...base, editor: cur.editor }
      : { ...base, slots: cur.slots, hh: cur.hh };
    if (part === "bank") autosaveBase.bankName = autosaveBankName();
  }
  autosaveNoteChange();
}

// --- Saving ---

// Something changed: save once things settle
function autosaveNoteChange() {
  if (!autosaveReady) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(autosaveNow, AUTOSAVE_SETTLE_MS);
}

// The Luma-Mu editor is ready: its controls as they start
async function autosaveMuReady() {
  try {
    autosaveMuBaseSettings = await lumaMuApi.settings();
  } catch (e) {
    console.warn("Autosave: no Luma-Mu settings:", e.message);
  }
}

// The Luma-Mu editor changed: ask it for its project, then save
async function autosaveNoteMuChange() {
  if (!autosaveReady) return;
  try {
    autosaveMu = await lumaMuApi.projectBytes();
    autosaveMuDirty = !!autosaveMu; // emptied: nothing to offer back
    autosaveMuSettings = await lumaMuApi.settings();
  } catch (e) {
    console.warn("Autosave: no Luma-Mu project:", e.message);
  }
  autosaveNoteChange();
}

// The tab showing (its section's id: "pattern_editor_tab"), so a restore shows it again
function autosaveTab() {
  const tab = [...document.querySelectorAll(".main_section")].find(el => el.style.display !== "none");
  return tab ? tab.id : null;
}
function autosaveShowTab(id) {
  const button = id && document.getElementById(id + "_button");
  if (button && button.style.display !== "none" && document.getElementById(id).style.display === "none") button.click();
}

// The Undo steps around the one showing, at most AUTOSAVE_UNDO_STEPS each way
function autosaveHistory() {
  const from = Math.max(0, undoIndex - AUTOSAVE_UNDO_STEPS);
  return { stack: undoStack.slice(from, undoIndex + AUTOSAVE_UNDO_STEPS + 1), index: undoIndex - from };
}

async function autosaveNow() {
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  try {
    const dirty = autosaveDirty();
    if (!dirty.sample && !dirty.bank && !dirty.ram && !dirty.mu && !dirty.settings) {
      await autosaveStore("readwrite", s => s.delete(autosaveId));
      return;
    }
    const record = { id: autosaveId, time: Date.now(), mode: current_mode, tab: autosaveTab(), dirty,
      settings: settingsSnapshot(), baseSettings: autosaveBase.settings };
    if (undoIndex >= 0) {
      // Slots that didn't change between steps share their bytes (luma_history.js), so
      // each step costs only what changed
      record.luma1 = { ...autosaveHistory(), base: autosaveBase.luma1,
        bankName: autosaveBankName(), baseBankName: autosaveBase.bankName };
    }
    if (typeof seqCurrentRam !== "undefined" && seqCurrentRam) {
      record.seq = { ram: seqCurrentRam, source: seqRamSource, now: seqSnapshot(),
        undo: seqUndoStack.slice(-AUTOSAVE_UNDO_STEPS), redo: seqRedoStack.slice(-AUTOSAVE_UNDO_STEPS),
        baseRam: autosaveBase.ram };
    }
    if (autosaveMu || autosaveMuSettings) record.mu = { project: autosaveMu, dirty: autosaveMuDirty,
      settings: autosaveMuSettings, baseSettings: autosaveMuBaseSettings };
    await autosaveStore("readwrite", s => s.put(record));
  } catch (e) {
    console.warn("Autosave failed:", e); // private windows may refuse storage
  }
}

// --- Offering it back ---

function autosaveTimeText(time) {
  const d = new Date(time), now = new Date();
  const clock = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return clock + " today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return clock + " yesterday";
  return d.toLocaleDateString([], { month: "short", day: "numeric" }) + ", " + clock;
}

// What restoring the record brings back, in words
function autosavePartsText(record) {
  const dirty = record.dirty, parts = [];
  const step = record.luma1 && record.luma1.stack[record.luma1.index];
  if (dirty.sample && step && step.editor.data) parts.push("the sample");
  if (dirty.bank) parts.push("the bank");
  if (dirty.ram) parts.push("the patterns");
  if (dirty.mu) parts.push("the Luma-Mu bank");
  if (dirty.settings) parts.push("the control settings");
  return parts.length < 2 ? parts.join("") : parts.slice(0, -1).join(", ") + " and " + parts.at(-1);
}

function autosaveShowDialog(record) {
  autosaveOffered = record;
  const dialog = document.getElementById("autosave_dialog");
  if (!dialog) return;
  document.getElementById("autosave_text").textContent =
    "Your work from " + autosaveTimeText(record.time) + " (" + autosavePartsText(record) + ") is still here.";
  dialog.hidden = false;
  document.getElementById("autosave_restore").focus(); // Return restores
  document.addEventListener("keydown", autosaveDialogKey, true);
}

function autosaveHideDialog() {
  const dialog = document.getElementById("autosave_dialog");
  if (dialog) dialog.hidden = true;
  document.removeEventListener("keydown", autosaveDialogKey, true);
}

// While the dialog shows, keys are its own: Tab moves between its buttons, Return or
// Space presses the focused one, and Escape closes it without deciding (the work stays,
// offered on the next visit)
function autosaveDialogKey(e) {
  const restore = document.getElementById("autosave_restore");
  const discard = document.getElementById("autosave_discard");
  if (e.key === "Escape") autosaveHideDialog();
  else if (e.key === "Tab") (document.activeElement === discard ? restore : discard).focus();
  else if (e.key === "Enter" || e.key === " ") (document.activeElement === discard ? autosaveDiscard : autosaveRestore)();
  else return;
  e.preventDefault();
  e.stopPropagation();
}

// The offered work and anything older from closed pages: once one is restored or
// discarded, the older ones aren't offered after it
async function autosaveForget(record) {
  const records = await autosaveStore("readonly", s => s.getAll());
  for (const r of records) {
    if (!r.id.startsWith(AUTOSAVE_ALIVE) && r.id !== autosaveId && r.time <= record.time) {
      await autosaveStore("readwrite", s => s.delete(r.id));
    }
  }
}

async function autosaveDiscard() {
  autosaveHideDialog();
  const record = autosaveOffered;
  autosaveOffered = null;
  if (record) await autosaveForget(record).catch(() => {});
}

// note: what the toast says, when it isn't the usual
async function autosaveRestore(note) {
  autosaveHideDialog();
  const record = autosaveOffered;
  autosaveOffered = null;
  if (!record) return;
  try {
    if (record.mode !== current_mode) {
      document.getElementById("device_mode").value = record.mode;
      changeDeviceMode();
    }
    // Settings first: what they change (Auto Chop's sliders find the sounds again) is
    // then put back as it was
    if (record.settings) {
      settingsApply(record.settings);
      autosaveBase.settings = record.baseSettings;
    }
    if (record.luma1) {
      // What was on the page stays one Undo step back, so a restore can be undone
      const before = snapshotState();
      undoStack = [before, ...record.luma1.stack];
      undoIndex = record.luma1.index + 1;
      restoreState(undoStack[undoIndex]);
      const field = document.getElementById("bank_name");
      if (field) field.value = record.luma1.bankName;
      autosaveBase.luma1 = record.luma1.base;
      autosaveBase.bankName = record.luma1.baseBankName;
      updateHistoryButtons();
    }
    if (record.seq) {
      // Like loading a patterns file, this starts the Pattern Editor's Undo over, then
      // puts back the steps it had
      ram_dump = new Uint8Array(record.seq.ram);
      seqOnRamReceived(ram_dump, record.seq.source);
      seqRestore(record.seq.now);
      seqUndoStack = record.seq.undo;
      seqRedoStack = record.seq.redo;
      seqUpdateUndoButtons();
      autosaveBase.ram = record.seq.baseRam;
    }
    if (record.mu) {
      const api = await lumaMuBridge();
      const bytes = record.mu.project;
      if (bytes) await api.importFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "Autosave.luma.zip");
      if (record.mu.settings) await api.applySettings(record.mu.settings);
      autosaveMu = bytes;
      autosaveMuDirty = record.mu.dirty;
      autosaveMuSettings = record.mu.settings || null;
      if (record.mu.baseSettings) autosaveMuBaseSettings = record.mu.baseSettings;
    }
    autosaveShowTab(record.tab); // last, as the mode may have changed it
    await autosaveForget(record);
    if (typeof showDriveToast === "function") showDriveToast(typeof note === "string" ? note : "Restored your work from " + autosaveTimeText(record.time));
  } catch (e) {
    console.error("Restore failed:", e);
    if (typeof showDriveToast === "function") showDriveToast("Could not restore your work: " + e.message, true);
  }
  autosaveNoteChange();
}

// The most recent unsaved work from a page that's no longer open, and whether newer work
// was passed over because its page still looked open. Old records are removed.
async function autosaveFindOffer() {
  const records = await autosaveStore("readonly", s => s.getAll());
  const now = Date.now(), open = new Set();
  for (const r of records) {
    if (!r.id.startsWith(AUTOSAVE_ALIVE)) continue;
    if (now - r.time < AUTOSAVE_OPEN_MS) open.add(r.id.slice(AUTOSAVE_ALIVE.length));
    else await autosaveStore("readwrite", s => s.delete(r.id));
  }
  let offer = null, passed = null;
  for (const r of records) {
    if (r.id.startsWith(AUTOSAVE_ALIVE) || r.id === autosaveId) continue;
    if (now - r.time > AUTOSAVE_MAX_AGE_MS) {
      await autosaveStore("readwrite", s => s.delete(r.id));
    } else if (open.has(r.id)) {
      if (!passed || r.time > passed.time) passed = r;
    } else if (!offer || r.time > offer.time) {
      offer = r;
    }
  }
  return { offer, waiting: !!passed && (!offer || passed.time > offer.time) };
}

// Offers the most recent work. If newer work's page still looked open (a window closed
// just before this one opened can still be closing), looks again once it would have stopped.
async function autosaveOffer(tries = 3) {
  // Chrome unloaded this tab while it sat idle (Memory Saver) and has loaded it again:
  // the work it had comes back without asking, as if it had never left
  if (document.wasDiscarded && autosavePreviousId) {
    const record = await autosaveStore("readonly", s => s.get(autosavePreviousId));
    autosavePreviousId = null;
    if (record) {
      autosaveOffered = record;
      await autosaveRestore("Chrome reloaded this tab to save memory; your work is back");
      return;
    }
  }
  const { offer, waiting } = await autosaveFindOffer();
  if (waiting && tries > 1) {
    setTimeout(() => autosaveOffer(tries - 1).catch(e => console.warn("Autosave:", e)), AUTOSAVE_OPEN_MS + 500);
    return;
  }
  if (offer && !autosaveOffered) autosaveShowDialog(offer);
}

// This page is open: other pages don't offer its work
function autosaveBeat() {
  autosaveStore("readwrite", s => s.put({ id: AUTOSAVE_ALIVE + autosaveId, time: Date.now() })).catch(() => {});
}

function autosaveInit() {
  if (!window.indexedDB) return;

  if (typeof historyCheckpoint === "function") historyCheckpoint();
  autosaveBase.luma1 = undoIndex >= 0 ? undoStack[undoIndex] : null;
  autosaveBase.bankName = autosaveBankName();
  if (typeof seqCurrentRam !== "undefined" && seqCurrentRam) autosaveBase.ram = seqCurrentRam.slice();
  autosaveBase.settings = settingsSnapshot();

  // A control moved or clicked: its setting may have changed. A drop (a chain's links) and a key
  // (Delete, ⌘Z, an arrow on a slider) change things too
  for (const type of ["input", "change", "click", "drop", "keyup"]) document.addEventListener(type, autosaveNoteChange, true);

  document.getElementById("autosave_restore").onclick = autosaveRestore;
  document.getElementById("autosave_discard").onclick = autosaveDiscard;
  document.getElementById("bank_name").addEventListener("input", autosaveNoteChange);
  // Leaving: save what's waiting now, and stop saying this page is open
  window.addEventListener("pagehide", () => {
    if (autosaveTimer) autosaveNow();
    autosaveStore("readwrite", s => s.delete(AUTOSAVE_ALIVE + autosaveId)).catch(() => {});
  });
  // Back from the back/forward cache: open again
  window.addEventListener("pageshow", (e) => { if (e.persisted) autosaveBeat(); });

  autosaveReady = true;
  autosaveBeat();
  setInterval(autosaveBeat, AUTOSAVE_BEAT_MS);
  autosaveOffer().catch(e => console.warn("Autosave unavailable:", e));
}
