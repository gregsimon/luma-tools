// Google Drive librarian and authentication functions
// (the file browser and the Open/Save dialogs are in luma_drive_browser.js)

// Firebase keeps the user signed in across reloads, but the Drive access token
// it hands out at sign-in is not persisted and Google expires it after an hour.
// The token is kept in sessionStorage (this tab only) with its expiry, and
// ensureDriveToken() fetches a new one when it is missing or expired.
let googleDriveAccessToken = null;
let googleDriveTokenExpiry = 0;

const DRIVE_TOKEN_KEY = "driveAccessToken";
const DRIVE_TOKEN_LIFETIME_MS = 55 * 60 * 1000; // Google tokens last 60 minutes

function createDriveAuthProvider() {
  const provider = new firebase.auth.GoogleAuthProvider();
  provider.addScope('https://www.googleapis.com/auth/drive.file');
  return provider;
}

function setDriveToken(token, expiry = Date.now() + DRIVE_TOKEN_LIFETIME_MS) {
  googleDriveAccessToken = token;
  googleDriveTokenExpiry = token ? expiry : 0;
  clearPickerCache(); // cached pickers hold the previous token
  try {
    if (token) {
      sessionStorage.setItem(DRIVE_TOKEN_KEY, JSON.stringify({ token, expiry }));
    } else {
      sessionStorage.removeItem(DRIVE_TOKEN_KEY);
    }
  } catch (e) { }
}

function restoreDriveToken() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(DRIVE_TOKEN_KEY));
    if (saved && saved.token && saved.expiry > Date.now()) {
      googleDriveAccessToken = saved.token;
      googleDriveTokenExpiry = saved.expiry;
    }
  } catch (e) { }
}

function hasValidDriveToken() {
  return !!googleDriveAccessToken && Date.now() < googleDriveTokenExpiry;
}

// Call at the start of a click handler, before any other await, so the
// sign-in popup still counts as opened by the click.
async function ensureDriveToken() {
  if (hasValidDriveToken()) return true;

  const user = firebase.auth().currentUser;
  if (!user) {
    // Not signed in at all: sign in now rather than sending the user elsewhere
    return signInForDrive();
  }
  try {
    setDriveStatus("Reconnecting to Google Drive...");
    const result = await user.reauthenticateWithPopup(createDriveAuthProvider());
    setDriveToken(result.credential.accessToken);
    setDriveStatus("");
    showLibrarianBrowser();
    return true;
  } catch (error) {
    console.error("Drive reconnect failed:", error);
    setDriveStatus("Could not connect to Google Drive: " + error.message, true);
    return false;
  }
}

async function signInForDrive() {
  try {
    const result = await firebase.auth().signInWithPopup(createDriveAuthProvider());
    setDriveToken(result.credential.accessToken);
    driveResetCache(); // the account may have changed
    console.log("Drive Access Token acquired");
    updateLibrarianUI(true);
    return true;
  } catch (error) {
    console.error("Login failed:", error);
    alert("Login failed: " + error.message);
    return false;
  }
}

function login() {
  signInForDrive();
}

function logout() {
  firebase.auth().signOut().then(() => {
    // Clearing Drive state
    setDriveToken(null);
    driveResetCache();
  }).catch((error) => {
    console.error("Logout failed:", error);
  });
}


// -- Google Picker ("Browse all of Drive") --

// The app can only list files it created or that were opened through Google's
// picker, so the picker is still how files elsewhere in Drive are opened.
let pickerApiLoaded = false;
let pickerApiPromise = null;

function loadPickerApi() {
  if (!pickerApiPromise) {
    pickerApiPromise = new Promise(resolve => {
      gapi.load('picker', {
        'callback': () => {
          pickerApiLoaded = true;
          console.log("Picker API loaded");
          resolve();
        }
      });
    });
  }
  return pickerApiPromise;
}

restoreDriveToken();

function createPicker() {
  if (!pickerApiLoaded || !googleDriveAccessToken) {
    alert("Google Drive API not ready or not logged in.");
    return null;
  }
  return new google.picker.PickerBuilder()
    .setOAuthToken(googleDriveAccessToken)
    .setDeveloperKey(firebaseConfig.apiKey)
    .setAppId(firebaseConfig.messagingSenderId) // messagingSenderId is the Project Number
    .setOrigin(window.location.origin);
}

// Building a picker creates a new iframe and reloads Google's picker app, so
// each picker is built once and shown again on later clicks.
let pickerCache = {};

function disposePicker(key) {
  if (pickerCache[key]) pickerCache[key].dispose();
  delete pickerCache[key];
}

