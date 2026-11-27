// The settings of every adjustable control on a page, for autosave (luma_autosave.js):
// each slider and menu, and each toggle ("… Off" / "… On"), plus the Drum Synth's.
// Used by the Luma-1 page and the Luma-Mu editor (mu/index.html), each for its own.
//
// A control is found again by its id, or, without one, by its kind and voice
// (the Pattern Editor's Volume and Pitch per voice: class and data-v). New controls
// are kept without being listed; SETTINGS_SKIP lists the ones that aren't.

// Not settings, or kept elsewhere:
// - the mode, the MIDI device and the Pattern Editor's Sync input (kept by luma_midisync.js); menus that act (Tools) or apply to a file (Raw Sample Format)
// - the pattern's own (BPM, length, Autopilot's Shuffle, Ratchet, Nudge and Grooviness,
//   each voice's shuffle): kept with the pattern
// - Flatten and Auto Chop: kept with each Undo step
// - the Drum Synth's sliders, preset and type (kept as its settings, below), and Repeat, which plays
// - the Luma-Mu editor's Pitch, fade and slot pitch: kept in its project
// - anything in a dialog
const SETTINGS_SKIP = [
  "#device_mode", "#midi_out_device", "#seqSyncSel", "#function_picker", "#binaryFormat", "#firmware_version_select",
  "#seqBpmIn", "#seqLenSel", "#seqApShuffle", "#seqApRatchet", "#seqApNudge", "#seqApGroove", ".seq-shuf-sel",
  "#hh_flatten", "#hh_level", "#hh_amount", "#hh_smooth", "#hh_loopfade", "#auto_chop_button",
  "#drum_synth_controls *", "#ds_preset", "#ds_type", "#ds_repeat",
  "#editor_pitch", "#percussion_decay", "#percussion_damping", "#repitch_slot", "#slot_pitch",
  "#autosave_dialog *", ".drive-dialog-overlay *",
].join(", ");

function settingsLabel(el) {
  return el.tagName === "BUTTON" ? el.textContent.trim() : el.value;
}

const settingsIsToggle = el =>
  (el.tagName === "BUTTON" || el.type === "button") && / (On|Off)$/.test(settingsLabel(el));

// How the control is found again, or null if it can't be
function settingsKey(el) {
  if (el.id) return "#" + el.id;
  if (el.dataset.v !== undefined && el.classList.length) return "." + el.classList[0] + '[data-v="' + el.dataset.v + '"]';
  return null;
}

function settingsControls() {
  return [...document.querySelectorAll('input[type="range"], select, input[type="button"], button')]
    .filter(el => (el.tagName === "SELECT" || el.type === "range" || settingsIsToggle(el)) &&
      !el.matches(SETTINGS_SKIP) && settingsKey(el));
}

// The settings now, as JSON (so two can be compared)
function settingsSnapshot() {
  const controls = {};
  for (const el of settingsControls()) {
    controls[settingsKey(el)] = settingsIsToggle(el) ? settingsLabel(el).endsWith(" On") : el.value;
  }
  return JSON.stringify({ controls, ds: typeof dsState === "function" ? dsState() : null });
}

// Puts the controls back as they were, each as if set by hand, so what they control
// follows: sliders and menus as if moved, toggles as if clicked
function settingsApply(json) {
  const { controls, ds } = JSON.parse(json);
  for (const [key, value] of Object.entries(controls)) {
    const el = document.querySelector(key);
    if (!el || el.matches(SETTINGS_SKIP)) continue;
    if (settingsIsToggle(el)) {
      if (settingsLabel(el).endsWith(" On") !== value) el.click();
    } else if (el.value !== value) {
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
  // The Drum Synth's settings, without making or playing its sound
  if (ds && typeof dsState === "function" && dsState() !== ds) {
    ({ preset: dsPreset, params: dsParams } = JSON.parse(ds));
    dsShowParams();
    dsCheckpoint();
  }
}
