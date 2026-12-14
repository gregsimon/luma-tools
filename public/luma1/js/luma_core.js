"Copyright 2023-2026 Greg Simon";

// globals
const classAudioContext = window.AudioContext || window.webkitAudioContext;
let actx; // AudioContext
let playingSound = null; // Currently playing AudioBufferSourceNode
let playbackStartTime = 0; // actx.currentTime when playback started
let animationFrameId = null; // ID for requestAnimationFrame
let editorSampleData = null; // Uint8Array in uLaw format (active sample)
let isImporting = false;
let editorSampleLength = 0; // number of samples
let midiAccess = null;
let midiOut = null;
let midiIn = null;
let fileReader;
let editor_in_point = 0;
let editor_out_point = 0;
let editorZoomLevel = 1.0;
let editorViewStart = 0;
let snapToZeroCrossing = false;
let editorMouseX = -1; // Current mouse X on editor canvas, -1 if not over canvas
let sampleRate = 12000; // Hz
let sampleName = "untitled";
let shiftDown = false;
let binaryFileOriginal = null; // Original raw bytes of loaded sample
let binaryFormat = "ulaw_u8";
let binaryFileRaw = null; // the loaded .bin before binaryFormat is applied, so the format can be changed
let bank = []; // Hold the state of each slot
let bank_name = "Untitled";
let current_mode = "luma1"; // Current device mode: luma1 or lumamu
const drag_gutter_pct = 0.1;
// allow mocking
var luma_firmware_version = window.luma_firmware_version || "";
let luma_serial_number = "";
let throttle_midi_send_ms = 0;
let ram_dump = null;
let ENABLE_LIBRARIAN = true;

// Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyAcdlLcHOK_j68DCQaECjfU9tNeIAAopVA",
  authDomain: "luma-tools.firebaseapp.com",
  projectId: "luma-tools",
  storageBucket: "luma-tools.firebasestorage.app",
  messagingSenderId: "225679885224",
  appId: "1:225679885224:web:dff1e269683868fd85939d",
  measurementId: "G-2X4KL02039"
};

// Drag state variables
let isDraggingEndpoint = false;
let draggingWhichEndpoint = null; // "in" or "out"
let isDraggingWaveform = false;
let isDraggingSelection = false;
let dragSelectionStartIn = 0;
let dragSelectionStartOut = 0;
let dragSelectionStartMouseX = 0;
let wasPlayingBeforeDrag = false;
let currentDropZone = null; // null, "start", "center", "end"

// settings lets that are persisted locally on computer
let settings_midiDeviceName = "";
let settings_midi_monitor_show_sysex = false;

const TAB_SAMPLE_EDITOR = 0;
const TAB_PATTERN_EDITOR = 1;
const TAB_MIDI_MONITOR = 2;
const TAB_UTILITIES = 3;
const TAB_LIBRARIAN = 4;
const TAB_FIRMWARE = 5;
const TAB_MU_MIDI = 6;
const TAB_MU_ADVANCED = 7;

// send/receive device command IDs
const CMD_SAMPLE = 0x00;
const CMD_SAMPLE_BANK = 0x01;
const CMD_RAM_BANK = 0x02;
const CMD_PARAM = 0x04;
const CMD_UTIL = 0x05;
const CMD_BANK_LIST = 0x06;   // the SD card's 100 voice or pattern bank names (firmware 0.948+, luma_banklist.js)
const CMD_REQUEST = 0x08;

const SX_VOICE_BANK_NAME = 0x00;
const SX_RAM_BANK_NAME = 0x01;
const SX_TEENSY_VERSION = 0x02;
const SX_SERIAL_NUMBER = 0x03;

// Drum slot IDs
const DRUM_BASS = 0;
const DRUM_SNARE = 1;
const DRUM_HIHAT = 2;
const DRUM_CLAPS = 3;
const DRUM_CABASA = 4;
const DRUM_TAMB = 5;
const DRUM_TOM = 6;
const DRUM_CONGA = 7;
const DRUM_COWBELL = 8;
const DRUM_CLAVE = 9;

// Luma-1 slot names
const luma1_slot_names = [
  "BASS", // 0  [ 1]
  "SNARE", // 1 [ 6 wav]
  "HIHAT", // 2 [ 3 wav]
  "CLAPS", // 3 [ 4 wav]
  "CABASA", // 4 [ 5 wav]
  "TAMB", // 5 [  6 wav]
  "TOM", // 6 [  7 wav ]
  "CONGA", // 7 [8 wav]
  "COWBELL", // 8  []
  "RIMSHOT", // 9 [ ]
];

// Luma-Mu slot names (ordered strange to follow 
// unaddressed ordering of drum bank names)
const lumamu_slot_names = [
  "SLOT 3", // 0 
  "SLOT 2", // 1
  "SLOT 4", // 2
  "SLOT 5", // 3
  "SLOT 7", // 4
  "SLOT 6", // 5
  "SLOT 1", // 6
  "SLOT 0", // 7
];

// Current slot names based on mode
let slot_names = luma1_slot_names;

const slot_waveform_fg = "rgb(214,214,214)";
const slot_waveform_bg = "rgb(41,41,41)";
const editor_waveform_fg = "rgb(214,214,214)";
const editor_waveform_bg = "rgb(41,41,41)";
const drag_handle_color = "rgb(46, 155, 214)";

// State during read banks. We need to chain together a number
// of sample request callbacks.
let reading_banks = false; // are we reading banks?
let reading_banks_id; // 255, 0-99
let reading_banks_current_slot = 0; // what slot to drop the sample in when it arrives