function clearPickerCache() {
  Object.keys(pickerCache).forEach(disposePicker);
}

// The picker starts in the folder the last picked file came from (or My
// Drive) and browses one folder at a time; a DOCS view without a parent
// searches the whole Drive for matching files, which is slow on large Drives.
const LAST_FOLDER_KEY = "driveLastOpenFolder";

function getLastOpenFolder() {
  try {
    return localStorage.getItem(LAST_FOLDER_KEY) || "root";
  } catch (e) {
    return "root";
  }
}

function setLastOpenFolder(folderId) {
  if (!folderId || folderId === getLastOpenFolder()) return;
  try {
    localStorage.setItem(LAST_FOLDER_KEY, folderId);
  } catch (e) { }
  // The cached pickers were built for the old folder
  clearPickerCache();
}

const PICKER_MIME_TYPES = {
  audio: "audio/wav,audio/x-wav,audio/mp3,audio/mpeg,audio/x-aiff,audio/flac,application/x-flac,application/mac-binary,application/macbinary,application/octet-stream,application/binary",
  bank: "application/zip,application/x-zip-compressed,application/octet-stream"
};
PICKER_MIME_TYPES.any = PICKER_MIME_TYPES.audio + "," + PICKER_MIME_TYPES.bank;

const PICKER_TITLES = {
  audio: "Select Audio or Bin File",
  bank: "Select Bank",
  any: "Select a File to Open"
};

// How the file picked in the Drive picker opens: "chop" adds a sound as a chop (see openInSampleEditor)
let pickerChoice;

// kind: "audio", "bank" or "any"; choice: see pickerChoice
async function showDrivePicker(kind, choice) {
  pickerChoice = choice;
  if (!(await ensureDriveToken())) return;
  await loadPickerApi();
  if (!pickerCache[kind]) {
    const picker = createPicker();
    if (!picker) return;
    // A view with setParent() can't navigate above that folder, so the last
    // folder gets its own view (shown first) and "My Drive" browses from the top
    const createView = (parentId) => {
      const view = new google.picker.DocsView(google.picker.ViewId.DOCS);
      view.setIncludeFolders(true);
      view.setParent(parentId);
      view.setMode(google.picker.DocsViewMode.LIST);
      view.setMimeTypes(PICKER_MIME_TYPES[kind]);
      return view;
    };
    if (getLastOpenFolder() !== "root") picker.addView(createView(getLastOpenFolder()).setLabel("Last folder"));
    // Several sounds at once load as chops (see pickerCallbackOpen)
    if (kind === "audio") picker.enableFeature(google.picker.Feature.MULTISELECT_ENABLED);
    pickerCache[kind] = picker.addView(createView("root").setLabel("My Drive"))
      .setCallback(pickerCallbackOpen)
      .setTitle(PICKER_TITLES[kind])
      .build();
  }
  pickerCache[kind].setVisible(true);
}

async function pickerCallbackOpen(data) {
  if (data[google.picker.Response.ACTION] == google.picker.Action.PICKED) {
    const docs = data[google.picker.Response.DOCUMENTS];
    const doc = docs[0];
    const fileId = doc[google.picker.Document.ID];
    const name = doc[google.picker.Document.NAME];
    setLastOpenFolder(doc[google.picker.Document.PARENT_ID]);
    if (docs.length > 1) {
      const files = docs.map(d => ({ name: d[google.picker.Document.NAME], read: () => driveDownload(d[google.picker.Document.ID]) }));
      try {
        await openSoundsInSampleEditor(files, pickerChoice);
      } catch (error) {
        console.error("Download failed:", error);
        setDriveStatus(`Error: ${error.message}`, true);
        showDriveToast(`Could not open ${name}: ${error.message}`, true);
      }
      return;
    }

    console.log("Picker selected:", name, fileId);
    await downloadFromDrive(fileId, name, pickerChoice);
  }
}


// -- Librarian tab --

const DRIVE_AUDIO_EXTENSIONS = [".wav", ".mp3", ".aif", ".aiff", ".flac", ".bin"];
// Pattern Editor RAM images (Luma-1 only)
const DRIVE_RAM_EXTENSIONS = [".bin", ".syx"];

// A Luma-1 RAM image is exactly 8 KB; a Luma-Mu ROM image 128 KB
const RAM_IMAGE_SIZE = 8192;
const ROM_IMAGE_SIZE = 131072;

