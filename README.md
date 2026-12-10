# Luma-Tools
## For the Luma-1 Drum Computer and Luma-mu Eurorack module

**luma-tools** is a web application that can be used as a companion to the [Luma-1 Drum computer](https://github.com/joebritt/luma1) and the **Luma-mu** Eurorack module. It enables:
- drag and drop sample conversion and loading
- sample bank assembling, loading, importing, exporting
- pattern (rhythm) editing for the Luma-1, including LM-1 shuffle, micro-timing and ratchets
- support for Luma-1 (via MIDI) and Luma-mu (via PicoROM/ROM export)

Releases are hosted at **[https://luma.tools](https://luma.tools/)** and do not require any installation.

## Device Modes
Luma-tools supports two different hardware devices. You can switch between them using the **Mode** dropdown at the top of the application. The choice is remembered between visits.

| | Luma-1 | Luma-mu |
|---|---|---|
| Tabs | Sample Editor, Pattern Editor, MIDI Monitor, Librarian, Firmware | Sample Editor, Librarian, MIDI Editor, Advanced |
| Voice slots | 10 (BASS … RIMSHOT) | 8 (SLOT 0 … SLOT 7), 16 KB each |
| Connection | WebMIDI | PicoROM over Web Serial, or ROM file export |

### Luma-1 Mode
- **Slots:** 10 voice slots (BASS, SNARE, HIHAT, CLAPS, CABASA, TAMB, TOM, CONGA, COWBELL, RIMSHOT).
- **Connectivity:** Uses WebMIDI to read and write individual samples or complete banks directly to the hardware, and to read and write patterns.
- **Sample Editor:** naming samples and banks, bank management, loop playback, zero-crossing snap, sliding the selection (Alt/Option- or Cmd/Ctrl-drag), Duplicate to Fill, and **Luma-Sim** preview (see below).
- **Loading a sound:** Load Sample asks **Load as** Replace (in place of what's in the editor) or **Add** (after it, as a chop of its own, at the editor's sample rate; Auto Chop turns on and the chops already there stay as they were). The Librarian has an **Add as Chop** button next to Load Sample. Dropping a file: the left quarter inserts it at the beginning, the right quarter appends it, and in the middle the top half replaces and the bottom half adds it as a chop. **Several files at once** (Choose File, Cmd/Ctrl- or Shift-click in the dialog's Google Drive browser, Browse all of Drive, or a drop) load as chops, one each, in the order picked: Add puts them after what's there; Replace (or an empty editor) puts them in its place. Dropping several files: the top half replaces, the bottom half adds.
- **Auto Chop:** finds the separate sounds in a multisample; click one to select it, drag it to a slot to copy it there, or **drag it along the waveform to move it**: the others close up behind it and make room where it's dropped (a white marker shows where). Double-click splits or joins, and the keys over the waveform are shown there. Turning Auto Chop off selects the whole sound again.
- **Pattern Editor:** see [Pattern Editor (Luma-1)](#pattern-editor-luma-1).

### Luma-mu Mode
In Luma-mu mode the Sample Editor tab hosts a dedicated Luma-mu editor (`public/luma1/mu/`). It keeps each sound's original audio and renders it for the module only when you add it to a slot, so edits and pitch changes never pile up conversion losses.

- **Slots:** 8 voice slots (SLOT 0 to SLOT 7), 16,384 bytes each, prepared for the module's measured playback rate of about 12,908 Hz at noon (see Help in the editor for the calibration notes).
- **Opening sounds:** drop or open WAV, AIFF, FLAC, MP3, single-sound `.bin` files (up to 16 KB), complete ROMs (128 KB, or either half of a 256 KB image), bank ZIPs, and `.luma.zip` projects.
- **Editing:** select, zoom, Crop, Normalize, Reverse, Delete or Silence the selection, **Stretch to 16k** (pitches the selection so it fills a slot), **Duplicate to fill**, and Undo (12 steps, including slot changes and clearing).
- **Pitch:** "Pitch at noon" (±24 semitones) for the editor selection, and per-slot pitch that you preview and then apply. Pitch is always rendered from the original audio.
- **Low-pass gate:** shapes a selection into a percussive hit (Decay, Damping); **Make hit** applies the fade and crops in one step.
- **Filling slots:** drag the highlighted selection down onto any slot card, or choose a slot and click **Add to slot**. Ctrl-drag picks the selection up from anywhere in the waveform. Click a slot (or press 1–8) to audition it; **Edit** on a slot opens it in the editor.
- **Luma Preview:** an approximate listening model of the module's pitch knob and conversion.
- **Saving:** **Export ROM** (bank name becomes the file name), **Export bank ZIP** (per-slot `.bin` + `.wav`), **Save project** (`.luma.zip` with original audio, edits, selections and slot pitches), **Export selection** as WAV.
- **PicoROM:** **Program PicoROM** and **Read PicoROM** (the read goes through the normal import, including the 256 KB half chooser).
- **Librarian:** in Luma-mu mode the Librarian opens Drive files in the Luma-mu editor and saves its selection (`.bin` + `.wav`) and bank ZIP.
- **MIDI Editor tab:** the editor for the **PicoROM MIDI firmware**, which turns the Luma-mu into a USB MIDI sound module: the 8 sample players (channels 1–8), the bass synth (channel 9) and the drum synths (channels 10–16), presets and the user library, the front-panel link and the CPU meter. It talks to the module over Web MIDI (the "Luma-mu MIDI" port) with CCs and Program Change only. It needs a PicoROM running the MIDI firmware: with an EPROM, the original PicoROM firmware or the DAC firmware the Luma-mu has no MIDI port, as the tab says above the editor. It is `public/luma1/mu/midi/`, copied from the firmware project's `web/` folder: when updating it, keep the three Luma Tools lines at the end of its `<head>`.
- **Advanced tab:** links to the Luma-mu firmware files on GitHub (https://github.com/Deftaudio/Luma/tree/main/Luma-mu). **PicoROM FW Update Mode** restarts the PicoROM as the RPI-RP2 drive, to copy another firmware (`.uf2`) onto it. It works from the original PicoROM firmware and the PicoROM MIDI firmware, which both have the PicoROM serial port. The PicoROM DAC firmware is a USB audio device with no serial port: to leave it, unplug the PicoROM's USB, set the voice knob to 0, power on the rack and within 3 seconds turn the knob 0 → 7 → 0 → 7 → 5 (both LEDs light), then plug USB in. DAC firmware from before this gesture needs the **USB** and **GND** pads jumpered while powering on.

Banks prepared in earlier versions at 24 kHz will play at a different pitch and speed on the module than banks prepared by this editor; old bank ZIPs still import.

## Pattern Editor (Luma-1)
Edits the Luma-1 (LM-1) pattern RAM: 100 patterns and 8 chains, as read from the device, loaded from a `.bin`/`.syx` RAM image, or dropped onto the grid.

- **Default bank:** when nothing has been read from the Luma-1 or loaded from a file, the editor opens the bundled bank "Pseudo-Factory Patts" (`public/luma1/data/default_ram.js`, the 8 KB RAM image in base64). The name beside **Read Patterns from Luma-1** shows where the current patterns came from.
- **Grid:** 12 voices × up to 32 steps. Click a step to cycle off → soft → loud (hi-hat also has open). Steps react on mouse press: **hold and drag along a row to paint**. Shift-click (or Shift-drag) clears.
- **Pattern length:** 1–32 steps (16 = 1 bar, 32 = 2 bars). Steps past the length are greyed out and are not played or written. Patterns longer than 32 steps load with a warning, and the editor asks before writing a shortened copy back.
- **Shuffle (LM-1 ADJ SHFL):** a menu per instrument with the LM-1 settings — 50% (straight), and 54%, 58%, 62%, 66%, 70% at AUTO CORR **16** (every second 1/16 note is late) or **8** (every second 1/8 note is late). See the LM-1 manual, "AUTO-CORRECT → Shuffle Settings".
- **Micro offsets:** hover a hit and use the **‹ ›** handles or **←/→** to move it up to ±5 ticks (1 tick = 1/12 of a step) early or late; double-click a handle to put it back on the grid. Alt-click nudges late.
- **Ratchets:** hover a hit and press **↑/↓**, or right-click it, to repeat it x2, x3, x4, x6 or x12 within its step (the Luma-1's 12 ticks per step allow only counts that divide 12). The burst starts where the hit plays, so it follows shuffle and offsets.
- **QUANTIZE:** LM-1 AUTO-CORRECT without shuffle — moves every hit back onto its 1/16 step and sets every shuffle to 50% (ratchets are kept).
- **Playback:** BPM, hi-hat decay, per-voice pitch sliders, keyboard preview (q w e r t y u i o p [ ]), Space to play/stop, chain playback, and an optional **Luma-Sim** rendering with its own pitch knob.
- **Pattern Selection:** click a pattern to load it into the grid (while playing, it is queued for the next loop); the grid's edits stay in their pattern. Hover over one to see its length, size, voices and grid.
- **Chains:** click one of the 8, then **Play** (the grid and Pattern Selection follow each pattern) or **Edit**: drag patterns from Pattern Selection into its links, drag links to move them, click one and press Delete to remove it (up to 99 links; Undo works). Hover over a chain to see its patterns in order.
- **Writing:** **Write Grid to Other Pattern** writes the grid into another pattern you then click (Escape cancels): an empty one at once, one with hits after a dialog that shows it and can first copy it to the next empty pattern; Undo puts the patterns back. **Write Patterns to Luma-1** sends it to the Luma-1; **Save Patterns** saves a patterns file: the 8 KB image as it is (so tools that read 8 KB still can), then a magic number (69 69 80 08) and the playback controls it doesn't hold (BPM, HH Decay, Luma-Sim and its knob, each voice's Pitch and Volume). **Load Patterns** sets them again from such a file; a raw 8 KB image (no magic number at 8 KB) loads with the controls at their defaults. Only the 8 KB goes to the Luma-1. **Clear Grid** asks first, then removes every event from the pattern in the editor; it keeps its slot, so saving or writing stores it cleared.
- **Z-80 RAM Usage Info** (closed until opened): the heap end and the bytes free in the 8 KB, and the pattern's Z-80 RAM events (address, bytes, tick, step and offset).

Shuffle, offsets and ratchets are stored the way the Luma-1 stores them — as hit times (12 ticks per 1/16 note). When a pattern is loaded, the editor works out each row's shuffle setting and folds evenly spaced repeats back into ratchets; the timing always comes back exactly, though the label can differ when two settings sound the same.

## Luma-1 hardware notes
How luma.tools talks to the Luma-1, checked against its Z-80 ROM (v1.31) and its Teensy firmware
(github.com/joebritt/luma1, `TeensyCode/Luma1`). Tests that model the hardware are listed in
[testing.md](testing.md).

- **Pattern RAM format.** Every event is 2 bytes, or 3 when it fires voices from both registers; a
  rest is `delta|0x40, 00`. Hi-hat codes are 1 soft, 2 loud, 3 open. Pattern memory is A468–BFFF; the
  heap end may reach C000. A chain's byte 0 is never played: links are bytes 1–99, and a link of 100 or
  more plays pattern 00. Tom high and low (and conga high and low) can't sound on the same tick, nor
  two levels of one voice, so the Pattern Editor refuses edits that would put them there.
- **Patterns files.** Save Patterns writes the 8 KB RAM image, then `69 69 80 08`, a version byte,
  3 zero bytes, the JSON's length (4 bytes, little endian) and the JSON of the playback controls
  (BPM, HH Decay, Luma-Sim, each voice's Pitch and Volume). A plain 8 KB image loads too.
- **Pattern banks on the SD card.** Writing patterns to bank 00–99 sends the full path
  `/RAMBANKS/NN/NAME.BIN` (the firmware uses the name field as the path; an empty one deleted the bank
  and wrote nothing). The Name field appears when an SD bank is chosen. Load a bank on the Luma-1 with
  MENU 02. That leaves 6 characters for the name. **Firmware 0.951** stores a name without a `/` as
  `/RAMBANKS/NN/<name>`, so once the Luma-1 reports 0.951 or later the Name field takes 19 characters
  (spaces too) and `NAME.BIN` is sent on its own. Older or unknown firmware gets the full path, which
  every version accepts. 0.951 also creates a bank's folder when it's missing.
- **Sample sizes.** A sample plays as 2 KB (exactly 2048 bytes), 4, 8 or 32 KB; TOM and CONGA share one
  32 KB chip and hold 16 KB each. Samples are trimmed to their slot when they are put in it.
- **Sample SysEx.** The firmware counts one byte more than it receives, and never finishes a message
  whose stored byte count is a multiple of 7 (the next message is appended to it). luma.tools sends
  each sample so that the Luma-1 ends up with the slot's length; before this, a 32 KB sample hung it.
- **Hi-hat.** The Luma-1 loops the HIHAT through its whole size class, with silence after a shorter
  sample, and opens a decaying envelope over it for each hit. The previews loop the same way; a hi-hat
  that isn't exactly 4, 8 or 32 KB gets a warning when it is written, and Drum Synth hi-hat loops are
  4k, 8k or 32k.
- **Bank zips** can carry the patterns: a patterns file next to `BANKNAME.TXT` loads into the Pattern
  Editor with the samples ("Bank zip with patterns" in Save Bank).
- **Luma-1 Banks** (firmware 0.948 and later). The **Luma-1 Banks…** button (Voice Bank row; in the Pattern Editor, the
  last entry of the Pattern Bank menu), and **Luma-1** in the Librarian's sidebar (next to This Computer and Google
  Drive, Luma-1 mode only) list the voice banks and pattern banks on the SD card by name, using the bank-list
  SysEx: request `0E` with the list type (0 voice banks, 1 pattern banks), reply `06` with a 32-byte
  header (count 100, the loaded voice bank) and 100 entries of 32 bytes (bit 0 of byte 0 = in use,
  bytes 1–24 = the name: `BANKNAME.TXT` for a voice bank, the file name for a pattern bank). The two
  lists are asked for one after the other, as the Luma-1 reads about 100 SD folders for each.
  **Read** copies a bank into the Sample Editor or Pattern Editor; **Load** and **Select on Luma-1**
  remote-control the Luma-1 with Bank Select MSB (CC 0) and Program Change 0–99 on the chosen MIDI
  channel: CC 0 = 0 selects a pattern (at the end of the current one while playing; not while CHAIN is
  on or recording), 1 loads a voice bank, 2 loads a pattern bank (not while recording or in the menu;
  the Z-80 restarts; before firmware 0.951 not while playing either, 0.951 stops playback first). The Luma-1 acts on them only with MENU 79 "MIDI Prog Change" set to 01, and
  the Luma-1's own voice-bank loads now send CC 0 = 1 + Program Change too.
  Firmware 0.949 also reports MENU 79 and its MIDI channel in the list reply (header bytes 4 and 5,
  valid when byte 6 is 1): the window then shows whether Program Change receive is on, offers
  **Turn On** (SysEx parameter `0x0A` set to 1, read back), refuses Load and Select while it is off,
  and sends on the Luma-1's channel. With 0.948 the channel is read with parameter `0x01`.
  **Rename** renames a bank in place on the SD card with the name utility SysEx (`05`, no reply: name in
  bytes 1–24, bank in 25, type in 26), then reads the list again to show what the Luma-1 stored. Voice
  banks (type 0, `BANKNAME.TXT`) work on any firmware with bank lists, up to 23 characters. Pattern banks
  (type 1) need **firmware 0.951**, which renames the bank's file: the name keeps its extension (`.BIN`),
  and characters FAT can't hold become `_`, as the firmware does. Earlier firmware ignores it, so the
  button is off until the Luma-1 reports 0.951.
  In the Librarian each bank also has **Write**: the Sample Editor's bank (with the Sample Editor's
  Write Bank code) or the Pattern Editor's patterns (as `/RAMBANKS/NN/NAME.BIN`, the Pattern Editor's
  Write) go into that bank on the SD card; **Show empty banks** to write to a new one. The list shows the
  written bank at once, and the Librarian's ⟳ reads both lists again.

## Luma-Sim
Luma-Sim previews samples through a model of the playback hardware (µ-law conversion and a 555-timer sample clock with drift and jitter). The pitch knob is relative to noon (49% = the sample's own pitch). It is available in the Luma-1 Sample Editor and, separately, in the Pattern Editor.

## How to use
Luma tools uses [WebMIDI](https://developer.mozilla.org/en-US/docs/Web/API/Web_MIDI_API) (for Luma-1) and Web Serial (for PicoROM/Luma-mu), so it requires a Chromium-based browser such as Chrome or Edge. Safari supports neither API.

1. **For Luma-1:** Plug your Luma-1 into the USB port or connect via a MIDI interface.
2. **For Luma-mu:** Connect your PicoROM-equipped module via USB.
3. In Chrome navigate to **[https://luma.tools](https://luma.tools/)**
4. Click **"Allow"** in the popup asking for permissions.
5. Select the correct **Mode** (Luma-1 or Luma-Mu) at the top.
6. For Luma-1, select your *Luma-1* from the **MIDI Device** picker.

Now you can drag samples in from the desktop (WAV, AIFF, FLAC, MP3, PCM) into the editing area. Select a slot and use the device-specific controls to send to your hardware.

## How it works
The project is a client-side-only web application. It uses **WebMIDI** to communicate with the Luma-1 hardware, **Web Serial** to communicate with PicoROM/Luma-mu devices, and **WebAudio** for processing and playback. It is currently hosted on Firebase, but can be hosted anywhere since there are no server-side dependencies.

- `public/luma1/` — the app shell, Luma-1 Sample Editor (`luma_core.js`, `luma_audio.js`, `luma_waveform.js`, `luma_files.js`), MIDI (`luma_midi.js`, Luma-1 Banks `luma_banklist.js`), Pattern Editor (`luma_sequencer.js`), Librarian, Firmware.
- `public/luma1/mu/` — the Luma-mu editor (its own page, shown in an iframe in Luma-mu mode). The shell and Librarian talk to it with `postMessage` (`mu/js/luma_embed.js` ↔ `lumaMuBridge()` in `luma_core.js`).
- `public/luma1/data/` — tooltips (`tooltips.en.js`), the default pattern bank (`default_ram.js`) and the firmware list. Data the app needs is shipped as scripts rather than fetched, so it also works when opened from disk.

Luma Tools also supports integration with your Google Drive account to use that
storage as personal librarian for your samples and banks. This is optional and requires
you have a Google account and log in accordingly.

You can open `public/luma1/index.html` straight from disk in Chrome. Google Drive login needs a web server (OAuth does not accept `file://` pages); everything else works. Or serve the `public` folder with any static web server and open `/luma1/`, for example:
```bash
npx http-server public -p 8080
```
The footer's deploy date comes from `deploy_date.txt`, which `scripts/pre_deploy.py` writes on Firebase deploy; locally it reads "local build (not deployed)".

## Making beats with an AI assistant (MCP)
LumaTools can be driven by an AI assistant through the **luma-beats** MCP server in
[mcp/luma-beats](mcp/luma-beats/README.md): ask for a beat in any style and it writes the patterns and chains,
makes drum sounds with the Drum Synth and plays them. Turn on the **MCP** button in the top bar to link the page.

Users install the server once, in one of two ways (the setup page is `public/luma1/mcp/`, **Make beats with AI** in
the footer):
- **Claude desktop app:** the extension `public/luma1/mcp/luma-beats.mcpb` (built by `mcp/luma-beats/build_mcpb.sh`;
  no Node.js needed).
- **Claude Code and other AI apps:** the npm package [`luma-beats-mcp`](https://www.npmjs.com/package/luma-beats-mcp)
  (Node.js 18+), e.g. `claude mcp add --scope user luma-beats -- npx -y luma-beats-mcp@latest`, or
  `npm install -g luma-beats-mcp`.

Releasing a new version (npm and the extension): see [mcp/luma-beats/README.md](mcp/luma-beats/README.md#releasing).

## Testing
This project has an automated End-to-End test suite using Playwright. See [testing.md](testing.md) for details on how to install and run the tests.

## FAQ
- **Will it run in Safari?** No, as Safari does not support WebMIDI or Web Serial APIs.
- **Will it run offline?** It was designed to do this and will support this mode in an upcoming release!

## Roadmap
- Offline support (either via Service Worker or Electron)
- ... ? email suggestions to [gregsimon@gmail.com](mailto:gregsimon@gmail.com)