// Used to pad number strings with 0s
Number.padLeft = (nr, len = 2, padChr = `0`) =>
  `${nr < 0 ? `-` : ``}${`${Math.abs(nr)}`.padStart(len, padChr)}`;

function p(s) {
  console.log(s);
}
// A swipe or the Back button shouldn't throw work away. CSS turns off the
// swipe in Chrome; here Back stays in the app, and leaving the page once
// something has changed asks first.
function guardAgainstLeaving() {
  window.history.pushState({ lumaGuard: true }, "");
  window.addEventListener("popstate", () => {
    window.history.pushState({ lumaGuard: true }, "");
    if (typeof showDriveToast === "function") showDriveToast("Back doesn't leave Luma Tools, so nothing is lost. Use the tabs to move around.");
  });
  window.addEventListener("beforeunload", (e) => {
    if (typeof undoIndex !== "undefined" && undoIndex > 0) {
      e.preventDefault();
      e.returnValue = ""; // older browsers
    }
  });
}

function de(id) {
  return document.getElementById(id);
}

// Dragging (a sound to a slot, a file in) near the window's bottom scrolls the page
// down, and near its top, under the tab bar, up: faster the closer to the edge, so
// slots below the window can be reached. The Luma-Mu editor's frame reports its drags
// ({lumaMu:'dragY'}), since they don't reach this page.
const DRAG_SCROLL_ZONE = 80;   // px from the edge where scrolling starts
const DRAG_SCROLL_MAX = 24;    // px a frame at the very edge
let dragScrollY = null, dragScrollSeen = 0, dragScrollFrame = 0;

// y: the pointer, in this window's coordinates
function dragScrollAt(y) {
  dragScrollY = y;
  dragScrollSeen = performance.now();
  if (!dragScrollFrame) dragScrollFrame = requestAnimationFrame(dragScrollStep);
}

function dragScrollStop() {
  dragScrollY = null;
}

function dragScrollStep() {
  dragScrollFrame = 0;
  // dragover keeps coming (every 350 ms or so at the least) while the pointer is still;
  // when it stops, so does the drag
  if (dragScrollY === null || performance.now() - dragScrollSeen > 700) return dragScrollStop();
  const bar = de("top_bar");
  const top = bar ? bar.getBoundingClientRect().bottom : 0, bottom = window.innerHeight;
  let speed = 0;
  if (dragScrollY > bottom - DRAG_SCROLL_ZONE) speed = (dragScrollY - (bottom - DRAG_SCROLL_ZONE)) / DRAG_SCROLL_ZONE;
  else if (dragScrollY < top + DRAG_SCROLL_ZONE) speed = (dragScrollY - (top + DRAG_SCROLL_ZONE)) / DRAG_SCROLL_ZONE;
  if (speed) window.scrollBy(0, Math.round(Math.max(-1, Math.min(1, speed)) * DRAG_SCROLL_MAX));
  dragScrollFrame = requestAnimationFrame(dragScrollStep);
}

document.addEventListener("dragover", (e) => dragScrollAt(e.clientY), true);
document.addEventListener("dragend", dragScrollStop, true);
document.addEventListener("drop", dragScrollStop, true);