// What a file can be loaded as, most likely first: "sample", "bank" and/or "ram".
// size is in bytes, or unknown.
function fileLoadKinds(name, size) {
  const lower = name.toLowerCase();
  const ext = lower.slice(lower.lastIndexOf("."));
  const luma1 = current_mode === "luma1";
  size = size === undefined || size === null || size === "" ? null : Number(size);
  if (ext === ".zip") return ["bank"];
  if (ext === ".rom") return luma1 ? [] : ["bank"];
  if (ext === ".syx") return luma1 ? ["ram"] : [];
  if (ext === ".bin") {
    if (!luma1 && size === ROM_IMAGE_SIZE) return ["bank"];
    if (!luma1) return ["sample"];
    if (size === null) return ["sample", "ram"];
    // An 8 KB .bin is probably RAM, but could be a sound. One a little short may be
    // patterns saved short by an old bug (seqShortRam); loading checks.
    if (size === RAM_IMAGE_SIZE) return ["ram", "sample"];
    // A little over 8 KB: patterns LumaTools saved, with their playback controls (seqPatternsFile)
    if (size > RAM_IMAGE_SIZE && size <= RAM_IMAGE_SIZE + 16384) return ["ram", "sample"];
    return size < RAM_IMAGE_SIZE && size >= RAM_IMAGE_SIZE - 1024 ? ["sample", "ram"] : ["sample"];
  }
  return DRIVE_AUDIO_EXTENSIONS.includes(ext) ? ["sample"] : [];
}

// Banks are zips; the Luma-Mu editor also opens ROM images (.bin)
function bankExtensions() {
  return current_mode === "lumamu" ? [".zip", ".bin", ".rom"] : [".zip"];
}

let librarianBrowser = null;
let librarianLocalFile = null; // the file chosen on This Computer
let librarianButtons = null;   // {load: {sample, bank, ram}, save: {sample, bank, ram}}

// restart: start the browser again from the LumaTools folder (after signing in)
function updateLibrarianUI(restart = false) {
  const container = document.getElementById("librarian_content");
  if (!container) return; // Not on the page yet?

  if (!librarianBrowser) {
    buildLibrarianUI(container);
  } else if (restart && hasValidDriveToken() && librarianBrowser.location.kind !== "local") {
    librarianBrowser.start([]);
  }
}

// The Librarian: select a file in the browser (This Computer or Google Drive),
// then load it as whatever it can be. Save stores the editors' work where the
// browser is.
function buildLibrarianUI(container) {
  container.innerHTML = "";

  const help = document.createElement("div");
  help.className = "drive-librarian-help";
  help.innerHTML = `
    Select a file, then choose what to load it as. Save stores what's in the editors, starting where the browser is.
    In Google Drive, your sounds and banks live in the <strong>LumaTools</strong> folder; this app can only see
    files it created and files you open with <strong>Browse all of Drive</strong>.
    <span class="luma1_only"><strong>Luma-1</strong> lists the voice and pattern banks on its SD card: Load them on the Luma-1,
    Read them into the editors, or Write the editors' work into them (Luma-1 firmware 0.948 or later).</span>
  `;
  container.appendChild(help);

  const actions = document.createElement("div");
  actions.className = "toolbar drive-librarian-actions";
  const loads = document.createElement("div");
  loads.className = "toolbar-group";
  const saves = document.createElement("div");
  saves.className = "toolbar-group toolbar-end";
  actions.append(loads, saves);
  const addButton = (group, label, title, action) => {
    const btn = document.createElement("input");
    btn.type = "button";
    btn.className = "ctl-1";
    btn.value = label;
    btn.title = title;
    btn.onclick = action;
    group.appendChild(btn);
    return btn;
  };
  librarianButtons = {
    load: {
      sample: addButton(loads, "Load Sample", "Load the selected sound into the Sample Editor, replacing what's there", () => loadLibrarianSelection("sample")),
      bank: addButton(loads, "Load Bank", "Load the selected bank into the Sample Editor", () => loadLibrarianSelection("bank")),
      ram: addButton(loads, "Load Patterns", "Load the selected patterns file into the Pattern Editor", () => loadLibrarianSelection("ram"))
    },
    // After the sound in the Sample Editor, as a chop of its own (Luma-1)
    chop: addButton(loads, "Add as Chop", "Add the selected sound after the one in the Sample Editor, as a chop of its own you can drag into place", () => loadLibrarianSelection("sample", "chop")),
    save: {
      sample: addButton(saves, "Save Sample", "Save the sample in the editor as .wav and/or .bin", () => showSaveDialog("sample", librarianStart())),
      bank: addButton(saves, "Save Bank", "Save the bank as a zip or ROM image", () => showSaveDialog("bank", librarianStart())),
      ram: addButton(saves, "Save Patterns", "Save the Pattern Editor's patterns (all patterns and chains, including edits on screen) as a .bin", () => showSaveDialog("ram", librarianStart()))
    }
  };
  librarianButtons.load.sample.after(librarianButtons.chop);
  librarianButtons.chop.classList.add("luma1_only");
  // The Pattern Editor exists only in Luma-1 mode (see updateUIForMode)
  librarianButtons.load.ram.classList.add("luma1_only");
  librarianButtons.save.ram.classList.add("luma1_only");

  const statusDiv = document.createElement("span");
  statusDiv.id = "drive_status_msg";
  statusDiv.className = "drive-status";
  loads.appendChild(statusDiv);
  container.appendChild(actions);

  const host = document.createElement("div");
  host.className = "drive-librarian";
  container.appendChild(host);

  librarianBrowser = new DriveBrowser(host, {
    mode: "browse",
    canOpen: (file) => fileLoadKinds(file.name, file.size).length > 0,
    local: true,
    isConnected: hasValidDriveToken,
    connect: ensureDriveToken,
    renderLocal: renderLibrarianLocal,
    // Double-click or Enter: load it as what it most likely is
    onOpen: (file) => loadLibrarianSelection(fileLoadKinds(file.name, file.size)[0]),
    onChange: updateLibrarianActions,
    onBrowseAll: () => showDrivePicker("any"),
    // The Luma-1's SD card: its voice and pattern banks by name (luma_banklist.js, firmware 0.948+)
    places: typeof bankListPanel === "function" ? [{
      kind: "luma1", label: "Luma-1", icon: DRIVE_ICON_LUMA,
      render: bankListPanel, refresh: bankListRefresh,
      show: () => current_mode === "luma1"
    }] : []
  });
  if (current_mode !== "luma1") container.querySelectorAll(".luma1_only").forEach(b => b.style.display = "none");
  // Start where loads and saves last went: This Computer until Drive has been used
  if (lastStorageLocation() === "local" || (!lastStorageLocation() && !hasValidDriveToken())) librarianBrowser.showLocal();
  else librarianBrowser.start();
}

