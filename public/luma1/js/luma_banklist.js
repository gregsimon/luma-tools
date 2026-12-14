// Luma-1 Banks: the voice and pattern banks on the Luma-1's SD card, by name, and MIDI remote control
// (Luma-1 firmware 0.948 and later: LM_MIDI.ino sysex_bank_list_request, myControlChange / myProgramChange).
//
// Bank list SysEx: request cmd 0x0E (CMD_BANK_LIST | CMD_REQUEST), byte 1 = list type (0 voice banks
// /DRMBANKS, 1 pattern banks /RAMBANKS). Reply cmd 0x06: a 32-byte header (list type, count = 100,
// active voice bank or 0xFF) and 100 entries of 32 bytes: flags (bit 0 = present), name (C string,
// 24 bytes: BANKNAME.TXT for a voice bank, the RAM image's file name for a pattern bank).
// The Luma-1 reads ~100 SD folders for a list, so one request at a time, a second or two each.
//
// Remote control: Bank Select MSB (CC 0) then Program Change 0–99, on the Luma-1's MIDI channel
// (its channel 0 = omni). CC0 = 0 selects a pattern, 1 loads a voice bank, 2 loads a pattern bank.
// The Luma-1 acts on them only with MENU 79 "MIDI Prog Change" set to 01.
// Firmware 0.949 adds to the list reply's header: byte 4 = MENU 79 (1 on), byte 5 = its MIDI channel
// (0 omni, 1–16), byte 6 = header version (1: bytes 4–5 valid; 0 in 0.948). MENU 79 is also SysEx
// parameter 0x0A: set with cmd 0x04 [param, val], read with 0x0C (answered as 0x04 with val).
// The MIDI channel is parameter 0x01 (readable in 0.948 too).
// Rename: name utility set, cmd 0x05 (no reply): name (C string, 23 characters) in bytes 1–24, bank in 25,
// name type in 26 (0 voice bank: BANKNAME.TXT, any firmware; 1 pattern bank: firmware 0.951 renames the
// bank's one file in /RAMBANKS/NN/, FAT-unsafe characters become "_", no extension added; an empty bank
// beeps). The list is read again afterwards to show what the Luma-1 stored.
// 0.951 also loads a pattern bank by Program Change while playing (it stops first).
const BANKLIST_VOICE = 0, BANKLIST_PATTERN = 1;
const BANKLIST_MIN_FIRMWARE = 0.948;
const BANKLIST_PATTERN_RENAME_FIRMWARE = 0.951;
const BANKLIST_NAME_CHARS = 23;
const BANKLIST_TIMEOUT_MS = 8000;
const PC_BANK = { pattern: 0, voices: 1, patternBank: 2 };
const BANKLIST_CHANNEL_KEY = "lumaRemoteChannel";
const SX_PARAM_MIDI_CHAN = 0x01, SX_PARAM_MIDI_PC_ENABLE = 0x0A;
const lumaRemote = { pcEnable: null, chan: null };   // what the Luma-1 reports (null = not known)

const bankLists = [null, null];   // per list type: {active, entries: [{present, name}]}
let bankListQueue = [], bankListPending = null;   // pending: {type, timer}

// ── SysEx ──────────────────────────────────────────────────────────────────────────────────
function bankListFirmwareOk() {   // true / false, or null when the version isn't known yet
  return lumaFirmwareAtLeast(BANKLIST_MIN_FIRMWARE);
}

// Ask for a list; the requests go out one after another (the Luma-1 takes a moment for each)
function bankListRequest(type) {
  if (!midiOut) { bankListStatus("No MIDI device selected — pick the Luma-1 under MIDI Device", true); return; }
  if (bankListPending?.type === type || bankListQueue.includes(type)) return;
  bankListQueue.push(type);
  bankListNext();
}
function bankListNext() {
  if (bankListPending || !bankListQueue.length) return;
  const type = bankListQueue.shift();
  const buf = new Uint8Array(32);
  buf[0] = CMD_BANK_LIST | CMD_REQUEST;
  buf[1] = type;
  bankListPending = { type, timer: setTimeout(() => {
    bankListPending = null;
    bankListQueue = [];   // the Luma-1 isn't answering: don't ask for the other list too (Refresh asks again)
    const fw = bankListFirmwareOk();
    bankListStatus(`No reply from the Luma-1 for its ${type === BANKLIST_VOICE ? "voice" : "pattern"} bank list` +
      (fw === false ? ` — it reports firmware ${luma_firmware_version.replace(/\0/g, "").trim()}; bank lists need ${BANKLIST_MIN_FIRMWARE} or later.`
        : " — bank lists need Luma-1 firmware 0.948 or later, and SysEx over USB (MENU 85)."), true);
    bankListRender();
  }, BANKLIST_TIMEOUT_MS) };
  sendSysexToLuma(buf);
  bankListStatus(`Reading the ${type === BANKLIST_VOICE ? "voice" : "pattern"} bank list from the Luma-1…`);
  bankListRender();
}

