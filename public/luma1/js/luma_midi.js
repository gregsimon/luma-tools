// MIDI and Sysex communication functions

// Sends a 32-byte header plus any payload after it (e.g. the 8 KB pattern RAM image).
function sendSysexToLuma(header) {
  if (!midiOut) return;

  // pack into the MIDI message
  // [f0] [69] [ulaw data] ..... [f7]
  var binaryStream = [];
  for (let i = 0; i < header.length; i++) binaryStream.push(header[i]); // 32b header + payload

  // pack msg into 7bits
  var ulaw_stream_7bits = pack_sysex(binaryStream, true);

  // now add the sysex around it 0xf0 0x69 ulaw_stream_7bits 0xf7
  var sysx = [0xf0, 0x69];
  var sysx2 = sysx.concat(ulaw_stream_7bits);
  sysx2.push(0xf7);

  if (throttle_midi_send_ms > 0) {
    setTimeout(
      function (packet) {
        console.log(`sendSysexToLuma ${packet.length}`);
        midiOut.send(packet);
      },
      throttle_midi_send_ms,
      sysx2,
    );
  } else midiOut.send(sysx2);
}

function onMIDIMessageReceived(event) {
  // MIDI clock (F8) and Active Sensing (FE) come many times a second: not logged (the Pattern Editor's
  // Sync follows the clock itself, luma_midisync.js). Start, Continue and Stop are.
  if (event.data.length === 1 && (event.data[0] === 0xf8 || event.data[0] === 0xfe)) return;
  let str = formatMidiLogString(event);
  if (str != "") {
    const midi_log = de("midi_log");
    if (midi_log) {
      midi_log.innerHTML += `${str} \n`;
      midi_log.scrollTop = midi_log.scrollHeight;
    }
  }

  console.log(`onMIDIMessageReceived ${event.data.length} bytes`);
  //console.log(`last byte is ${event.data[event.data.length - 1].toString(16)}`);

  if (event.data[0] == 0xf0) {
    // Unpack the Sysex to figure out what we received.
    const decoder = new TextDecoder();
    //console.log(`event.data MIDI In = ${event.data.length} bytes`);
    const dataToBeUnpacked = event.data.slice(2, event.data.length - 1)
    //console.log(`event.data = ${event.data}`);
    //console.log(`dataToBeUnpacked = ${dataToBeUnpacked}`);
    var data = Uint8Array.from(
      unpack_sysex(dataToBeUnpacked),
    );
    var type = data[0];
    if (type == CMD_SAMPLE || type == (CMD_SAMPLE | CMD_REQUEST) || 
        type == CMD_SAMPLE_BANK || type == (CMD_SAMPLE_BANK | CMD_REQUEST)) {
      // 0x00, 0x08, 0x01, or 0x09 for samples
      var name = data.slice(1, 24);
      var name_len = 0;
      for (var i = 0; i < name.length; i++) {
        if (name[i] == 0) break;
        name_len++;
      }
      sampleName = decoder.decode(name.slice(0, name_len));
      console.log(sampleName);
      const nameInput = document.getElementById("sample_name");
      if (nameInput) nameInput.value = sampleName;
      
      var ulaw_data = data.slice(32);
      var ulaw_data_ab = arrayToArrayBuffer(ulaw_data);

      if (reading_banks) {
        const paddedData = fitToSlot(reading_banks_current_slot, new Uint8Array(ulaw_data_ab));
        bank[reading_banks_current_slot].sampleData = paddedData;
        bank[reading_banks_current_slot].sampleLength = paddedData.length;
        const snInput = document.getElementById("sample_name");
        bank[reading_banks_current_slot].name = snInput ? snInput.value : "untitled";
        bank[reading_banks_current_slot].original_binary = cloneArrayBuffer(ulaw_data_ab);

        reading_banks_current_slot++;
        if (reading_banks_current_slot < slot_names.length)
          readNextSampleInBank();
        else reading_banks = false;
      } else {
        editorSampleData = new Uint8Array(ulaw_data_ab);
        editorSampleLength = ulaw_data_ab.byteLength;
        editor_out_point = editorSampleLength - 1;
        binaryFileRaw = null;
        binaryFileOriginal = ulaw_data_ab; // save the binary stream
      }

      if (typeof resizeCanvasToParent === 'function') resizeCanvasToParent();
      if (typeof redrawAllWaveforms === 'function') redrawAllWaveforms();
      if (typeof updateStatusBar === 'function') updateStatusBar();
    } else if (type == CMD_UTIL || type == (CMD_UTIL | CMD_REQUEST)) {
      var enc = new TextDecoder("utf-8");
      switch (data[26]) {
        case SX_TEENSY_VERSION:
          luma_firmware_version = enc.decode(data.slice(1, 25));
          const fv = document.getElementById("firmware_version");
          if (fv) fv.innerHTML = luma_firmware_version;
          // 0.951: longer pattern bank names, and renaming pattern banks
          if (typeof ramUpdateNameField === "function") ramUpdateNameField();
          if (typeof bankListRender === "function") bankListRender();
          break;
        case SX_SERIAL_NUMBER:
          luma_serial_number = enc.decode(data.slice(1, 25));
          const sn = de("serial_number");
          if (sn) sn.innerHTML = luma_serial_number;
          break;
        case SX_RAM_BANK_NAME:
          console.log("SX_RAM_BANK_NAME received");
          break;
        case SX_VOICE_BANK_NAME:
          console.log("SX_VOICE_BANK_NAME received");
          bank_name = enc.decode(data.slice(1, 25));
          const bn = de("bank_name");
          if (bn) bn.value = bank_name;
          break;
      }
    } else if (type == CMD_RAM_BANK || type == (CMD_RAM_BANK | CMD_REQUEST)) {
      console.log(`CMD_RAM_BANK ${event.data.length} bytes`);
      const ramName = decoder.decode(data.slice(1, 25)).split("\0")[0];
      const ramBank = data[25];
      if (ramRequest) { clearTimeout(ramRequest.timer); ramRequest = null; }
      ramSetNameField(ramName.split("/").pop());
      ram_dump = data.slice(32);
      var el = de("ram_editor");
      if (el) {
        var format = {
          width: 16,
          html: false,
          format: "twos",
        };
        el.innerText = hexy(ram_dump, format);
      }
      // Notify step sequencer
      if (typeof seqOnRamReceived === 'function')
        seqOnRamReceived(ram_dump, `Luma-1 ${ramBank === 255 ? "active RAM" : "bank " + String(ramBank).padStart(2, "0")}` + (ramName ? `: ${ramName}` : ""));
    } else if (type == CMD_PARAM) {
      if (typeof paramOnReply === 'function') paramOnReply(data);
    } else if (type == CMD_BANK_LIST) {
      if (typeof bankListOnReply === 'function') bankListOnReply(data);
    } else {
      console.log("unsupported Luma packet type=" + type);
    }
  }
}