// This Computer: choose a file, which then shows like a selected file in Drive
function renderLibrarianLocal() {
  const el = document.createElement("div");
  el.className = "drive-local";
  const choose = driveEl("button", "drive-tool", "Choose File");
  choose.type = "button";
  choose.addEventListener("click", async () => {
    const file = await chooseLocalFile([...new Set([...DRIVE_AUDIO_EXTENSIONS, ...bankExtensions(), ...DRIVE_RAM_EXTENSIONS])]);
    if (!file) return;
    librarianLocalFile = file;
    librarianBrowser.render();
  });
  el.append("Choose a file on this computer, then choose what to load it as.", choose);
  if (!librarianLocalFile) return el;
  const wrap = document.createElement("div");
  wrap.className = "drive-local-selection";
  wrap.append(el, librarianBrowser.renderPreview({ name: librarianLocalFile.name, size: librarianLocalFile.size,
    modifiedTime: librarianLocalFile.lastModified }));
  return wrap;
}

// The selected file, on This Computer or in Drive: {name, size, read()}
function librarianSelection() {
  if (!librarianBrowser || !librarianBrowser.location) return null;
  if (librarianBrowser.location.kind === "local") {
    const file = librarianLocalFile;
    return file && { name: file.name, size: file.size, read: () => file.arrayBuffer() };
  }
  const file = librarianBrowser.selectedFile;
  return file && { name: file.name, size: file.size, read: () => driveDownload(file.id) };
}

// Load buttons: enabled for what the selected file can be loaded as.
// Save buttons: enabled when there's something to save.
async function updateLibrarianActions() {
  if (!librarianButtons) return;
  const selection = librarianSelection();
  const kinds = selection ? fileLoadKinds(selection.name, selection.size) : [];
  Object.entries(librarianButtons.load).forEach(([kind, btn]) => { btn.disabled = !kinds.includes(kind); });
  librarianButtons.chop.disabled = !kinds.includes("sample") || !canAddChop();
  librarianButtons.save.ram.disabled = typeof ram_dump === "undefined" || !ram_dump;
  librarianButtons.save.sample.disabled = current_mode === "lumamu"
    ? !(await (await lumaMuBridge()).hasEditorSound().catch(() => false))
    : !editorSampleData;
}

// choice: "chop" adds a sound as a chop (see openInSampleEditor)
async function loadLibrarianSelection(kind, choice) {
  const selection = librarianSelection();
  if (!selection || !kind) return;
  if (kind === "ram" && !checkPatternEditor()) return;
  const k = storageKind(kind);
  setDriveStatus(`Loading ${selection.name}...`);
  try {
    await k.open(await selection.read(), selection.name, choice);
    setDriveStatus(`Loaded ${selection.name}`);
  } catch (error) {
    console.error("Load failed:", error);
    setDriveStatus(`Error: ${error.message}`, true);
    showDriveToast(`Could not open ${selection.name}: ${error.message}`, true);
  }
}