// The reply, unpacked (called from onMIDIMessageReceived)
function bankListParse(data) {
  if (!data || data.length < 32 || data[0] !== CMD_BANK_LIST) return null;
  const type = data[1], count = Math.min(data[2], 100), active = data[3];
  if (type !== BANKLIST_VOICE && type !== BANKLIST_PATTERN) return null;
  const dec = new TextDecoder(), entries = [];
  for (let n = 0; n < count; n++) {
    const o = 32 + n * 32;
    if (o + 32 > data.length) break;
    const raw = data.slice(o + 1, o + 25), end = raw.indexOf(0);
    entries.push({ present: (data[o] & 1) === 1, name: dec.decode(end < 0 ? raw : raw.slice(0, end)).trim() });
  }
  const v1 = data[6] >= 1;   // firmware 0.949+: MENU 79 and the MIDI channel are in bytes 4 and 5
  return { type, active: active < 100 ? active : null, entries, pcEnable: v1 ? data[4] === 1 : null, chan: v1 ? data[5] : null };
}
function bankListOnReply(data) {
  const list = bankListParse(data);
  if (!list) { console.log("Bank list reply not understood"); return; }
  bankLists[list.type] = list;
  if (list.pcEnable !== null) lumaRemoteSet({ pcEnable: list.pcEnable, chan: list.chan });
  else if (lumaRemote.chan === null) paramRequest(SX_PARAM_MIDI_CHAN);   // 0.948: ask for the channel
  if (bankListPending && bankListPending.type === list.type) { clearTimeout(bankListPending.timer); bankListPending = null; }
  const used = list.entries.filter(e => e.present).length;
  bankListStatus(`${list.type === BANKLIST_VOICE ? "Voice" : "Pattern"} banks: ${used} of 100 in use` +
    (list.type === BANKLIST_VOICE && list.active !== null ? ` · bank ${String(list.active).padStart(2, "0")} is loaded` : ""));
  bankListRender();
  bankListNext();
}

