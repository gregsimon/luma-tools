# Testing Luma Tools

This project uses [Playwright](https://playwright.dev/) for End-to-End (E2E) testing. These tests verify the application by running it in a real browser and simulating user interactions like mode switching, drag-and-drop, and MIDI communication.

The test files are located in `public/tests/e2e/`.

## 1. Installation

Before running the tests for the first time, you need to install the project dependencies and the Playwright browser binaries.

### Prerequisites
- [Node.js](https://nodejs.org/) (v16 or higher recommended)

### Step-by-Step Setup
1. **Install Node dependencies:**
   ```bash
   npm install
   ```

2. **Install Playwright browsers:**
   This command downloads the specific browser versions required for testing (Chromium).
   ```bash
   npx playwright install --with-deps chromium
   ```

## 2. Running Tests

You can run the tests in different modes depending on whether you are debugging or running them in a CI environment.

### Run All Tests (Headless)
This is the fastest way to run all tests. It runs in the background without opening a browser window.
```bash
npm run test:e2e
```

### Run with UI Mode (Recommended for Debugging)
Playwright includes a powerful UI mode that lets you see the tests running in real-time, inspect the DOM at every step, and see console logs.
```bash
npx playwright test --ui
```

### Run a Specific Test File
If you only want to run one set of tests (e.g., the MIDI tests):
```bash
npx playwright test public/tests/e2e/midi_read.spec.ts
```

### View Test Report
If a test fails in headless mode, Playwright generates a detailed HTML report.
```bash
npx playwright show-report
```

## 3. Test Suite Overview (Located in `public/tests/e2e/`)
- `smoke.spec.ts`: Basic page load and mode switching.
- `drag_drop.spec.ts`: Moving waveforms between the editor and bank slots.
- `midi_read.spec.ts`: Mocking MIDI hardware to test sample loading.
- `seq_tempo.spec.ts`: Pattern Editor playback is scheduled on the audio clock; moving the BPM slider while playing changes the step length from the next step (125 ms at 120 BPM → 62.5 ms at 240).
- `zip_ram.spec.ts`: bank ZIPs with pattern RAM: an 8 KB pattern RAM .bin next to BANKNAME.TXT (also inside a macOS-zipped folder, with __MACOSX clutter) loads into the Pattern Editor with the samples; a ZIP without one leaves the patterns alone; Export Bank as Zip writes the RAM next to BANKNAME.TXT (unless "+ patterns" is unticked) and it imports back.
- `ram_bank.spec.ts`: Pattern Editor Read/Write RAM with a chosen pattern bank: SD banks get the full `/RAMBANKS/NN/NAME.BIN` path the firmware opens (never an empty one), ACTIVE gets bank 255, a read requests the chosen bank and shows the bank and file name from the reply.
- `sample_sysex.spec.ts`: sample SysEx as the Luma-1 firmware receives it (a port of its receiver): no sample reaches it above 32768 bytes (that hangs it), no message ends on a multiple of 7 bytes (it would never end), every 1 KB size from 2 KB to 32 KB arrives intact, TOM/CONGA are trimmed to 16 KB, and a hi-hat that isn't a 4/8/32 KB loop gets a warning.
- `merge_integration.spec.ts`: where the drive-browser features meet the hardware fixes: hi-hat previews loop the Luma-1 size class, Drum Synth hi-hat loops are 4k/8k/32k, Autopilot never makes a tom/conga or level clash, Save Bank's zip with or without patterns, and a refused edit leaves no Undo step.
- `pattern_format.spec.ts`: Pattern Editor RAM format as the Luma-1 ROM (v1.31) reads it: 2-byte rests, hi-hat codes (soft 1, loud 2, open 3), 3-byte events, chain links from byte 1, the pattern-memory limit in Write to Slot, the factory bank's pattern lengths, tom/conga pitch and level clashes being refused, exact reloading of dense rows, and the warning for patterns the grid can't show.
- `midi_monitor.spec.ts`: Simulating MIDI input and verifying the monitor log and filters.
- `editor_ui.spec.ts`: Selection handles, text input, and sample manipulation (Reverse/Select All).
- `file_upload.spec.ts`: Dragging and dropping .wav and .bin files from your computer.
- `audio_processing.spec.ts`: Integrity tests for audio manipulation (Reverse round-trip).
- `clip_test.spec.ts`: Selecting a subset of a sample and dragging the clipped result to a slot.
- `export_zip.spec.ts`: Validating the bank export process and ZIP content.
- `file_drop_zones.spec.ts`: Testing the smart insertion/appending/replacement logic when dropping files.
- `claude_link.spec.ts`: the Claude link: the real luma-beats MCP server (mcp/luma-beats, over stdio) and the page's Claude button: status, writing patterns into the next empty slot and reading them back (ratchets, nudges, shuffle), Undo, refusals that change nothing (occupied slot without overwrite, tom high+low on one tick, bad hits), chains, play/stop, Drum Synth sounds into kit slots (TOM cut to 16 KB), a second tab taking the link, and only LumaTools origins being let in. Needs `npm install` in mcp/luma-beats.
- `free_samples.spec.ts`: free samples through the luma-beats server, against a stand-in Freesound API (no network or key): find_samples' license and length filters, the missing-key message and the key file, load_sample into a slot (decoded to mono 24 kHz, leading silence trimmed, credited) and into the Sample Editor, edits (pitch, length, reverse, distortion, filters, bad values refused), license warnings, credits that follow the sound (and go when it's replaced), CREDITS.txt in bank zips.
- `local_samples.spec.ts`: the user's own sample folders through the luma-beats server (folders set with LUMA_BEATS_SAMPLE_FOLDERS): counts and subfolders, search with old library abbreviations (BD, SNR, HHCL, XSTICK, CYM), a copied sound listed once, length and folder filters, loading a file into a slot credited to its library, and refusing files outside the folders.
- `midi_sync.spec.ts`: the Pattern Editor's Sync menu (Internal sync or a MIDI input, remembered; an unplugged one stays listed), MIDI clock setting the step timing and the BPM shown (100 and 150 BPM), Start / Stop / Continue / Song Position, Play waiting for the clock and joining it in step, and Internal sync ignoring MIDI. Uses a mock Web MIDI input.
- `bank_list.spec.ts`: the Luma-1 Banks window against a fake Luma-1 answering like firmware 0.948: both bank lists asked for one after the other, names, the loaded voice bank, empty banks hidden or shown, Load and Select sending CC 0 + Program Change on the chosen (remembered) channel, Read using the existing bank reads, the warnings for old firmware and no reply, and firmware 0.949's header fields: MENU 79 off shown with Turn On (parameter 0x0A set and read back), Load refused while it is off, and the Luma-1's MIDI channel used (0.948: read with parameter 0x01). The Librarian's **Luma-1** place: the same lists in its browser, Load, Write into an empty pattern bank (SysEx sent and the list updated), the panel kept when going elsewhere and Back, and no Luma-1 place in Luma-Mu mode. **Rename** (name utility set `05`): voice banks on 0.948 (type 0, cut to 23 characters, the list read again and showing the new name); pattern banks off before 0.951, and on 0.951 type 1 with the extension kept and `:` `/` made `_` and trailing `. ` dropped as the firmware does; Load's message on 0.951. Pattern bank names: 6 characters as the full path on old firmware, 19 + `.BIN` as a bare name on 0.951, and a name read from the Luma-1 coming into the field whole.
- `lumamu_picorom_usbboot.spec.ts`: the Luma-Mu Advanced tab's PicoROM FW Update Mode button (`mu/advanced.html`), with its note on which firmware it works from: a warning dialog first (Cancel sends nothing), then, as `picorom usb-boot` (v1.7) does, the serial greeting and the Bootsel packet F9 00, against a mock Web Serial PicoROM.
- `lumamu_tabs.spec.ts`: Luma-Mu mode's tabs: MIDI Editor and Advanced come last (after the Librarian) and aren't in Luma-1 mode; the Sample Editor no longer has FW Update Mode; Advanced links to the Luma-mu firmware on GitHub and explains leaving the DAC firmware with the voice-knob sequence at power-on; each page loads when its tab first opens and its frame takes the page's height; the MIDI Editor shows the PicoROM MIDI firmware editor (Samples, Bass, Drums) without its own title, under a note that it needs a PicoROM with the MIDI firmware (its link opens Advanced); switching to Luma-1 leaves the tab.
