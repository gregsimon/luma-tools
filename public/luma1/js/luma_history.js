// Undo and redo for the Sample Editor (Luma-1): the sample in the editor and
// the ten slots, including what the HIHAT slot's Flatten started from.
//
// Every change ends by redrawing the waveforms, so a redraw schedules a
// checkpoint; once things settle, the state is recorded if it differs from the
// last one. A slider drag or a series of quick changes becomes one step.

const HISTORY_LIMIT = 100;
const HISTORY_SETTLE_MS = 400;

let undoStack = [];        // snapshots, oldest first
let undoIndex = -1;   // the snapshot the app is showing
let undoTimer = null;

function copyBytes(data, length) {
  return data ? data.slice(0, length === undefined ? data.length : length) : null;
}

function sameBytes(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// The bytes, or prev's when they're the same: a step shares what didn't change with
// the one before, so it costs only what changed (and autosave stores it once)
function keepBytes(data, length, prev) {
  const bytes = data && data.subarray(0, length === undefined ? data.length : length);
  return prev !== undefined && sameBytes(bytes, prev) ? prev : copyBytes(data, length);
}

function snapshotState() {
  const prev = undoIndex >= 0 ? undoStack[undoIndex] : null;
  const hh = typeof hhSnapshot === "function" ? hhSnapshot() : null;
  if (hh && prev && prev.hh && sameBytes(hh.source, prev.hh.source)) hh.source = prev.hh.source;
  return {
    editor: {
      data: keepBytes(editorSampleData, editorSampleLength, prev ? prev.editor.data : undefined),
      in: editor_in_point,
      out: editor_out_point,
      name: sampleName
    },
    slots: bank.map((b, i) => ({
      data: keepBytes(b.sampleData, b.sampleLength, prev && prev.slots[i] ? prev.slots[i].data : undefined),
      name: b.name,
      rate: b.sample_rate,
      original: b.original_binary
    })),
    hh,
    chop: typeof chopSnapshot === "function" ? chopSnapshot() : null
  };
}

// Whether the app still shows snapshot s (the selection doesn't count)
function stateMatches(s) {
  if (!sameBytes(s.editor.data, editorSampleData && editorSampleData.subarray(0, editorSampleLength))) return false;
  if (s.editor.name !== sampleName) return false;
  for (let i = 0; i < bank.length; i++) {
    const b = bank[i], t = s.slots[i];
    if (t.name !== b.name || !sameBytes(t.data, b.sampleData && b.sampleData.subarray(0, b.sampleLength))) return false;
  }
  if (typeof chopSnapshotMatches === "function" && !chopSnapshotMatches(s.chop)) return false;
  return typeof hhSnapshotMatches !== "function" || hhSnapshotMatches(s.hh);
}

function restoreState(s) {
  editorSampleData = copyBytes(s.editor.data);
  editorSampleLength = s.editor.data ? s.editor.data.length : 0;
  editor_in_point = Math.min(s.editor.in, Math.max(0, editorSampleLength - 1));
  editor_out_point = Math.min(s.editor.out, Math.max(0, editorSampleLength - 1));
  sampleName = s.editor.name;
  const nameInput = document.getElementById("sample_name");
  if (nameInput) nameInput.value = sampleName;
  binaryFileRaw = null; // the Raw Sample Format menu no longer applies
  if (typeof updateBinaryFileOriginal === "function") updateBinaryFileOriginal();

  s.slots.forEach((t, i) => {
    bank[i].sampleData = copyBytes(t.data);
    bank[i].sampleLength = t.data ? t.data.length : 0;
    bank[i].name = t.name;
    bank[i].sample_rate = t.rate;
    bank[i].original_binary = t.original;
  });
  if (typeof hhRestore === "function") hhRestore(s.hh);
  if (typeof chopRestore === "function") chopRestore(s.chop);
  if (typeof updateStatusBar === "function") updateStatusBar();
  redrawAllWaveforms();
}

// Records the state now, if it changed
function historyCheckpoint() {
  clearTimeout(undoTimer);
  undoTimer = null;
  if (current_mode !== "luma1" || !bank.length) return;
  if (undoIndex >= 0 && stateMatches(undoStack[undoIndex])) return;
  undoStack = undoStack.slice(0, undoIndex + 1);
  undoStack.push(snapshotState());
  if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
  undoIndex = undoStack.length - 1;
  updateHistoryButtons();
}

// Called on every redraw: checkpoint once the change is finished
function historyNoteChange() {
  clearTimeout(undoTimer);
  undoTimer = setTimeout(function settle() {
    // Still dragging an endpoint or the selection: wait
    if (editorCanvasMouseIsDown || isDraggingEndpoint || isDraggingSelection) {
      undoTimer = setTimeout(settle, HISTORY_SETTLE_MS);
      return;
    }
    historyCheckpoint();
  }, HISTORY_SETTLE_MS);
}

function undo() {
  historyCheckpoint(); // a change still settling becomes the step to undo
  if (undoIndex <= 0) return;
  undoIndex--;
  restoreState(undoStack[undoIndex]);
  updateHistoryButtons();
}

function redo() {
  historyCheckpoint();
  if (undoIndex >= undoStack.length - 1) return;
  undoIndex++;
  restoreState(undoStack[undoIndex]);
  updateHistoryButtons();
}

function updateHistoryButtons() {
  const undoBtn = document.getElementById("undo_button");
  const redoBtn = document.getElementById("redo_button");
  if (undoBtn) undoBtn.disabled = undoIndex <= 0;
  if (redoBtn) redoBtn.disabled = undoIndex >= undoStack.length - 1;
  // The history moved, so the work changed: keep it (luma_autosave.js)
  if (typeof autosaveNoteChange === "function") autosaveNoteChange();
}

function initHistory() {
  undoStack = [];
  undoIndex = -1;
  historyCheckpoint(); // the starting point
}