function refreshMidiDeviceList(event) {
  var midiSelectElement = de("midi_out_device");
  if (!midiSelectElement) return;

  midiSelectElement.innerHTML = "";
  let outputs = midiAccess.outputs;
  let inputs = midiAccess.inputs;

  midiSelectElement.options.add(
    new Option("NO MIDI Connection", "NONE", false, false),
  );

  outputs.forEach((port) => {
    midiSelectElement.options.add(
      new Option(port.name, port.fingerprint, false, false),
    );
  });
  midiSelectElement.selectedIndex = 0;

  if (midiSelectElement.value != undefined) {
    midiSelectElement.value = settings_midiDeviceName;
    outputs.forEach((port) => {
      if (0 == port.name.localeCompare(settings_midiDeviceName)) {
        midiOut = port;
      }
    });

    inputs.forEach((port) => {
      if (0 == port.name.localeCompare(settings_midiDeviceName)) {
        midiIn = port;
        midiIn.onmidimessage = onMIDIMessageReceived;
      }
    });
  }
  // The Pattern Editor's Sync menu lists the MIDI inputs too
  if (typeof syncRefreshInputs === 'function') syncRefreshInputs();
}

function userChangedMIDIOutDevice(event) {
  let outputs = midiAccess.outputs,
    inputs = midiAccess.inputs,
    selectedIndex = event.target.selectedIndex - 1;

  midiOut = undefined;
  midiIn = undefined;
  outputs.forEach((port) => {
    if (selectedIndex == 0) {
      midiOut = port;
      settings_midiDeviceName = port.name;
      if (typeof saveSettings === 'function') saveSettings();
    }
    selectedIndex--;
  });

  inputs.forEach((port) => {
    if (0 == port.name.localeCompare(settings_midiDeviceName)) {
      midiIn = port;
      midiIn.onmidimessage = onMIDIMessageReceived;
    }
  });
}