// ── Luma-1 parameters: MENU 79 and the MIDI channel ───────────────────────────────────────
function paramRequest(param) {
  if (!midiOut) return;
  const buf = new Uint8Array(32); buf[0] = CMD_PARAM | CMD_REQUEST; buf[1] = param;
  sendSysexToLuma(buf);
}
function paramSet(param, val) {
  if (!midiOut) return;
  const buf = new Uint8Array(32); buf[0] = CMD_PARAM; buf[1] = param; buf[2] = val;
  sendSysexToLuma(buf);
}
// A parameter reply (cmd 0x04), from onMIDIMessageReceived
function paramOnReply(data) {
  if (data[2] === 0xFF) return;   // a parameter the firmware doesn't know (0.949 replies 0xFF)
  if (data[1] === SX_PARAM_MIDI_PC_ENABLE && data[2] <= 1) lumaRemoteSet({ pcEnable: data[2] === 1 });
  else if (data[1] === SX_PARAM_MIDI_CHAN && data[2] <= 16) lumaRemoteSet({ chan: data[2] });
}
// The Luma-1 on channel 1–16: send on it (on omni, any channel works and the chosen one is kept)
function lumaRemoteSet(info) {
  Object.assign(lumaRemote, info);
  if (info.chan >= 1 && info.chan <= 16) {
    try { localStorage.setItem(BANKLIST_CHANNEL_KEY, String(info.chan)); } catch (e) { /* private mode */ }
    bankListQueryAll(".banklist-channel").forEach(sel => { sel.value = String(info.chan); });
  }
  bankListRenderRemote();
}
function remoteEnable() {
  paramSet(SX_PARAM_MIDI_PC_ENABLE, 1);
  setTimeout(() => paramRequest(SX_PARAM_MIDI_PC_ENABLE), 300);   // read it back
  bankListStatus("Sent: turn on Program Change receive (MENU 79) — the Luma-1 keeps the setting");
}
function bankListRenderRemote() {
  bankListQueryAll(".banklist-remote").forEach(bankListRenderRemoteInto);
}
function bankListRenderRemoteInto(box) {
  box.textContent = "";
  const chanText = lumaRemote.chan === null ? "" : lumaRemote.chan === 0 ? "Luma-1 on omni" : `Luma-1 on channel ${lumaRemote.chan}`;
  if (lumaRemote.pcEnable === false) {
    box.append(bankListEl("span", "banklist-off", "Program Change receive is off (MENU 79)"));
    const on = bankListEl("input"); on.type = "button"; on.className = "ctl-1 banklist-enable"; on.value = "Turn On";
    on.title = "Turn on MENU 79 \"MIDI Prog Change\" on the Luma-1, so Load and Select work (it is saved on the Luma-1)";
    on.onclick = remoteEnable;
    box.append(on);
  } else if (lumaRemote.pcEnable === true) box.append(bankListEl("span", "banklist-on", "Program Change receive on"));
  if (chanText) box.append(bankListEl("span", "banklist-chan", chanText));
}

// ── remote control: CC 0 + Program Change ─────────────────────────────────────────────────
function remoteChannel() {
  let c = 1;
  try { c = +localStorage.getItem(BANKLIST_CHANNEL_KEY) || 1; } catch (e) { /* private mode */ }
  return Math.min(16, Math.max(1, c));
}
function remoteSend(bankSelect, program) {
  if (!midiOut) { bankListStatus("No MIDI device selected — pick the Luma-1 under MIDI Device", true); return false; }
  if (lumaRemote.pcEnable === false) { bankListStatus("Program Change receive is off on the Luma-1: press Turn On (or set MENU 79 to 01) first", true); return false; }
  const ch = remoteChannel() - 1;
  midiOut.send([0xB0 | ch, 0x00, bankSelect]);
  midiOut.send([0xC0 | ch, program]);
  return true;
}
const nn = n => String(n).padStart(2, "0");
const bankListAsk = msg => (typeof window !== "undefined" && window.__lumaNoConfirm) || confirm(msg);
function remoteSelectPattern(n) {
  if (remoteSend(PC_BANK.pattern, n))
    bankListStatus(`Sent: select pattern ${nn(n)} (if the Luma-1 is playing, it switches at the end of the current pattern; ignored while CHAIN is on or recording)`);
}
function remoteLoadVoiceBank(n) {
  const e = bankLists[BANKLIST_VOICE]?.entries[n];
  if (!bankListAsk(`Load voice bank ${nn(n)}${e?.name ? ` "${e.name}"` : ""} on the Luma-1?\n\nIts current sounds are replaced by the bank's. The SD card is not changed.`)) return;
  if (!remoteSend(PC_BANK.voices, n)) return;
  bankListStatus(`Sent: load voice bank ${nn(n)} — the Luma-1 takes a few seconds`);
  setTimeout(() => { if (bankListViews().length) bankListRequest(BANKLIST_VOICE); }, 5000);   // to show which bank is loaded
}
function remoteLoadPatternBank(n) {
  const e = bankLists[BANKLIST_PATTERN]?.entries[n];
  if (!bankListAsk(`Load pattern bank ${nn(n)}${e?.name ? ` (${e.name})` : ""} on the Luma-1?\n\nIts current patterns and chains are replaced, and its sequencer restarts. The SD card is not changed.`)) return;
  if (remoteSend(PC_BANK.patternBank, n))
    bankListStatus(`Sent: load pattern bank ${nn(n)}` + (lumaFirmwareAtLeast(0.951)
      ? " (if the Luma-1 is playing, it stops first; ignored while recording or in its menu)"
      : " (ignored while the Luma-1 is playing, recording or in its menu)"));
}