// Where the Librarian's Save buttons start their dialog: where its browser is
function librarianStart() {
  if (!librarianBrowser || !librarianBrowser.location) return undefined;
  if (librarianBrowser.location.kind === "local") return { local: true };
  if (librarianBrowser.location.kind === "luma1") return undefined; // Write in the list saves to the Luma-1
  return { path: librarianBrowser.path() };
}

// Called once there is a Drive token: show Drive in place of "Connect to Google Drive"
function showLibrarianBrowser() {
  if (librarianBrowser && librarianBrowser.location && librarianBrowser.location.kind === "connect") {
    librarianBrowser.start(librarianBrowser.location.path);
  }
}

// Helper to show status
function setDriveStatus(msg, isError = false) {
  const el = document.getElementById("drive_status_msg");
  if (el) {
    el.textContent = msg;
    el.style.color = isError ? "#ff5555" : "#aaa";
  }
}

// Redefine listDriveFiles as an alias to updateLibrarianUI just in case it's called
// from global scope or init.
function listDriveFiles() {
  updateLibrarianUI();
}


// -- Load / Save: one dialog for This Computer and Google Drive --
// (Sample Editor, Pattern Editor, Librarian and the Luma-Mu editor)

const FILE_TYPES = {
  ".wav": { mime: "audio/wav", description: "WAV audio" },
  ".bin": { mime: "application/octet-stream", description: "Luma binary" },
  ".zip": { mime: "application/zip", description: "Bank zip" }
};

// What each kind of file loads into and saves as
function storageKind(kind) {
  if (kind === "sample") return {
    title: "Sample",
    accept: DRIVE_AUDIO_EXTENSIONS,
    formats: [
      { label: "WAV and Luma .bin", extensions: [".wav", ".bin"] },
      { label: "WAV (.wav)", extensions: [".wav"] },
      { label: "Luma sample (.bin)", extensions: [".bin"] }
    ],
    picker: "audio",
    check: checkHasSample,
    defaultName: () => defaultSaveName("sample"),
    files: async () => {
      const { wavBlob, binBlob } = await sampleBlobs();
      return { ".wav": wavBlob, ".bin": binBlob };
    },
    // Replace what's in the editor, or add it after as a chop of its own (Luma-1, with a sound there)
    choice: () => canAddChop() ? {
      label: "Load as",
      options: [{ value: "replace", label: "Replace" }, { value: "chop", label: "Add" }],
      note: "Replace buffer with loaded file(s) or Add files as Chop(s).",
      value: lastSampleLoadChoice
    } : null,
    open: openInSampleEditor
  };
  if (kind === "bank") return {
    title: "Bank",
    accept: bankExtensions(),
    // Luma-1: the zip can carry the Pattern Editor's patterns too (next to BANKNAME.TXT)
    formats: current_mode === "lumamu" ? [
      { label: "Bank zip (.zip)", extensions: [".zip"] },
      { label: "ROM image (.bin)", extensions: [".bin"] }
    ] : [
      { label: "Bank zip with patterns (.zip)", extensions: [".zip"], patterns: true },
      { label: "Bank zip, samples only (.zip)", extensions: [".zip"], patterns: false },
      { label: "ROM image (.bin)", extensions: [".bin"] }
    ],
    picker: "bank",
    check: async () => true,
    defaultName: () => defaultSaveName("bank"),
    files: async (format, name) => format.extensions[0] === ".zip"
      ? { ".zip": await bankZipBlob(name, { patterns: format.patterns !== false }) }
      : { ".bin": await bankRomBlob() },
    open: openInSampleEditor
  };
  return {
    title: "Patterns",
    accept: DRIVE_RAM_EXTENSIONS,
    formats: [{ label: "Patterns (.bin)", extensions: [".bin"] }],
    check: async () => {
      if (!ram_dump) alert("No patterns loaded. Read Patterns from the Luma-1 or load a file first.");
      return !!ram_dump;
    },
    // Edits on the grid go into their slot first, so what's saved is what's on screen
    prepare: () => typeof seqCommitEdits !== 'function' || seqCommitEdits(),
    defaultName: async () => defaultRamName(),
    // The 8 KB, then a magic number and the playback controls (BPM, pitches, volumes…) it doesn't hold
    files: async () => ({ ".bin": new Blob([typeof seqPatternsFile === 'function' ? seqPatternsFile() : ram_dump]) }),
    open: async (bytes, name) => openInPatternEditor(bytes, name)
  };
}