function onMidiSuccessCallback(access) {
  midiAccess = access;
  var selectMidiOut = de("midi_out_device");

  access.onstatechange = (event) => {
    refreshMidiDeviceList();
  };
  if (selectMidiOut) selectMidiOut.onchange = userChangedMIDIOutDevice;

  refreshMidiDeviceList();

  if (midiIn != null && midiOut != null) {
    console.log("Connected to Luma");
    var buf = new Uint8Array(32);
    buf[0] = CMD_UTIL | 0x08;
    buf[26] = SX_TEENSY_VERSION;
    sendSysexToLuma(buf);

    buf[26] = SX_SERIAL_NUMBER;
    sendSysexToLuma(buf);

    buf[26] = SX_VOICE_BANK_NAME;
    buf[25] = 0xff; // currently active bank
    sendSysexToLuma(buf);
  }
}

function onMidiFailCallback(err) {
  console.log(`WebMIDI failed to initialize: ${err.code}`);
  const mf = document.getElementById("midiFailed");
  if (mf) mf.style.display = "block";
}

// ─── Sample SysEx as the Luma-1 firmware receives it ─────────────────────────────────────────
// (joebritt/luma1 TeensyCode/Luma1: LM_MIDI.ino mySystemExclusiveChunk / process_sysex_byte,
//  LM_Voices.ino set_voice / needed_hw_len)
//  1. The receiver adds 1 to the byte count when F7 arrives, without storing a byte, and takes
//     the sample length as count - 32 (the header's sample_len field is not used). So the Luma-1
//     sees one byte more than was sent; that last byte is whatever is in its buffer (zero after
//     a previous load).
//  2. set_voice() pads its 32 KB buffer from `len` with `!= 32768`: a length above 32768 never
//     stops and hangs the Luma-1 (STAGING writes; SD bank loads clamp to 32 KB).
//  3. When the stored byte count is a multiple of 7, F7 arrives where a group's high-bits byte is
//     expected and the message never ends: the next message is appended to it.
//  4. Lengths play as 2 KB (exactly 2048), 4 KB, 8 KB or 32 KB; the rest is filled with silence.
//     TOM and CONGA always load 16 KB each. The HIHAT loops through the whole size.
const LUMA_SYSEX_HEADER = 32;
function lumaSizeClass(len) {
  if (len === 2048) return 2048;
  if (len > 2048 && len <= 4096) return 4096;
  if (len > 4096 && len <= 8192) return 8192;
  return 32768;
}
// Bytes to send for a sample of n bytes in slotId, and the length the Luma-1 will see.
function lumaSampleSysexBody(data, n, slotId) {
  const limit = (current_mode === "luma1") ? getSlotMaxSize(slotId) : getMaxSampleSize();
  n = Math.min(n, limit);
  if (!(n >= 1)) return { body: [], seen: 0, sent: 0, trimmed: 0 };
  const ok = L => L >= 1 && L <= limit && ((LUMA_SYSEX_HEADER + L - 1) % 7) !== 0;
  // seen length: n itself; else one more or one less in the same size class; else nearest that works
  let seen = [n, n + 1, n - 1].find(L => ok(L) && lumaSizeClass(L) === lumaSizeClass(n));
  if (seen === undefined) seen = [n + 1, n - 1, n - 2, n + 2].find(ok);
  const k = seen - 1, body = new Array(k);
  for (let i = 0; i < k; i++) body[i] = i < n ? data[i] : 0;
  return { body, seen, sent: k, trimmed: n };
}
function lumaHatWarning(slotId, seen) {
  if (current_mode !== "luma1" || slotId !== DRUM_HIHAT) return null;
  const cls = lumaSizeClass(seen);
  if (seen === cls) return null;
  return `HIHAT: the Luma-1 loops the hi-hat through the whole ${cls / 1024} KB, but this sample is ` +
    `${seen} bytes, so every loop has ${cls - seen} bytes of silence. For a seamless hi-hat use a ` +
    `loop of exactly 4096, 8192 or 32768 bytes.`;
}
function lumaSampleMessage(nameBytes, bankId, slotId, data, n) {
  const { body, seen } = lumaSampleSysexBody(data, n, slotId);
  const binaryStream = new Array(LUMA_SYSEX_HEADER).fill(0);
  binaryStream[0] = CMD_SAMPLE_BANK;
  for (let i = 0; i < nameBytes.length && i < 24; i++) binaryStream[i + 1] = nameBytes[i];
  binaryStream[25] = +bankId;
  binaryStream[26] = +slotId;
  binaryStream[27] = seen & 0xff;          // sample_len (not used by the firmware, filled in anyway)
  binaryStream[28] = (seen >> 8) & 0xff;
  for (let i = 0; i < body.length; i++) binaryStream.push(body[i]);
  const sysx = [0xf0, 0x69].concat(pack_sysex(binaryStream, true));
  sysx.push(0xf7);
  return { sysx, seen };
}