// A "Luma-1 Banks…" entry at the end of a bank menu: picking it opens the window and puts the
// menu back on the bank it was on (the Pattern Storage Manager has no room for another button)
function bankListMenuEntry(sel) {
  if (!sel) return;
  sel.options.add(new Option("Luma-1 Banks…", "banks"));
  let was = sel.value;
  sel.addEventListener("change", e => {
    if (sel.value !== "banks") { was = sel.value; return; }
    e.stopImmediatePropagation();   // the bank stays what it was: nothing else hears of it
    sel.value = was;
    showBankList();
  });
}

// ── the Luma-1 Banks window, and the same lists in the Librarian ─────────────────────────────
// Every place that shows the lists is a "view": the window (bankListDialog) and the Librarian's
// Luma-1 panel (bankListPanelEl, with Write buttons). Replies and status updates go to all of them.
let bankListDialog = null, bankListClose = null, bankListPanelEl = null;
function bankListViews() {
  return [bankListDialog, bankListPanelEl].filter(v => v && v.isConnected);
}
function bankListQueryAll(sel) {
  return bankListViews().flatMap(v => [...v.querySelectorAll(sel)]);
}
function bankListStatus(msg, isErr) {
  bankListQueryAll(".banklist-status").forEach(el => { el.textContent = msg; el.classList.toggle("error", !!isErr); });
  console.log(msg);
}
function bankListEl(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function bankListShowTab(id) { document.getElementById(id)?.click(); }

// The controls, the remote status and the two lists, into root (the window or the Librarian panel)
function bankListBuild(root, { write = false } = {}) {
  root.classList.add("banklist-view");
  if (write) root.classList.add("banklist-writable");
  // controls: refresh, show empty, MIDI channel, select pattern
  const bar = bankListEl("div", "banklist-bar");
  const refresh = bankListEl("input"); refresh.type = "button"; refresh.className = "ctl-1"; refresh.value = "Refresh";
  refresh.title = "Read both bank lists from the Luma-1's SD card again";
  refresh.onclick = bankListRefresh;
  const showEmpty = bankListEl("label", "banklist-check");
  const cb = bankListEl("input"); cb.type = "checkbox"; cb.className = "banklist-show-empty"; cb.onchange = bankListRender;
  showEmpty.append(cb, " Show empty banks");
  const chLabel = bankListEl("label", "field", "MIDI Channel ");
  const ch = bankListEl("select", "ctl-1 banklist-channel");
  for (let i = 1; i <= 16; i++) ch.options.add(new Option(String(i), String(i)));
  ch.value = String(remoteChannel());
  ch.title = "The channel for Bank Select + Program Change. Set it to the Luma-1's MIDI channel (any channel works when the Luma-1 is on omni, channel 0).";
  ch.onchange = () => {
    try { localStorage.setItem(BANKLIST_CHANNEL_KEY, ch.value); } catch (e) { /* private mode */ }
    bankListQueryAll(".banklist-channel").forEach(o => { o.value = ch.value; });
  };
  chLabel.append(ch);
  const selLabel = bankListEl("label", "field", "Pattern ");
  const pat = bankListEl("select", "ctl-1 banklist-pattern");
  for (let i = 0; i <= 99; i++) pat.options.add(new Option(nn(i), String(i)));
  selLabel.append(pat);
  const sel = bankListEl("input"); sel.type = "button"; sel.className = "ctl-1"; sel.value = "Select on Luma-1";
  sel.title = "Make this pattern the Luma-1's current pattern (Bank Select 0 + Program Change). When playing, it switches at the end of the current pattern.";
  sel.onclick = () => remoteSelectPattern(+pat.value);
  bar.append(refresh, showEmpty, bankListEl("span", "drive-spacer"), chLabel, selLabel, sel);
  root.append(bar, bankListEl("div", "banklist-remote"));

  // the two lists
  const cols = bankListEl("div", "banklist-cols");
  for (const [type, title] of [[BANKLIST_VOICE, "Voice Banks"], [BANKLIST_PATTERN, "Pattern Banks"]]) {
    const col = bankListEl("div", "banklist-col");
    col.append(bankListEl("div", "banklist-head", title), bankListEl("div", `banklist-list banklist-list-${type}`));
    cols.append(col);
  }
  root.append(cols);
  root.append(bankListEl("div", "banklist-note",
    "Load sends Bank Select + Program Change: the Luma-1 acts on it only with MENU 79 \"MIDI Prog Change\" set to 01 (firmware 0.949 shows it here, with a Turn On button). " +
    "Read copies the bank into the Sample Editor or Pattern Editor." +
    (write ? " Write saves the editor's bank or patterns into that bank on the SD card (Show empty banks to write to a new one)." : "") +
    " Bank lists and remote loading need Luma-1 firmware 0.948 or later."));
}
function bankListRefresh() { bankListRequest(BANKLIST_VOICE); bankListRequest(BANKLIST_PATTERN); }

// A view has opened: show what's known, and read the lists not read yet
function bankListActivate() {
  bankListRender();
  bankListRenderRemote();
  // firmware known to be older: say so instead of asking (Refresh still asks)
  if (bankListFirmwareOk() === false) {
    bankListStatus(`The Luma-1 reports firmware ${luma_firmware_version.replace(/\0/g, "").trim()}: bank lists and remote loading need ${BANKLIST_MIN_FIRMWARE} or later.`, true);
    return;
  }
  if (!bankLists[BANKLIST_VOICE]) bankListRequest(BANKLIST_VOICE);
  if (!bankLists[BANKLIST_PATTERN]) bankListRequest(BANKLIST_PATTERN);
}

function showBankList() {
  if (bankListDialog) return;
  const overlay = bankListEl("div", "drive-dialog-overlay");
  const dialog = bankListEl("div", "drive-dialog banklist-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-label", "Luma-1 Banks");
  dialog.append(bankListEl("div", "drive-dialog-title", "Luma-1 Banks"));
  bankListBuild(dialog);
  const footer = bankListEl("div", "drive-dialog-footer");
  const status = bankListEl("span", "banklist-status");
  const close = bankListEl("input"); close.type = "button"; close.className = "ctl-1"; close.value = "Close";
  footer.append(status, bankListEl("span", "drive-spacer"), close);
  dialog.append(footer);
  overlay.append(dialog);

  const onKey = e => { if (e.key === "Escape") { e.preventDefault(); finish(); } };
  const finish = () => { overlay.remove(); document.removeEventListener("keydown", onKey); bankListDialog = null; bankListClose = null; };
  bankListClose = finish;
  close.onclick = finish;
  overlay.addEventListener("mousedown", e => { if (e.target === overlay) finish(); });
  document.addEventListener("keydown", onKey);
  document.body.append(overlay);
  bankListDialog = dialog;
  bankListActivate();
}

// The Librarian's Luma-1 place (luma_librarian.js): the same lists, with Write. Built once and kept,
// so the lists and the "Show empty banks" choice stay while the browser goes elsewhere and back.
function bankListPanel() {
  if (!bankListPanelEl) {
    bankListPanelEl = bankListEl("div", "banklist-panel");
    bankListBuild(bankListPanelEl, { write: true });
    bankListPanelEl.append(bankListEl("div", "banklist-panel-status banklist-status"));
  }
  queueMicrotask(() => { if (bankListPanelEl.isConnected) bankListActivate(); });   // once the browser has put it in place
  return bankListPanelEl;
}

function bankListRender() {
  bankListViews().forEach(bankListRenderView);
}
function bankListRenderView(view) {
  const showEmpty = view.querySelector(".banklist-show-empty")?.checked;
  const writable = view.classList.contains("banklist-writable");
  for (const type of [BANKLIST_VOICE, BANKLIST_PATTERN]) {
    const box = view.querySelector(`.banklist-list-${type}`);
    if (!box) continue;
    box.textContent = "";
    const list = bankLists[type];
    if (!list) {
      box.append(bankListEl("div", "banklist-empty", bankListPending?.type === type || bankListQueue.includes(type) ? "Reading…" : "Not read yet"));
      continue;
    }
    let shown = 0;
    list.entries.forEach((e, n) => {
      if (!e.present && !showEmpty) return;
      shown++;
      const row = bankListEl("div", "banklist-row" + (e.present ? "" : " banklist-absent") + (list.active === n ? " banklist-active" : ""));
      row.dataset.bank = n;
      row.append(bankListEl("span", "banklist-num", nn(n)),
        bankListEl("span", "banklist-name", e.present ? (e.name || "(no name)") : "— empty"));
      if (list.active === n) row.append(bankListEl("span", "banklist-tag", "loaded"));
      const load = bankListEl("input"); load.type = "button"; load.className = "ctl-1 banklist-load"; load.value = "Load";
      load.title = type === BANKLIST_VOICE ? "Load this voice bank on the Luma-1" : "Load this pattern bank on the Luma-1 (its sequencer restarts)";
      load.disabled = !e.present;
      load.onclick = () => (type === BANKLIST_VOICE ? remoteLoadVoiceBank : remoteLoadPatternBank)(n);
      const read = bankListEl("input"); read.type = "button"; read.className = "ctl-1 banklist-read"; read.value = "Read";
      read.title = type === BANKLIST_VOICE ? "Read this bank's sounds into the Sample Editor" : "Read this bank's patterns into the Pattern Editor";
      read.disabled = !e.present;
      read.onclick = () => bankListRead(type, n);
      const rename = bankListEl("input"); rename.type = "button"; rename.className = "ctl-1 banklist-rename"; rename.value = "Rename";
      const canRename = bankListCanRename(type);
      rename.title = canRename ? "Rename this bank on the Luma-1's SD card"
        : "Renaming pattern banks needs Luma-1 firmware 0.951 or later";
      rename.disabled = !e.present || !canRename;
      rename.onclick = () => bankListRename(type, n);
      row.append(bankListEl("span", "drive-spacer"), load, read, rename);
      if (writable) {
        const write = bankListEl("input"); write.type = "button"; write.className = "ctl-1 banklist-write"; write.value = "Write";
        write.title = type === BANKLIST_VOICE ? "Write the Sample Editor's bank into this voice bank on the Luma-1's SD card"
          : "Write the Pattern Editor's patterns into this pattern bank on the Luma-1's SD card";
        write.disabled = !bankListCanWrite(type);
        write.onclick = () => bankListWrite(type, n);
        row.append(write);
      }
      box.append(row);
    });
    if (!shown) box.append(bankListEl("div", "banklist-empty", "No banks on the SD card"));
  }
}

// Rename a bank in place on the SD card (name utility set). Voice banks: any firmware with bank lists;
// pattern banks: 0.951 or later (older firmware ignores it), keeping the file's extension
function bankListCanRename(type) {
  return type === BANKLIST_VOICE || lumaFirmwareAtLeast(BANKLIST_PATTERN_RENAME_FIRMWARE) === true;
}
// The name as the Luma-1 will store it: printable ASCII; for a file name (pattern bank), the
// characters FAT can't hold become "_" and trailing spaces and dots go, as the firmware does
function bankListCleanName(type, name, max) {
  let s = String(name || "").replace(/[^\x20-\x7e]/g, type === BANKLIST_PATTERN ? "_" : "");
  if (type === BANKLIST_PATTERN) s = s.replace(/[\/\\:*?"<>|]/g, "_");
  s = s.trim().slice(0, max);
  return type === BANKLIST_PATTERN ? s.replace(/[ .]+$/, "") : s.trim();
}
function bankListRename(type, n) {
  const e = bankLists[type]?.entries[n];
  if (!e?.present) return;
  if (!midiOut) { bankListStatus("No MIDI device selected — pick the Luma-1 under MIDI Device", true); return; }
  if (!bankListCanRename(type)) { bankListStatus("Renaming pattern banks needs Luma-1 firmware 0.951 or later", true); return; }
  const kind = type === BANKLIST_VOICE ? "voice" : "pattern";
  const ext = type === BANKLIST_PATTERN ? ((e.name || "").match(/\.[A-Za-z0-9]{1,4}$/)?.[0] || ".BIN") : "";
  const current = ext && (e.name || "").endsWith(ext) ? e.name.slice(0, -ext.length) : (e.name || "");
  const max = BANKLIST_NAME_CHARS - ext.length;
  const typed = typeof window !== "undefined" && window.__lumaPrompt ? window.__lumaPrompt(current)
    : prompt(`New name for ${kind} bank ${nn(n)}, up to ${max} characters` + (ext ? ` (${ext} stays on the end)` : "") + ":", current);
  if (typed === null || typed === undefined) return;
  const name = bankListCleanName(type, typed, max);
  if (!name) { bankListStatus("The name is empty: nothing was renamed", true); return; }
  const full = name + ext;
  if (full === e.name) return;
  const buf = new Uint8Array(32);
  buf[0] = CMD_UTIL;
  for (let i = 0; i < full.length; i++) buf[i + 1] = full.charCodeAt(i);
  buf[25] = n;
  buf[26] = type === BANKLIST_VOICE ? SX_VOICE_BANK_NAME : SX_RAM_BANK_NAME;
  sendSysexToLuma(buf);
  bankLists[type].entries[n] = { present: true, name: full };
  bankListRender();
  bankListStatus(`Renamed ${kind} bank ${nn(n)} to "${full}" — reading the list again to check`);
  // No reply to a rename: the list shows what the Luma-1 stored
  setTimeout(() => { if (bankListViews().length) bankListRequest(type); }, 1500);
}

// Read a bank into the editor with the existing Read buttons' code
function bankListRead(type, n) {
  if (type === BANKLIST_VOICE) {
    const sel = de("bankId2");
    if (!sel || typeof readBankfromDevice !== "function") return;
    sel.value = String(n);
    const name = bankLists[BANKLIST_VOICE]?.entries[n]?.name, bn = de("bank_name");
    if (bn && name) bn.value = name;
    bankListShowTab("sample_editor_tab_button");
    readBankfromDevice();
  } else {
    const sel = de("ram_bankId");
    if (!sel || typeof readRAMfromDevice !== "function") return;
    sel.value = String(n);
    if (typeof ramUpdateNameField === "function") ramUpdateNameField();
    bankListShowTab("pattern_editor_tab_button");
    readRAMfromDevice();
  }
  if (bankListClose) bankListClose();
}

// Write (the Librarian's Luma-1 place): the editor's bank or patterns into SD bank n, with the
// Sample Editor's / Pattern Editor's own Write code
function bankListCanWrite(type) {
  if (type === BANKLIST_VOICE) return typeof bank !== "undefined" && Array.isArray(bank) && bank.some(s => s && s.sampleData && s.sampleLength);
  return typeof ram_dump !== "undefined" && !!ram_dump;
}
function bankListWrite(type, n) {
  if (!midiOut) { bankListStatus("No MIDI device selected — pick the Luma-1 under MIDI Device", true); return; }
  if (!bankListCanWrite(type)) {
    bankListStatus(type === BANKLIST_VOICE ? "The Sample Editor has no sounds to write" : "The Pattern Editor has no patterns to write", true);
    return;
  }
  const e = bankLists[type]?.entries[n];
  const what = e?.present ? `${nn(n)}${e.name ? ` "${e.name}"` : ""}` : nn(n);
  if (type === BANKLIST_VOICE) {
    const sel = de("bankId2"), bn = de("bank_name");
    const name = ((bn && bn.value) || "Untitled").slice(0, 24);
    if (!bankListAsk(`Write the Sample Editor's bank "${name}" to voice bank ${what} on the Luma-1's SD card?` +
      (e?.present ? "\n\nThe sounds in that bank now are replaced." : ""))) return;
    if (sel) sel.value = String(n);
    writeBankToDevice();
    bankListWritten(type, n, name, `Sent the Sample Editor's bank to voice bank ${nn(n)} — the Luma-1 takes a few seconds to store it`);
  } else {
    const sel = de("ram_bankId");
    if (sel) sel.value = String(n);
    if (typeof ramUpdateNameField === "function") ramUpdateNameField();
    if (!writeRAMToDevice()) return;   // it asks first; false when cancelled
    bankListWritten(type, n, ramHeaderName(n).split("/").pop(), `Sent the patterns to pattern bank ${nn(n)} as ${ramHeaderName(n).split("/").pop()}`);
  }
}
// The list shows the written bank straight away (Refresh reads the SD card again)
function bankListWritten(type, n, name, msg) {
  const list = bankLists[type];
  if (list && list.entries[n]) list.entries[n] = { present: true, name };
  bankListRender();
  bankListStatus(msg);
}