// start: where the dialog opens, {local: true} or {path} (a Drive folder path); default the last place used
function storageDriveOptions(start = {}) {
  return { drive: ENABLE_LIBRARIAN, isConnected: hasValidDriveToken, connect: ensureDriveToken,
    startLocal: start.local, startPath: start.path };
}

// What the last Load Sample did: "replace" or "chop" (offered first next time)
let lastSampleLoadChoice = "replace";

// kind: "sample", "bank" or "ram"; start: see storageDriveOptions
async function showLoadDialog(kind, start) {
  if (kind === "ram" && !checkPatternEditor()) return;
  const k = storageKind(kind);
  const result = await openStorageDialog({
    mode: "open",
    title: "Load " + k.title,
    actionLabel: "Load",
    accept: k.accept,
    canOpen: (file) => fileLoadKinds(file.name, file.size).includes(kind),
    choice: k.choice ? k.choice() : null,
    // Several sounds load as chops (Luma-1)
    multiple: kind === "sample" && current_mode !== "lumamu",
    ...storageDriveOptions(start),
    onBrowseAll: k.picker && ((choice) => {
      if (choice) lastSampleLoadChoice = choice;
      showDrivePicker(k.picker, choice);
    })
  });
  if (!result) return;
  const name = result.localFile ? result.localFile.name : result.file.name;
  if (result.choice) lastSampleLoadChoice = result.choice;
  const several = (result.localFiles || result.files || []).length > 1;
  try {
    if (several) {
      // Each its own chop: after what's there (Add as Chop), else in place of it
      const files = result.localFiles
        ? result.localFiles.map(f => ({ name: f.name, read: () => f.arrayBuffer() }))
        : result.files.map(f => ({ name: f.name, read: () => driveDownload(f.id) }));
      await openSoundsInSampleEditor(files, result.choice);
      return;
    }
    if (result.localFile) {
      await k.open(await result.localFile.arrayBuffer(), name, result.choice);
    } else {
      setDriveStatus(`Downloading ${name}...`);
      await k.open(await driveDownload(result.file.id), name, result.choice);
      setDriveStatus(`Loaded ${name}`);
    }
  } catch (error) {
    console.error("Load failed:", error);
    setDriveStatus(`Error: ${error.message}`, true);
    showDriveToast(`Could not open ${name}: ${error.message}`, true);
  }
}

// kind ("sample", "bank" or "ram") was saved: it isn't unsaved work (luma_autosave.js)
function autosaveSaved(kind) {
  if (typeof autosaveMarkClean !== "function") return;
  if (current_mode === "lumamu") { if (kind === "bank") autosaveMarkClean("mu"); }
  else autosaveMarkClean(kind);
}

// start: see storageDriveOptions (the Librarian passes where its browser is)
async function showSaveDialog(kind, start) {
  const k = storageKind(kind);
  if (!(await k.check())) return;
  const target = await openStorageDialog({
    mode: "save",
    title: "Save " + k.title,
    defaultName: await k.defaultName(),
    formats: k.formats,
    ...storageDriveOptions(start)
  });
  if (!target || (k.prepare && !k.prepare())) return;
  let files = null; // made once, when the first one is needed
  const blobFor = async (ext) => (files = files || k.files(target.format, target.name)).then(f => f[ext]);
  try {
    if (target.local) {
      const result = await saveToDisk(target.name, target.format.extensions, blobFor);
      if (result) autosaveSaved(kind);
      if (result) showDriveToast(`${result.downloaded ? "Downloaded" : "Saved"} ${result.names.join(" and ")}` + (result.downloaded ? "" : " to your computer"));
      return;
    }
    setDriveStatus("Saving...");
    const names = [];
    for (const ext of target.format.extensions) {
      const filename = target.name + ext;
      setDriveStatus(`Uploading ${filename}...`);
      await driveSaveFile(await blobFor(ext), filename, FILE_TYPES[ext].mime, target.folder.id, target.existing[ext]);
      names.push(filename);
    }
    autosaveSaved(kind);
    const message = `Saved ${names.join(" and ")} to “${target.folder.name}”`;
    setDriveStatus(message);
    showDriveToast(message);
    if (librarianBrowser) librarianBrowser.folderChanged(target.folder.id);
  } catch (error) {
    console.error("Save failed:", error);
    setDriveStatus("Save failed: " + error.message, true);
    showDriveToast("Save failed: " + error.message, true);
  }
}