function writeSampleToDevice(slotId = 255) {
  var numSamples = editor_out_point - editor_in_point + 1;
  const bId = de("bankId");
  const sId = de("slotId");
  const toSlot = sId ? +sId.value : 0;
  const data = editorSampleData.subarray(editor_in_point, editor_in_point + numSamples);

  const kMaxChars = 24;
  const snInput = document.getElementById("sample_name");
  sampleName = (snInput ? snInput.value : "untitled").slice(0, kMaxChars);
  const nameBytes = Array.from(sampleName, c => c.charCodeAt(0));

  const { sysx, seen } = lumaSampleMessage(nameBytes, bId ? bId.value : 0, toSlot, data, numSamples);
  if (numSamples > seen + 1) console.warn(`Sample is ${numSamples} bytes; the slot holds ${seen}`);
  const warn = lumaHatWarning(toSlot, seen);
  if (warn) console.warn(warn);

  console.log(`Writing ${sysx.length} to MIDI OUT (Luma-1 will see ${seen} bytes)`);
  if (midiOut) midiOut.send(sysx);
  return { seen, warning: warn };
}

function writeSampleToDeviceSlotBank(slotId, bankId) {
  if (bank[slotId].sampleData == null) return;

  const fromBank = bank[slotId];
  const kMaxChars = 24;
  let sName = (fromBank.name || "untitled").slice(0, kMaxChars);
  console.log(`writing ${sName.length} chars to slot ${slotId} in bank ${bankId}`);
  const nameBytes = Array.from(sName, c => c.charCodeAt(0));

  if (!fromBank.sampleLength) return null;
  const { sysx, seen } = lumaSampleMessage(nameBytes, bankId, slotId, fromBank.sampleData, fromBank.sampleLength);
  if (midiOut) midiOut.send(sysx);
  return lumaHatWarning(slotId, seen);
}