// Initialize the application.
function luma1_init() {
  const isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
  if (isSafari) {
    document.body.innerHTML = `
      <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; text-align: center; font-family: 'condensed', -apple-system, BlinkMacSystemFont, sans-serif; background-color: rgb(24,24,24); color: rgb(190,190,190); padding: 20px; box-sizing: border-box;">
        <div style="margin-bottom: 30px; display: flex; flex-direction: column; align-items: center; gap: 20px;">
          <img src="images/lumatools-icon-120x120.png" alt="Luma Tools Icon" style="width: 120px; height: 120px;">
          <img src="images/lumatools_logo.png" alt="Luma Tools Logo" style="max-width: 300px;">
        </div>
        <h1 style="font-weight: normal; letter-spacing: 1px; margin-bottom: 30px; color: white;">BROWSER NOT SUPPORTED</h1>
        <p style="font-size: 18px; line-height: 1.5; margin-bottom: 30px; max-width: 600px;">
          Luma Tools requires Web MIDI support to communicate with your device. 
          Safari does not currently support Web MIDI.
        </p>
        <p style="font-size: 18px; margin-bottom: 40px;">
          Please use a Chromium-based browser instead.
        </p>
        <a href="https://www.google.com/chrome/" target="_blank" style="display: inline-block; background-color: rgb(35, 35, 35); border: 1px solid rgb(60, 60, 60); color: white; padding: 15px 30px; text-decoration: none; border-radius: 8px; font-size: 18px; transition: transform 0.2s, background-color 0.2s;" onmouseover="this.style.backgroundColor='rgb(45,45,45)'; this.style.borderColor='rgb(100,100,100)'; this.style.transform='translateY(-5px)';" onmouseout="this.style.backgroundColor='rgb(35,35,35)'; this.style.borderColor='rgb(60,60,60)'; this.style.transform='translateY(0)';">
          Download Google Chrome
        </a>
      </div>
    `;
    return;
  }

  // Initialize Firebase
  firebase.initializeApp(firebaseConfig);
  const auth = firebase.auth();

  // Set up Auth state listener
  auth.onAuthStateChanged((user) => {
    const loginBtn = document.getElementById("login_button");
    const userInfo = document.getElementById("user_info");
    const userName = document.getElementById("user_name");

    if (user) {
      if (loginBtn) loginBtn.style.display = "none";
      if (userInfo) userInfo.style.display = ENABLE_LIBRARIAN ? "flex" : "none";
      if (userName) userName.textContent = user.displayName || user.email;
      // The Librarian's Drive folders (or "Connect to Google Drive" until there is a token)
      if (typeof updateLibrarianUI === 'function') updateLibrarianUI();

      console.log("User signed in:", user.uid);
    } else {
      if (loginBtn) loginBtn.style.display = ENABLE_LIBRARIAN ? "block" : "none";
      if (userInfo) userInfo.style.display = "none";
      if (userName) userName.textContent = "";
      // This Computer works signed out; Drive asks to connect
      if (typeof updateLibrarianUI === 'function') updateLibrarianUI();
      console.log("User signed out");
    }
  });

  // Specifically hide login UI if librarian is disabled
  if (!ENABLE_LIBRARIAN) {
    const loginBtn = document.getElementById("login_button");
    const userInfo = document.getElementById("user_info");
    if (loginBtn) loginBtn.style.display = "none";
    if (userInfo) userInfo.style.display = "none";
  }

  // Initialize with Luma-1 mode
  current_mode = "luma1";
  slot_names = luma1_slot_names;

  // wire up the slot waveforms
  // Always initialize 10 slots for both modes
  for (let i = 0; i < 10; i++) {
    bank.push({
      id: i,
      name: "untitled",
      sample_rate: 12000,
      original_binary: null,
      sampleData: null,    // Uint8Array in uLaw format
      sampleLength: 0,     // number of samples
    });
    const el = document.getElementById("canvas_slot_" + i);
    el.draggable = true;
    el.ondrop = (ev) => {
      ev.preventDefault();
      console.log(ev);
    };
    el.onmouseup = () => {
      playSlotAudio(i);
    };
    el.ondragover = (ev) => {
      ev.preventDefault();
    };
    el.ondragstart = (ev) => {
      ev.dataTransfer.setData("text/plain", i);
    };
    el.ondrop = (ev) => {
      ev.preventDefault();
      const srcId = ev.dataTransfer.getData("text/plain");
      copyWaveFormBetweenSlots(srcId, i);
    };
  }

  // populate the bank select fields
  const populate_bank_select = (el, top_item_name = "STAGING") => {
    const opt = document.createElement("option");
    opt.value = 255;
    opt.innerHTML = top_item_name;
    el.appendChild(opt);
    for (let i = 0; i <= 99; i++) {
      const opt = document.createElement("option");
      opt.value = i;
      opt.innerHTML = String(i).padStart(2, "0");
      el.appendChild(opt);
    }
  };
  populate_bank_select(document.getElementById("bankId"));
  populate_bank_select(document.getElementById("bankId2"));
  populate_bank_select(document.getElementById("ram_bankId"), "ACTIVE");
  // The Name field is only used for an SD pattern bank (00–99): shown only then, so the row keeps its room
  // "Luma-1 Banks…" at the end of the Pattern Bank menu opens the bank list (luma_banklist.js); before the
  // Name field's listener, which it keeps from seeing the entry
  if (typeof bankListMenuEntry === "function") bankListMenuEntry(document.getElementById("ram_bankId"));
  document.getElementById("ram_bankId")?.addEventListener("change", () => { if (typeof ramUpdateNameField === "function") ramUpdateNameField(); });

  // populate the slot fields for both modes
  const populate_slot_select = (el, mode) => {
    // Clear existing options
    el.innerHTML = '';

    // Get the appropriate slot names and number of slots based on mode
    if (mode === "luma1") {
      for (let i = 0; i < luma1_slot_names.length; i++) {
        const opt = document.createElement("option");
        opt.value = i;
        opt.innerHTML = luma1_slot_names[i];
        el.appendChild(opt);
      }
    } else {
      // Luma-Mu mode: show in numeric order SLOT 0, SLOT 1, ...
      // These indices correspond to the order: 7 (SLOT 0), 6 (SLOT 1), 1 (SLOT 2), 0 (SLOT 3), 2 (SLOT 4), 3 (SLOT 5), 5 (SLOT 6), 4 (SLOT 7)
      const lumamu_picker_order = [7, 6, 1, 0, 2, 3, 5, 4];
      for (let i = 0; i < lumamu_picker_order.length; i++) {
        const slotIdx = lumamu_picker_order[i];
        const opt = document.createElement("option");
        opt.value = slotIdx;
        opt.innerHTML = lumamu_slot_names[slotIdx];
        el.appendChild(opt);
      }
    }
  };

  // Initialize both slot selectors
  populate_slot_select(document.getElementById("slotId"), "luma1");

  // Add event listener for mode change
  document.getElementById("device_mode").addEventListener("change", changeDeviceMode);

  // Add event handlers for sample offset text fields
  document.getElementById("in_point").addEventListener("input", (e) => {
    const value = parseInt(e.target.value) || 0;
    if (editorSampleData) {
      editor_in_point = Math.max(0, Math.min(value, editorSampleLength - 1));
      if (editor_in_point >= editor_out_point) {
        editor_out_point = Math.min(editor_in_point + 1, editorSampleLength - 1);
        document.getElementById("out_point").value = editor_out_point;
      }
      updateStatusBar();
      redrawAllWaveforms();
    }
  });

  document.getElementById("out_point").addEventListener("input", (e) => {
    const value = parseInt(e.target.value) || 0;
    if (editorSampleData) {
      editor_out_point = Math.max(0, Math.min(value, editorSampleLength - 1));
      if (editor_out_point <= editor_in_point) {
        editor_in_point = Math.max(0, editor_out_point - 1);
        document.getElementById("in_point").value = editor_in_point;
      }
      updateStatusBar();
      redrawAllWaveforms();
    }
  });

  // setup main waveform editor
  const canvas = document.getElementById("editor_canvas");
  canvas.draggable = true;
  canvas.onmousedown = (event) => {
    onEditorCanvasMouseDown(event);
  };
  canvas.onmousemove = (event) => {
    onEditorCanvasMouseMove(event);
  };
  canvas.onmouseup = (event) => {
    onEditorCanvasMouseUp(event);
  };
  // Auto Chop: double-click splits a sound, or joins two at their shared edge
  canvas.ondblclick = (event) => {
    if (typeof chopDoubleClick === "function") chopDoubleClick(event.offsetX, canvas.width);
  };
  canvas.onmouseleave = (event) => {
    // Only stop dragging if we're not dragging endpoints
    // Endpoint dragging should continue even when mouse leaves the canvas
    if (!isDraggingEndpoint) {
      onEditorCanvasMouseUp(event);
    }
    editorMouseX = -1;
    if (typeof chopMouseMove === "function") chopMouseMove(-1, canvas.width);
  };
  canvas.ondragstart = (ev) => {
    // Only allow waveform dragging if not dragging endpoints and we're in waveform drag mode
    if (isDraggingEndpoint || !isDraggingWaveform) {
      ev.preventDefault();
      return;
    }

    ev.dataTransfer.setData("text/plain", 255); // start drag
    if (typeof chopDragStart === "function") chopDragStart(); // a chop dragged along the waveform moves
    // The picture that follows the mouse is the part being dragged, not the whole editor
    if (typeof selectionDragImage === "function") {
      const image = selectionDragImage(canvas.height);
      if (image) {
        document.body.appendChild(image);
        ev.dataTransfer.setDragImage(image, Math.min(20, image.width / 2), image.height / 2);
        setTimeout(() => image.remove(), 0);
      }
    }
  };
  canvas.ondragover = (ev) => {
    ev.preventDefault();
    if (typeof chopDragOver === "function" && chopDragOver(ev.offsetX, canvas.width)) ev.dataTransfer.dropEffect = "move";
  };
  canvas.ondragleave = () => {
    if (typeof chopDragLeave === "function") chopDragLeave();
  };
  canvas.ondragend = (ev) => {
    // A drag swallows the mouse-up: without this the editor would think the button is
    // still down, and Undo wouldn't record the change until the next click
    onEditorCanvasMouseUp(ev);
    if (typeof chopDragEnd === "function") chopDragEnd();
  };
  canvas.ondrop = (ev) => {
    if (typeof chopDrop === "function" && chopDrop(ev.offsetX, canvas.width)) {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    // Only handle waveform dragging, let file drops pass through to parent
    const srcId = ev.dataTransfer.getData("text/plain");
    if (srcId !== "" && srcId !== "255") {
      ev.preventDefault();
      copyWaveFormBetweenSlots(srcId, 255);
      return; // Don't let event bubble up
    }
    // For file drops (no text/plain data), let event bubble up to parent div
  };

  // setup scrollbar
  const sbCanvas = document.getElementById("scrollbar_canvas");
  if (sbCanvas) {
    sbCanvas.onmousedown = (event) => {
      onScrollbarMouseDown(event);
    };
    sbCanvas.onmousemove = (event) => {
      onScrollbarMouseMove(event);
    };
    sbCanvas.onmouseup = (event) => {
      onScrollbarMouseUp(event);
    };
    sbCanvas.onmouseleave = (event) => {
      onScrollbarMouseUp(event);
    };
  }

  // tabs
  document.getElementById("sample_editor_tab_button").onclick = () => {
    switchTab(TAB_SAMPLE_EDITOR);
  };
  document.getElementById("pattern_editor_tab_button").onclick = () => {
    switchTab(TAB_PATTERN_EDITOR);
    if(typeof seqOnTabShown==='function') seqOnTabShown();
  };
  document.getElementById("midi_monitor_tab_button").onclick = () => {
    switchTab(TAB_MIDI_MONITOR);
  };

  if (ENABLE_LIBRARIAN) {
    document.getElementById("librarian_tab_button").onclick = () => {
      switchTab(TAB_LIBRARIAN);
    };
  } else {
    // Load and Save still work, with This Computer only (see storageDriveOptions)
    document.getElementById("librarian_tab_button").style.display = "none";
  }

  document.getElementById("firmware_tab_button").onclick = () => {
    switchTab(TAB_FIRMWARE);
  };
  document.getElementById("mu_midi_tab_button").onclick = () => {
    switchTab(TAB_MU_MIDI);
  };
  document.getElementById("mu_advanced_tab_button").onclick = () => {
    switchTab(TAB_MU_ADVANCED);
  };

  // MIDI log
  document.getElementById("midi_log").readonly = true;
  document.getElementById("log_clear").onclick = () => {
    document.getElementById("midi_log").innerHTML = "";
  };
  document.getElementById("show_sysex").onclick = () => {
    settings_midi_monitor_show_sysex = !settings_midi_monitor_show_sysex;
    updateShowSysexButton();
    saveSettings();
  };
  updateShowSysexButton();

  // general window events
  window.addEventListener("resize", () => {
    resizeCanvasToParent();
    redrawAllWaveforms();
  });
  window.addEventListener("keydown", (e) => {
    if (current_mode === "lumamu") return; // the Luma-Mu editor handles its own keys
    // Typing in a text field (sample or bank name, in/out points) isn't a shortcut
    const t = e.target;
    if (t && (t.tagName === "TEXTAREA" || t.isContentEditable ||
        (t.tagName === "INPUT" && !["button", "checkbox", "radio", "range"].includes(t.type)))) return;
    const onSampleEditor = de("sample_editor_tab").style.display !== "none";
    // Auto Chop's keys, while the mouse is over the waveform
    if (onSampleEditor && typeof chopHandleKey === "function" && chopHandleKey(e)) return;
    if ((e.metaKey || e.ctrlKey) && (e.key === "z" || e.key === "Z" || e.key === "y")) {
      if (!onSampleEditor) return;
      e.preventDefault();
      if (e.key === "y" || e.shiftKey) redo(); else undo();
    } else if (e.key === " ") {
      e.preventDefault();
      playAudio();
    } else if (e.key === "=" || e.key === "+") {
      zoomIn();
    } else if (e.key === "-") {
      zoomOut();
    } else if (e.key === "o" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      zoomOutFull();
    } else if (e.shiftKey) {
      shiftDown = true;
    }
  });
  window.addEventListener("keyup", (e) => {
    if (e.key === "Shift" || e.key.charCodeAt(0) === 83) {
      shiftDown = false;
    }
  });

  // Global mouse events for endpoint dragging
  window.addEventListener("mousemove", (event) => {
    if (isDraggingEndpoint && editorCanvasMouseIsDown) {
      const canvas = document.getElementById("editor_canvas");
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const w = canvas.width;

      if (editorSampleData == null) return;

      const visibleSamples = editorSampleLength / editorZoomLevel;

      // Auto-scroll when dragging near edges
      const scrollEdge = 20; // pixels
      if (x < scrollEdge) {
        editorViewStart -= visibleSamples * 0.05;
      } else if (x > w - scrollEdge) {
        editorViewStart += visibleSamples * 0.05;
      }

      // Clamp editorViewStart
      editorViewStart = Math.max(0, Math.min(editorViewStart, editorSampleLength - visibleSamples));

      var new_pt = editorViewStart + (visibleSamples * x) / w;

      if (shiftDown) {
        new_pt = Math.round(new_pt / 1024) * 1024;
      } else if (typeof snapToZeroCrossing !== "undefined" && snapToZeroCrossing) {
        if (draggingWhichEndpoint === "in") {
          const preferredSlope = getSampleSlope(editor_out_point);
          new_pt = findNearestZeroCrossing(new_pt, preferredSlope);
        } else if (draggingWhichEndpoint === "out") {
          const preferredSlope = getSampleSlope(editor_in_point);
          new_pt = findNearestZeroCrossing(new_pt, preferredSlope);
        }
      }

      if (draggingWhichEndpoint === "in") {
        if (new_pt < editor_out_point) {
          editor_in_point = Math.floor(new_pt);
          editor_in_point = Math.max(0, editor_in_point);
        }
      } else if (draggingWhichEndpoint === "out") {
        if (new_pt > editor_in_point) {
          editor_out_point = Math.floor(new_pt);
          editor_out_point = Math.min(editorSampleLength - 1, editor_out_point);
        }
      }
      updateStatusBar();
      drawEditorCanvas();
    } else if (isDraggingSelection && editorCanvasMouseIsDown) {
      const canvas = document.getElementById("editor_canvas");
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const w = canvas.width;

      if (editorSampleData == null) return;

      const visibleSamples = editorSampleLength / editorZoomLevel;
      const deltaX = x - dragSelectionStartMouseX;
      let deltaSamples = (visibleSamples * deltaX) / w;

      const isShiftPressed = shiftDown || event.shiftKey;

      if (isShiftPressed) {
        // Snap movement to 1024 sample increments
        deltaSamples = Math.round(deltaSamples / 1024) * 1024;
      }

      let newIn = dragSelectionStartIn + deltaSamples;
      const selectionLength = dragSelectionStartOut - dragSelectionStartIn;

      newIn = Math.round(newIn);

      // Clamp newIn
      if (newIn < 0) {
        newIn = 0;
      } else if (newIn + selectionLength > editorSampleLength - 1) {
        newIn = editorSampleLength - 1 - selectionLength;
      }

      let newOut = newIn + selectionLength;

      editor_in_point = newIn;
      editor_out_point = newOut;

      updateStatusBar();
      drawEditorCanvas();
    }
  });

  window.addEventListener("mouseup", (event) => {
    if (isDraggingEndpoint || isDraggingSelection) {
      onEditorCanvasMouseUp(event);
    }
    if (typeof chopMouseUp === "function") chopMouseUp(); // an Auto Chop edge let go outside the editor
  });

  loadSettings();
  if (typeof initEmuControls === "function") initEmuControls();
  if (typeof initHihatControls === "function") initHihatControls();
  if (typeof initDrumSynth === "function") initDrumSynth();
  if (typeof initChopControls === "function") initChopControls();
  if (typeof initHistory === "function") initHistory();
  guardAgainstLeaving();

  // get the build # (deploy_date.txt is written by scripts/pre_deploy.py on Firebase deploy;
  // it doesn't exist when running locally)
  const deployedDate = document.getElementById("deployed_date");
  fetch("deploy_date.txt")
    .then((response) => (response.ok ? response.text() : ""))
    .catch(() => "")
    .then((text) => {
      deployedDate.innerText = text.trim() || "local build (not deployed)";
    });

  // Web MIDI is only there on a secure page: https, or localhost. Opened by
  // another address (http://192.168.…), there's no MIDI, but the rest of the
  // app still has to start.
  if (navigator.requestMIDIAccess) {
    navigator
      .requestMIDIAccess({ sysex: true })
      .then(onMidiSuccessCallback)
      .catch(onMidiFailCallback);
  } else {
    onMidiFailCallback({ code: "no Web MIDI on this page (it needs https or localhost)" });
  }

  resizeCanvasToParent();
  redrawAllWaveforms();

  slot_names = (current_mode === "luma1") ? luma1_slot_names : lumamu_slot_names;
  updateUIForMode(current_mode);

  // Initialize tooltips
  if (window.LumaTooltips) {
    window.LumaTooltips.init('en');
  }

  // Initialize the step sequencer
  if(typeof seqInit==='function') seqInit();
  // The Pattern Editor's Sync menu (MIDI clock, Start and Stop)
  if (typeof syncInit === 'function') syncInit();
  // Keep the work, and offer back unsaved work from an earlier visit
  if (typeof autosaveInit === 'function') autosaveInit();
  // The Claude link (off until turned on)
  if (typeof claudeInit === 'function') claudeInit();
}

function switchTab(newTab) {
  if (typeof stopPlayingSound === 'function') stopPlayingSound();
  stopLumaMuEditor();
  de("sample_editor_tab").style.display = "none";
  de("pattern_editor_tab").style.display = "none";
  de("midi_monitor_tab").style.display = "none";
  de("librarian_tab").style.display = "none";
  de("firmware_tab").style.display = "none";
  de("mu_midi_tab").style.display = "none";
  de("mu_advanced_tab").style.display = "none";
  switch (newTab) {
    case TAB_SAMPLE_EDITOR:
      de("sample_editor_tab").style.display = "block";
      // Its canvases weren't drawn, or were sized to nothing, while it was hidden
      resizeCanvasToParent();
      drawEditorCanvas();
      drawSlotWaveforms();
      requestAnimationFrame(sizeLumaMuFrame);
      break;
    case TAB_PATTERN_EDITOR:
      de("pattern_editor_tab").style.display = "block";
      break;
    case TAB_MIDI_MONITOR:
      de("midi_monitor_tab").style.display = "block";
      break;
    case TAB_UTILITIES:
      de("utilities_tab").style.display = "block";
      break;
    case TAB_LIBRARIAN:
      de("librarian_tab").style.display = "block";
      // Save is enabled when there's something to save
      if (typeof updateLibrarianActions === 'function') updateLibrarianActions();
      // The Luma-1 place shows in Luma-1 mode only, and its Write buttons follow the editors
      if (typeof librarianBrowser !== 'undefined' && librarianBrowser && librarianBrowser.location &&
          librarianBrowser.location.kind !== "folder") librarianBrowser.render();
      break;
    case TAB_FIRMWARE:
      de("firmware_tab").style.display = "block";
      break;
    case TAB_MU_MIDI:
      de("mu_midi_tab").style.display = "block";
      showMuPageFrame("mu_midi_frame");
      break;
    case TAB_MU_ADVANCED:
      de("mu_advanced_tab").style.display = "block";
      showMuPageFrame("mu_advanced_frame");
      break;
  }
  // Autosave keeps which tab shows, so a restore comes back to it
  if (typeof autosaveNoteChange === 'function') autosaveNoteChange();
}

function updateStatusBar() {
  document.getElementById("in_point").value = editor_in_point;
  document.getElementById("out_point").value = editor_out_point;

  // Calculate and display the number of selected samples
  const sampleCount = editor_out_point - editor_in_point + 1;
  document.getElementById("sample_count").textContent = sampleCount;

  // Enable/disable stretch button
  const stretchBtn = document.getElementById("stretch_to_16k");
  if (stretchBtn) {
    stretchBtn.disabled = !(current_mode === "lumamu" && editorSampleLength > 0 && editorSampleLength < 16384);
  }
}

// Show SysEx: a toggle button, "Show SysEx Off" / "Show SysEx On", like Loop
function updateShowSysexButton() {
  const btn = document.getElementById("show_sysex");
  if (!btn) return;
  btn.classList.toggle("loop_active", settings_midi_monitor_show_sysex);
  btn.value = settings_midi_monitor_show_sysex ? "Show SysEx On" : "Show SysEx Off";
}

function loadSettings() {
  settings_midiDeviceName = localStorage.getItem("midiDeviceName") || "";
  settings_midi_monitor_show_sysex =
    localStorage.getItem("midi_monitor_show_sysex") === "true";
  updateShowSysexButton();
  snapToZeroCrossing = localStorage.getItem("snapToZeroCrossing") === "true";
  if (typeof updateZeroCrossingSnapButton === "function") {
    updateZeroCrossingSnapButton();
  }
  // Load saved mode if available
  const savedMode = localStorage.getItem("deviceMode");
  if (savedMode) {
    current_mode = savedMode;
    document.getElementById("device_mode").value = savedMode;
    updateUIForMode(savedMode);
  }
}

function saveSettings() {
  localStorage.setItem("midiDeviceName", settings_midiDeviceName);
  localStorage.setItem("midi_monitor_show_sysex", settings_midi_monitor_show_sysex);
  localStorage.setItem("deviceMode", current_mode);
  localStorage.setItem("snapToZeroCrossing", snapToZeroCrossing);
}

// Function to handle mode change
function changeDeviceMode() {
  const modeSelect = document.getElementById("device_mode");
  current_mode = modeSelect.value;

  // Update slot names based on mode
  slot_names = (current_mode === "luma1") ? luma1_slot_names : lumamu_slot_names;

  // Update UI elements based on mode
  updateUIForMode(current_mode);

  // Save settings
  saveSettings();
}

// Function to update UI elements based on mode
function updateUIForMode(mode) {
  const slotContainer = document.getElementById("slot_container");

  if (mode === "luma1") {
    // Show Luma-1 specific elements
    slotContainer.className = "luma1_layout";
    document.getElementById("luma1_controls").style.display = "";
    document.getElementById("luma1_sample_controls").style.display = "";
    showLumaMuEditor(false);
    document.getElementById("pattern_editor_tab_button").style.display = "block";
    document.querySelectorAll(".luma1_only").forEach(el => el.style.display = "");
    document.getElementById("midi_monitor_tab_button").style.display = "block";
    document.getElementById("firmware_tab_button").style.display = "block";
    document.querySelectorAll(".lumamu_tab").forEach(el => el.style.display = "none");
    // The Luma-Mu tabs aren't in Luma-1 mode
    if (de("mu_midi_tab").style.display !== "none" || de("mu_advanced_tab").style.display !== "none") {
      switchTab(TAB_SAMPLE_EDITOR);
    }
    if (ENABLE_LIBRARIAN) {
      document.getElementById("librarian_tab_button").style.display = "block";
    } else {
      document.getElementById("librarian_tab_button").style.display = "none";
    }

    // Update title
    document.title = "Luma-1 Tools";

    // Show all 10 slots for Luma-1
    for (let i = 0; i < 10; i++) {
      const slotElement = document.getElementById("canvas_slot_" + i);
      if (slotElement) {
        slotElement.parentElement.style.display = "flex";
      }
    }
  } else {
    // Show Luma-Mu specific elements
    slotContainer.className = "lumamu_layout";
    document.getElementById("luma1_controls").style.display = "none";
    document.getElementById("luma1_sample_controls").style.display = "none";
    showLumaMuEditor(true);
    document.getElementById("pattern_editor_tab_button").style.display = "none";
    document.querySelectorAll(".luma1_only").forEach(el => el.style.display = "none");
    document.getElementById("midi_monitor_tab_button").style.display = "none";
    document.getElementById("firmware_tab_button").style.display = "none";
    document.querySelectorAll(".lumamu_tab").forEach(el => el.style.display = "block");
    if (ENABLE_LIBRARIAN) {
      document.getElementById("librarian_tab_button").style.display = "block";
    } else {
      document.getElementById("librarian_tab_button").style.display = "none";
    }

    // If we're in a tab that's not available in Luma-Mu mode, switch to sample editor
    if (document.getElementById("pattern_editor_tab").style.display !== "none" ||
      document.getElementById("midi_monitor_tab").style.display !== "none" ||
      document.getElementById("firmware_tab").style.display !== "none") {
      switchTab(TAB_SAMPLE_EDITOR);
    }

    // Hide slots 8 and 9 for Luma-Mu (only shows 0-7)
    for (let i = 0; i < 10; i++) {
      const slotElement = document.getElementById("canvas_slot_" + i);
      if (slotElement) {
        if (i < 8) {
          slotElement.parentElement.style.display = "flex";
        } else {
          slotElement.parentElement.style.display = "none";
        }
      }
    }

    // Update title
    document.title = "Luma-Mu Tools";
  }

  // Update help text based on mode
  const helpTextElement = document.getElementById("help_text");
  if (helpTextElement) {
    if (mode === "luma1") {
      helpTextElement.innerHTML =
        "Drag a binary file (8-bit PCM or uLaw), Wav, AIFF, or FLAC file, or a zip archive of a bank onto top editor above.<br>" +
        "Press \"Spacebar\" to playback sample in browser<br>" +
        "Hold \"Shift\" while dragging endpoints to lock cursor to 1k (1024 samples)<br>" +
        "Drag waveforms between slots in the staging area, they can also be dragged to and from the editor<br>" +
        "The \"STAGING\" bank represents the samples currently loaded into the cards, the numbered banks are banks stored on the internal SD card.";
    } else {
      helpTextElement.innerHTML =
        "Drag a ROM file (.bin), Wav, AIFF, or FLAC file, or a zip archive of a bank onto top editor above.<br>" +
        "ROM files should be 131072 bytes (128k) containing 8 slots of sample data.<br>" +
        "Press \"Spacebar\" to playback sample in browser<br>" +
        "Hold \"Shift\" while dragging endpoints to lock cursor to 1k (1024 samples)<br>" +
        "Drag waveforms between slots in the staging area, they can also be dragged to and from the editor<br>" +
        "The \"STAGING\" bank represents the samples currently loaded into the cards, the numbered banks are banks stored on the internal SD card.";
    }
  }

  if (typeof setLumaSim === "function") setLumaSim(mode === "lumamu");

  // Redraw waveforms to update labels
  if (typeof redrawAllWaveforms === 'function') redrawAllWaveforms();
}

// ─── Luma-Mu editor host ───────────────────────────────────────────────────
// In Luma-Mu mode the Sample Editor tab shows mu/index.html in an iframe. It is a
// separate document because it defines the same global names as this editor.
// The two talk with postMessage (see mu/js/luma_embed.js), which also works when the
// app is opened from disk (file://), where each file is its own origin.
let lumaMuFrameReady = null, lumaMuReadyResolve = null, lumaMuIsReady = false;
const lumaMuCalls = new Map();
let lumaMuCallId = 0;

function lumaMuFrame() {
  return document.getElementById("lumamu_editor_frame");
}

function lumaMuTarget() {
  return location.protocol === "file:" ? "*" : location.origin;
}

window.addEventListener("message", (event) => {
  const frame = lumaMuFrame();
  if (!frame || event.source !== frame.contentWindow) return;
  if (location.protocol !== "file:" && event.origin !== location.origin) return;
  const msg = event.data;
  if (!msg || !msg.lumaMu) return;
  if (msg.lumaMu === "ready") {
    lumaMuIsReady = true;
    sizeLumaMuFrame();
    lumaMuApi.useShellStorage();
    if (typeof autosaveMuReady === "function") autosaveMuReady();
    if (lumaMuReadyResolve) lumaMuReadyResolve();
  } else if (msg.lumaMu === "dragY") {
    dragScrollAt(frame.getBoundingClientRect().top + msg.y);
  } else if (msg.lumaMu === "dragEnd") {
    dragScrollStop();
  } else if (msg.lumaMu === "changed") {
    if (typeof autosaveNoteMuChange === "function") autosaveNoteMuChange();
  } else if (msg.lumaMu === "height") {
    lumaMuHeight = Math.ceil(msg.height);
    sizeLumaMuFrame();
  } else if (msg.lumaMu === "shell") {
    // The Luma-Mu editor's Load and Save buttons open this page's Load/Save dialog
    if (msg.action === "loadBank") showLoadDialog("bank");
    else if (msg.action === "saveBank") showSaveDialog("bank");
    else if (msg.action === "loadSample") showLoadDialog("sample");
    else if (msg.action === "saveSample") showSaveDialog("sample");
  } else if (msg.lumaMu === "result") {
    const call = lumaMuCalls.get(msg.id);
    if (!call) return;
    lumaMuCalls.delete(msg.id);
    msg.ok ? call.resolve(msg.value) : call.reject(new Error(msg.error));
  }
});

function lumaMuCall(method, args = [], transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++lumaMuCallId;
    lumaMuCalls.set(id, { resolve, reject });
    lumaMuFrame().contentWindow.postMessage({ lumaMu: "call", id, method, args }, lumaMuTarget(), transfer);
  });
}