// Saves name + each extension on this computer: one file through the browser's
// save dialog, several into a folder the user picks. Browsers without those
// (Firefox, Safari) download the files. Resolves to {names, downloaded}, or null
// if cancelled.
async function saveToDisk(name, extensions, blobFor) {
  // The browser makes the file (empty) when its name is picked: if what goes in it fails, the
  // empty file is taken away again, so a failed save leaves nothing behind
  const write = async (handle, ext) => {
    let writable = null;
    try {
      const blob = await blobFor(ext);
      writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
    } catch (error) {
      try { if (writable) await writable.abort(); } catch (e) { /* already closed */ }
      try { if (handle.remove) await handle.remove(); } catch (e) { /* leave it */ }
      throw error;
    }
  };
  try {
    if (extensions.length === 1 && window.showSaveFilePicker) {
      const ext = extensions[0];
      const handle = await window.showSaveFilePicker({
        suggestedName: name + ext,
        types: [{ description: FILE_TYPES[ext].description, accept: { [FILE_TYPES[ext].mime]: [ext] } }]
      });
      await write(handle, ext);
      return { names: [handle.name], downloaded: false };
    }
    if (extensions.length > 1 && window.showDirectoryPicker) {
      const folder = await window.showDirectoryPicker({ mode: "readwrite" });
      for (const ext of extensions) await write(await folder.getFileHandle(name + ext, { create: true }), ext);
      return { names: extensions.map(ext => name + ext), downloaded: false };
    }
  } catch (error) {
    if (error.name === "AbortError") return null;
    throw error;
  }
  for (const ext of extensions) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await blobFor(ext));
    link.download = name + ext;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }
  return { names: extensions.map(ext => name + ext), downloaded: true };
}

async function checkHasSample() {
  const hasSample = (current_mode === "lumamu")
    ? await (await lumaMuBridge()).hasEditorSound()
    : !!editorSampleData;
  if (!hasSample) alert("No sample loaded in the editor.");
  return hasSample;
}

// kind: "bank" or "sample"
async function defaultSaveName(kind) {
  if (current_mode === "lumamu") {
    const names = await (await lumaMuBridge()).defaultNames();
    return names[kind];
  }
  const field = document.getElementById(kind === "bank" ? "bank_name" : "sample_name");
  return (field && field.value) || (kind === "bank" ? "Untitled" : "untitled");
}

// The bank as a zip; name is used when the bank has none
async function bankZipBlob(name, { patterns = true } = {}) {
  if (current_mode === "lumamu") {
    // Same archive as the Luma-Mu editor's "Export bank ZIP…"
    return (await (await lumaMuBridge()).bankZip()).blob;
  }
  const bnInput = document.getElementById("bank_name");
  const bank_name = (bnInput && bnInput.value) || name;
  return await luma1BankZip(bank_name, { patterns }).generateAsync({ type: "blob" });
}

// The bank as the ROM image the Luma programs (Export ROM)
async function bankRomBlob() {
  if (current_mode === "lumamu") return new Blob([await (await lumaMuBridge()).bankRom()]);
  const SLOT_SIZE = 16384, NUM_SLOTS = 8;
  const rom = new Uint8Array(SLOT_SIZE * NUM_SLOTS);
  for (let i = 0; i < NUM_SLOTS; i++) {
    if (!bank[i] || !bank[i].sampleData) continue;
    rom.set(bank[i].sampleData.subarray(0, SLOT_SIZE), i * SLOT_SIZE);
  }
  return new Blob([rom]);
}

// The editor's sample as .bin and .wav
async function sampleBlobs() {
  let binBlob, wavBlob;

  if (current_mode === "lumamu") {
    // The Luma-Mu editor's selection, as it would be added to a slot
    const { bin, wav } = await (await lumaMuBridge()).editorFiles();
    binBlob = new Blob([bin], { type: 'application/octet-stream' });
    wavBlob = new Blob([wav], { type: 'audio/wav' });
  } else {
    binBlob = new Blob([editorSampleData], { type: 'application/octet-stream' });

    const exportSampleRate = getSelectedSampleRate();
    const audioBuffer = createAudioBufferFromBytes(editorSampleData, exportSampleRate);
    if (!audioBuffer) throw new Error("Error creating audio buffer for WAV export");

    var channelData = audioBuffer.getChannelData(0);
    var encoder = new WavAudioEncoder(exportSampleRate, 1);
    encoder.encode([channelData]);
    wavBlob = encoder.finish();
  }
  return { binBlob, wavBlob };
}

// -- Pattern Editor RAM (Luma-1) --