function writeBankToDevice() {
  const bankId = de("bankId2").value;

  var buf = new Uint8Array(32);
  buf[0] = CMD_UTIL;
  buf[25] = bankId;
  buf[26] = SX_VOICE_BANK_NAME;
  const kMaxChars = 24;
  const bnInput = de("bank_name");
  let bName = (bnInput ? bnInput.value : "Untitled").slice(0, kMaxChars);
  for (let i = 0; i < bName.length; i++)
    buf[i + 1] = bName.charAt(i).charCodeAt();

  sendSysexToLuma(buf);
  if (midiOut && typeof autosaveMarkClean === "function") autosaveMarkClean("bank"); // it's on the Luma now

  const write_order = [
    DRUM_CONGA, DRUM_TOM, DRUM_SNARE, DRUM_BASS, DRUM_HIHAT,
    DRUM_COWBELL, DRUM_CLAPS, DRUM_CLAVE, DRUM_TAMB, DRUM_CABASA,
  ];
  const warnings = [];
  for (let idx = 0; idx < write_order.length; idx++) {
    var slotId = write_order[idx];
    console.log(`writing slot ${slotId} in bank ${bankId}`);
    const w = writeSampleToDeviceSlotBank(slotId, bankId);
    if (w) warnings.push(w);
  }
  warnings.forEach(w => console.warn(w));
  if (warnings.length && typeof window !== "undefined" && !window.__lumaNoAlerts) alert(warnings.join("\n\n"));
  return warnings;
}

function readBankfromDevice() {
  if (typeof audio_init === 'function') audio_init();

  reading_banks = true;
  reading_banks_id = document.getElementById("bankId2").value;
  reading_banks_current_slot = 0;

  var buf = new Uint8Array(32);
  buf[0] = CMD_UTIL | CMD_REQUEST;
  buf[25] = reading_banks_id;
  buf[26] = SX_VOICE_BANK_NAME;
  sendSysexToLuma(buf);

  readNextSampleInBank();
}

function readNextSampleInBank() {
  var buf = new Uint8Array(32);
  buf[0] = CMD_SAMPLE | 0x08;
  buf[25] = reading_banks_id;
  buf[26] = reading_banks_current_slot;
  sendSysexToLuma(buf);
}

function readSampleFromDevice() {
  if (typeof audio_init === 'function') audio_init();

  const slotEl = de(current_mode === "luma1" ? "slotId" : "slotId_mu");
  const bankEl = de("bankId");
  if (!slotEl || !bankEl) return;

  var slotId = slotEl.value;
  var bankId = bankEl.value;
  console.log(`Requesting sample: mode=${current_mode}, bank=${bankId}, slot=${slotId}`);

  var buf = new Uint8Array(32);
  buf[0] = CMD_SAMPLE | 0x08;
  buf[25] = bankId;
  buf[26] = slotId;

  sendSysexToLuma(buf);
}

// ─── Pattern RAM banks ──────────────────────────────────────────────────────────────────────
// Bank 255 = the Luma-1's active pattern RAM; 00–99 = /RAMBANKS/NN/ on its SD card.
// Luma-1 firmware (joebritt/luma1 LM_MIDI.ino sysex_ram_store → LM_SDCard.ino store_ram_bank):
// for an SD bank it deletes the files in /RAMBANKS/NN/ and then opens the header's name field as
// the FULL file path. An empty name writes nothing (the bank ends up empty), so the name must be
// "/RAMBANKS/NN/NAME.BIN"; the field holds 23 characters, which leaves 6 for NAME.
// Firmware 0.951: a name with no "/" is stored as /RAMBANKS/NN/<name> (characters FAT can't hold
// become "_"), so the name can have 19 characters plus ".BIN". A name with "/" is still a full path.
const RAM_NAME_CHARS = 6;
const RAM_LONG_NAME_CHARS = 19;            // 23 - ".BIN"
const RAM_LONG_NAMES_FIRMWARE = 0.951;
let ramRequest = null;    // {bank, timer} while a read is waiting for the Luma-1's reply