// The Luma-Mu editor's API, as seen from this page; every method returns a promise
const lumaMuApi = Object.freeze({
  importFile: (arrayBuffer, filename) => lumaMuCall("importFile", [arrayBuffer, filename], [arrayBuffer]),
  hasEditorSound: () => lumaMuCall("hasEditorSound"),
  editorFiles: () => lumaMuCall("editorFiles"),   // {name, bin, wav}
  bankZip: () => lumaMuCall("bankZip"),           // {name, blob}
  bankRom: () => lumaMuCall("bankRom"),           // ROM image bytes
  defaultNames: () => lumaMuCall("defaultNames"), // {bank, sample}
  useShellStorage: () => lumaMuCall("useShellStorage"),
  stop: () => lumaMuCall("stop"),
  projectBytes: () => lumaMuCall("projectBytes"), // the editor's work as a project zip, or null
  settings: () => lumaMuCall("settings"),         // its controls' settings (luma_settings.js)
  applySettings: (json) => lumaMuCall("applySettings", [json]),
});

// Loads the editor on first use; resolves to lumaMuApi once it is ready.
function lumaMuBridge() {
  if (!lumaMuFrameReady) {
    lumaMuFrameReady = new Promise((resolve) => { lumaMuReadyResolve = resolve; }).then(() => lumaMuApi);
    lumaMuFrame().src = "mu/index.html";
  }
  return lumaMuFrameReady;
}