// The name of the file the RAM came from, or of the default bank
function defaultRamName() {
  const source = (typeof seqRamSource === "string" && seqRamSource) || "";
  if (source.startsWith("default bank: ")) return source.slice("default bank: ".length);
  if (DRIVE_RAM_EXTENSIONS.some(ext => source.toLowerCase().endsWith(ext))) return stripExtension(source, DRIVE_RAM_EXTENSIONS);
  return "Luma-1 Patterns";
}

async function downloadFromDrive(fileId, filename, choice) {
  setDriveStatus(`Downloading ${filename}...`);
  try {
    await openInSampleEditor(await driveDownload(fileId), filename, choice);
    setDriveStatus(`Loaded ${filename}`);
  } catch (error) {
    console.error("Download failed:", error);
    setDriveStatus(`Error: ${error.message}`, true);
    showDriveToast(`Could not open ${filename}: ${error.message}`, true);
  }
}

function checkPatternEditor() {
  if (current_mode === "luma1") return true;
  showDriveToast("Pattern files open in the Pattern Editor, which is available in Luma-1 mode.", true);
  return false;
}

function openInPatternEditor(bytes, filename) {
  switchTab(TAB_PATTERN_EDITOR);
  if (typeof seqOnTabShown === 'function') seqOnTabShown();
  seqLoadBinFile(bytes, filename); // reports problems in the Pattern Editor's status
}

// Opens a sound, bank zip or (Luma-Mu) ROM or project in the Sample Editor, as a drop would,
// and resolves once it's in. choice "chop": a sound goes after the one in the editor, as a
// chop of its own; "fresh": in place of what's there, as its only chop (Luma-1)
async function openInSampleEditor(arrayBuffer, filename, choice) {
  currentDropZone = null;
  switchTab(TAB_SAMPLE_EDITOR);

  if (current_mode === "lumamu") {
    // The Luma-Mu editor opens sounds, ROMs, bank ZIPs and projects itself
    const opened = await (await lumaMuBridge()).importFile(arrayBuffer, filename);
    if (!opened) throw new Error("The Luma-Mu editor could not open " + filename);
    return;
  }

  if (typeof audio_init === 'function') audio_init();
  sampleName = trim_filename_ext(filename);
  const isBank = filename.toLowerCase().endsWith(".zip"); // a bank isn't a chop
  importAsChop = isBank ? false : choice === "chop" ? true : choice === "fresh" ? "fresh" : false;
  // Decoding can finish later (MP3, AIFF, FLAC); every load ends in finishImporting
  const done = new Promise(resolve => importWaiters.push(resolve));
  binaryFileOriginal = arrayBuffer;
  fileReader = { result: arrayBuffer };

  const lowerFilename = filename.toLowerCase();
  const dummyEvent = { target: fileReader };

  if (lowerFilename.endsWith(".zip")) {
    droppedFileLoadedZip(dummyEvent);
  } else if (lowerFilename.endsWith(".wav")) {
    droppedFileLoadedWav(dummyEvent);
  } else if (lowerFilename.endsWith(".mp3")) {
    droppedFileLoadedMp3(dummyEvent);
  } else if (lowerFilename.endsWith(".aif") || lowerFilename.endsWith(".aiff")) {
    droppedFileLoadedAif(dummyEvent);
  } else if (lowerFilename.endsWith(".flac")) {
    droppedFileLoadedFlac(dummyEvent);
  } else {
    droppedFileLoadedBIN(dummyEvent);
  }
  await done;
}

// Several files: each sound becomes a chop of its own, loaded one after another in the
// order given. choice "chop" adds them after what's in the editor; otherwise they
// replace it. One file loads as openInSampleEditor does. files: [{name, read()}] where
// read() resolves to the file's bytes. (A bank zip among them is left out.)
async function openSoundsInSampleEditor(files, choice) {
  const sounds = files.filter(f => !f.name.toLowerCase().endsWith(".zip"));
  if (files.length === 1 || sounds.length < 2 || current_mode === "lumamu") {
    const file = sounds[0] || files[0];
    return openInSampleEditor(await file.read(), file.name, choice);
  }
  const adding = choice === "chop" && canAddChop();
  importQuiet = true;
  try {
    for (let i = 0; i < sounds.length; i++) {
      setDriveStatus(`Loading ${sounds[i].name} (${i + 1} of ${sounds.length})...`);
      await openInSampleEditor(await sounds[i].read(), sounds[i].name, i === 0 && choice !== "chop" ? "fresh" : "chop");
    }
  } finally {
    importQuiet = false;
  }
  showDriveToast(`Loaded ${sounds.length} sounds as chops${adding ? ", after what was there" : ""}`);
  setDriveStatus(`Loaded ${sounds.length} sounds`);
}