// The Luma-1's firmware as a number (0.951), or null before it has said (name utility type 0x02: "v0.951")
function lumaFirmwareNumber() {
  const m = String(typeof luma_firmware_version === "string" ? luma_firmware_version : "").match(/(\d+)\.(\d+)/);
  return m ? parseFloat(`${m[1]}.${m[2]}`) : null;
}
// true / false, or null when the version isn't known yet
function lumaFirmwareAtLeast(min) {
  const v = lumaFirmwareNumber();
  return v === null ? null : v >= min;
}
// Long pattern bank names only once the Luma-1 has said it has 0.951: the full-path form works on every version
function ramLongNames() { return lumaFirmwareAtLeast(RAM_LONG_NAMES_FIRMWARE) === true; }
function ramNameChars() { return ramLongNames() ? RAM_LONG_NAME_CHARS : RAM_NAME_CHARS; }

function ramBankLabel(bank) {
  return bank === 255 ? "the active pattern RAM" : `pattern bank ${String(bank).padStart(2, "0")}`;
}
function ramStatus(msg, isErr) {
  if (typeof seqShowStatus === "function") seqShowStatus(msg, isErr);
  console.log(msg);
}
// The Name field (SD file name) shows only while an SD bank (00–99) is the target; it takes as many
// characters as the Luma-1's firmware stores
function ramUpdateNameField() {
  const f = de("ram_bank_name_field");
  if (f) f.style.display = ramSelectedBank() === 255 ? "none" : "";
  const el = de("ram_bank_name");
  if (el) {
    el.maxLength = ramNameChars();
    el.style.width = ramLongNames() ? "16em" : "";
    if (el.value.length > el.maxLength) el.value = ramCleanStem(el.value);
  }
}
function ramSelectedBank() {
  const rbId = de("ram_bankId");
  return rbId ? +rbId.value : 255;
}
// A name made safe for the SD card: upper case A–Z 0–9 _ - (and spaces, with long names), without .BIN
function ramCleanStem(name) {
  const allowed = ramLongNames() ? /[^A-Z0-9_ -]/g : /[^A-Z0-9_-]/g;
  return String(name || "").toUpperCase().replace(/\.BIN$/, "").replace(allowed, "").trim().slice(0, ramNameChars()).trim();
}
// The name typed in the Pattern Editor, made safe for the SD card
function ramFileStem(defaultStem = "PATTRN") {
  const el = de("ram_bank_name");
  return ramCleanStem(el ? el.value : "") || defaultStem;
}
function ramSetNameField(name) {
  const el = de("ram_bank_name");
  if (!el || !name) return;
  el.value = ramCleanStem(name);
}
// The name / path that goes into the 24-byte header field (C string, 23 characters + NUL)
function ramHeaderName(bank) {
  const stem = ramFileStem();
  if (bank === 255) return stem;
  return ramLongNames() ? `${stem}.BIN` : `/RAMBANKS/${String(bank).padStart(2, "0")}/${stem}.BIN`;
}

function readRAMfromDevice() {
  if (typeof audio_init === 'function') audio_init();
  if (!midiOut) { ramStatus("No MIDI device selected — pick the Luma-1 under MIDI Device", true); return; }

  const bank = ramSelectedBank();
  var buf = new Uint8Array(32);
  buf[0] = CMD_RAM_BANK | CMD_REQUEST;
  buf[25] = bank;

  if (ramRequest) clearTimeout(ramRequest.timer);
  ramRequest = { bank, timer: setTimeout(() => {
    ramRequest = null;
    ramStatus(`No reply from the Luma-1 for ${ramBankLabel(bank)}` + (bank === 255 ? "" : " — is that bank empty on its SD card?"), true);
  }, 5000) };
  sendSysexToLuma(buf);
  ramStatus(`Reading ${ramBankLabel(bank)} from the Luma-1…`);
}

