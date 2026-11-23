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