// The editor sends its height ({lumaMu: "height"}) as it changes: the frame shows
// all of it, so the page scrolls as one, as it does in Luma-1 mode
let lumaMuHeight = 0;
function sizeLumaMuFrame() {
  const frame = lumaMuFrame();
  if (frame && lumaMuHeight) frame.style.height = lumaMuHeight + "px";
}

function showLumaMuEditor(show) {
  const frame = lumaMuFrame();
  if (!frame) return;
  document.getElementById("luma1_sample_editor").style.display = show ? "none" : "block";
  frame.hidden = !show;
  if (show) {
    lumaMuBridge().catch((e) => console.error(e));
    requestAnimationFrame(sizeLumaMuFrame);
  } else {
    stopLumaMuEditor();
  }
}

// ─── Luma-Mu MIDI Editor and Advanced tabs ─────────────────────────────────
// Each shows its own page (mu/midi/index.html, mu/advanced.html) in an iframe, loaded the first
// time its tab opens. The page reports its height ({lumaFrame: "height"}, mu/js/frame_embed.js),
// and the frame shows all of it, so the app's page scrolls as one.
function showMuPageFrame(id) {
  const frame = document.getElementById(id);
  if (frame && !frame.getAttribute("src")) frame.src = frame.dataset.src;
}

window.addEventListener("message", (event) => {
  const msg = event.data;
  if (!msg || msg.lumaFrame !== "height") return;
  if (location.protocol !== "file:" && event.origin !== location.origin) return;
  const frame = [...document.querySelectorAll(".mu_page_frame")].find(f => f.contentWindow === event.source);
  if (frame) frame.style.height = Math.ceil(msg.height) + "px";
});

function stopLumaMuEditor() {
  if (lumaMuIsReady) lumaMuApi.stop().catch(() => {});
}


function trim_filename_ext(filename) {
  if (filename.indexOf(".") >= 0)
    return filename.split(".").slice(0, -1).join(".");

  return filename;
}