function writeRAMToDevice() {
  if (typeof audio_init === 'function') audio_init();

  if (!ram_dump) { ramStatus("No pattern RAM loaded", true); return; }
  if (!midiOut) { ramStatus("No MIDI device selected — pick the Luma-1 under MIDI Device", true); return; }

  const bank = ramSelectedBank();
  const name = ramHeaderName(bank);
  if (bank !== 255 && typeof window !== "undefined" && !window.__lumaNoConfirm &&
      !confirm(`Write these patterns to ${ramBankLabel(bank)} on the Luma-1's SD card as ${name.split("/").pop()}?\n\n` +
               `The file that is in that bank now is deleted first.`)) return;
  if (typeof seqCommitEdits === 'function' && !seqCommitEdits()) return;

  var buf = new Uint8Array(32 + ram_dump.length);
  buf[0] = CMD_RAM_BANK;
  for (let i = 0; i < name.length && i < 23; i++) buf[i + 1] = name.charCodeAt(i);
  buf[25] = bank;

  for (let i = 0; i < ram_dump.length; i++) {
    buf[i + 32] = ram_dump[i];
  }

  sendSysexToLuma(buf);
  ramStatus(bank === 255
    ? "Patterns sent to the Luma-1's active RAM — its sequencer restarts with them"
    : `Patterns sent to ${ramBankLabel(bank)} on the SD card as ${name.split("/").pop()} — load it on the Luma-1 with MENU 02`);
  if (midiOut && typeof autosaveMarkClean === "function") autosaveMarkClean("ram"); // it's on the Luma now
  return true; // sent (the Librarian's Luma-1 place updates its list)
}

function formatMidiLogString(event) {
  if (event.data[0] == 0xf0 && !settings_midi_monitor_show_sysex) return "";

  const date = new Date();
  const dateString =
    date.getUTCHours() +
    ":" +
    date.getMinutes() +
    ":" +
    date.getSeconds() +
    "." +
    Number.padLeft(date.getMilliseconds(), 3);

  let str = `${dateString} [${event.data.length} bytes]: `;
  for (const character of event.data) {
    str += `${character.toString(16)} `;
  }

  str += "  ";
  const d = event.data;
  var midi_cmd = d[0] & 0xf0;
  if (midi_cmd == 0x90)
    str += "Note ON  " + noteNumberToString(d[1]) + " vel=" + d[2];
  else if (midi_cmd == 0x80)
    str += "Note OFF " + noteNumberToString(d[1]) + " vel=" + d[2];
  else if (midi_cmd == 0xb0)
    str += "CC controller=" + CCtoName(d[1]) + " value=" + d[2];
  else if (midi_cmd == 0xe0) str += "Pitch bend ";
  else if (d[0] == 0xfa) str += "Start";
  else if (d[0] == 0xfb) str += "Continue";
  else if (d[0] == 0xfc) str += "Stop";
  else if (d[0] == 0xf2) str += "Song Position " + ((d[2] << 7) | d[1]);

  return str;
}

function noteNumberToString(note) {
  const note_names = [
    " C", "C#", " D", "D#", " E", " F", "F#", " G", "G#", " A", "A#", " B",
  ];
  var octave = note / 12;
  var note_in_octave = note % 12;
  let str = note_names[note_in_octave];
  str += (octave + 1).toFixed(0);
  return str;
}

function CCtoName(num) {
  switch (num) {
    case 0: return "sound bank MSB";
    case 1: return "mod wheel";
    case 7: return "volume level";
    case 10: return "panoramic";
    case 11: return "expression";
    case 32: return "sound bank LSB";
    case 64: return "sustain pedal";
  }
  return num;
}

