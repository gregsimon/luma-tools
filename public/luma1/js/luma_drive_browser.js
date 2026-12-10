// Google Drive file browser: a Finder-style column view used by the Librarian
// tab and by the Load/Save dialog (openStorageDialog).
//
// The app only has the drive.file permission, so Drive only shows it files it
// created and files the user opened through Google's picker. Everything the
// app saves goes under a "LumaTools" folder in My Drive, which the browser
// shows in full; "Recent" lists every file the app can see, and
// "Browse all of Drive" opens Google's picker for anything else.

const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
const DRIVE_APP_FOLDER_NAME = "LumaTools";
const DRIVE_FILE_FIELDS = "id,name,mimeType,modifiedTime,size";
const DRIVE_PATH_KEY = "driveBrowserPath"; // last folder path, as [{id, name}]

// --- Drive API ---

async function driveRequest(url, options = {}) {
  if (!hasValidDriveToken()) throw new Error("Not connected to Google Drive");
  const response = await fetch(url, {
    ...options,
    headers: { ...options.headers, 'Authorization': `Bearer ${googleDriveAccessToken}` }
  });
  if (response.status === 401) {
    setDriveToken(null); // next action reconnects
    throw new Error("Google Drive session expired");
  }
  if (!response.ok) {
    let message = response.statusText;
    try {
      message = (await response.json()).error.message;
    } catch (e) { }
    throw new Error(message);
  }
  return response;
}

function driveQuote(value) {
  return "'" + value.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}

async function driveListFiles(q, orderBy, limit = Infinity) {
  const files = [];
  let pageToken = null;
  do {
    const params = new URLSearchParams({
      q, orderBy, spaces: "drive",
      fields: `nextPageToken,files(${DRIVE_FILE_FIELDS})`,
      pageSize: String(Math.min(limit, 1000))
    });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await driveRequest(`https://www.googleapis.com/drive/v3/files?${params}`);
    const data = await response.json();
    files.push(...data.files);
    pageToken = data.nextPageToken;
  } while (pageToken && files.length < limit);
  return files.slice(0, limit);
}

async function driveCreateFolder(name, parentId) {
  const response = await driveRequest(`https://www.googleapis.com/drive/v3/files?fields=${DRIVE_FILE_FIELDS}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: DRIVE_FOLDER_MIME, parents: [parentId] })
  });
  driveInvalidateFolder(parentId);
  return response.json();
}

// Creates filename in folderId, or replaces the content of existingId
async function driveSaveFile(blob, filename, mimeType, folderId, existingId = null) {
  if (existingId) {
    await driveRequest(`https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=media`, {
      method: "PATCH",
      headers: { "Content-Type": mimeType },
      body: blob
    });
  } else {
    const metadata = { name: filename, mimeType: mimeType, parents: [folderId] };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', blob);
    await driveRequest('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
      method: 'POST',
      body: form
    });
  }
  driveInvalidateFolder(folderId);
}

async function driveDownload(fileId) {
  const response = await driveRequest(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`);
  return response.arrayBuffer();
}

// Folder listings are cached so moving around the browser is instant;
// saving or creating a folder invalidates the folder it changed.
let driveFolderCache = new Map();
let driveAppFolderPromise = null;

function driveListFolder(folderId) {
  if (!driveFolderCache.has(folderId)) {
    const listing = driveListFiles(`${driveQuote(folderId)} in parents and trashed = false`, "folder,name_natural");
    listing.catch(() => driveFolderCache.delete(folderId));
    driveFolderCache.set(folderId, listing);
  }
  return driveFolderCache.get(folderId);
}

function driveInvalidateFolder(folderId) {
  driveFolderCache.delete(folderId);
}

function driveResetCache() {
  driveFolderCache = new Map();
  driveAppFolderPromise = null;
}

// The "LumaTools" folder in My Drive, created on first use
function driveAppFolder() {
  if (!driveAppFolderPromise) {
    driveAppFolderPromise = (async () => {
      const found = await driveListFiles(
        `name = ${driveQuote(DRIVE_APP_FOLDER_NAME)} and mimeType = '${DRIVE_FOLDER_MIME}' and 'root' in parents and trashed = false`,
        "createdTime", 1);
      return found[0] || driveCreateFolder(DRIVE_APP_FOLDER_NAME, "root");
    })();
    driveAppFolderPromise.catch(() => { driveAppFolderPromise = null; });
  }
  return driveAppFolderPromise;
}

function getSavedDrivePath() {
  try {
    const path = JSON.parse(localStorage.getItem(DRIVE_PATH_KEY));
    return Array.isArray(path) ? path : [];
  } catch (e) {
    return [];
  }
}

function saveDrivePath(path) {
  try {
    localStorage.setItem(DRIVE_PATH_KEY, JSON.stringify(path.map(f => ({ id: f.id, name: f.name }))));
  } catch (e) { }
}

// --- Browser ---

const DRIVE_ICON_FOLDER = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M1.5 3h4.2l1.5 1.5h7.3v8.5h-13z"/></svg>`;
const DRIVE_ICON_FILE = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" d="M3.5 1.5h6l3 3v10h-9z M9.5 1.5v3h3"/></svg>`;
const DRIVE_ICON_COMPUTER = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="8.5" rx="1" fill="none" stroke="currentColor"/><path d="M5 14h6M8 11v3" stroke="currentColor"/></svg>`;
const DRIVE_ICON_LUMA = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="4.5" width="13" height="7" rx="1" fill="none" stroke="currentColor"/><path d="M4 9h1.5M7.25 9h1.5M10.5 9H12" stroke="currentColor" stroke-width="1.5"/><path d="M4 6.5h8" stroke="currentColor" stroke-width=".8"/></svg>`;
const DRIVE_ICON_CLOCK = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor"/><path d="M8 4v4.5l3 1.5" fill="none" stroke="currentColor"/></svg>`;

function driveIsFolder(item) {
  return item.mimeType === DRIVE_FOLDER_MIME;
}

function driveFormatSize(bytes) {
  if (bytes == null) return "";
  bytes = Number(bytes);
  if (bytes < 1024) return bytes + " bytes";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function driveEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

// options:
//   mode: "browse" (Librarian), "open" or "save"
//   accept: file extensions that can be opened (null = any)
//   canOpen(file): also decides, from its name and size, whether a file can be opened
//   onOpen(file): a file was double-clicked or Enter was pressed on it
//   multiple: Cmd/Ctrl-click and Shift-click pick several files in a column (as in Finder);
//     onOpenFiles(files): Enter was pressed with several picked
//   onChange(): the selection or folder changed
//   onBrowseAll(): adds "Browse all of Drive" to the sidebar
//   local: adds "This Computer" to the sidebar; renderLocal() returns what it shows
//   drive: false leaves Google Drive out of the sidebar (no Drive configured)
//   places: more sidebar items after This Computer, [{kind, label, icon, render(), refresh(), show()}]:
//     render() returns what the place shows; show() (optional) hides the item while it returns false
//   isConnected(), connect(): when given, Drive asks to connect until isConnected()
class DriveBrowser {
  constructor(container, options = {}) {
    this.options = options;
    this.mode = options.mode || "browse";
    this.location = null;  // {kind: "folder"} | {kind: "recent"} | {kind: "search", query}
    this.columns = [];     // [{folder, items, error, selectedId}]
    this.selectedFile = null;
    this.multiSelected = []; // ids of the files picked with selectedFile (options.multiple)
    this.history = [];
    this.historyIndex = -1;
    this.newFolderColumn = -1;

    this.root = driveEl("div", "drive-browser");
    this.root.tabIndex = 0;
    this.root.addEventListener("keydown", e => this.onKeyDown(e));
    container.appendChild(this.root);
    this.buildChrome();
  }

  buildChrome() {
    const toolbar = driveEl("div", "drive-toolbar");
    this.backBtn = this.toolButton("‹", "Back", () => this.goHistory(-1));
    this.forwardBtn = this.toolButton("›", "Forward", () => this.goHistory(1));
    this.upBtn = this.toolButton("↑", "Enclosing folder (Cmd/Ctrl-↑)", () => this.goUp());
    this.pathBar = driveEl("div", "drive-path");
    this.newFolderBtn = this.toolButton("New Folder", "New folder", () => this.startNewFolder());
    const refreshBtn = this.toolButton("⟳", "Refresh", () => this.refresh());
    // Enabled by render() once a folder is showing
    [this.backBtn, this.forwardBtn, this.upBtn, this.newFolderBtn].forEach(btn => { btn.disabled = true; });
    toolbar.append(this.backBtn, this.forwardBtn, this.upBtn, this.pathBar, this.newFolderBtn, refreshBtn);
    if (this.mode !== "save") {
      this.searchInput = driveEl("input", "drive-search");
      this.searchInput.type = "search";
      this.searchInput.placeholder = "Search";
      this.searchInput.addEventListener("keydown", e => {
        e.stopPropagation();
        if (e.key === "Enter" && this.searchInput.value.trim()) this.search(this.searchInput.value.trim());
        if (e.key === "Escape" && this.searchInput.value) {
          e.preventDefault();
          this.searchInput.value = "";
          this.openApp();
        }
      });
      toolbar.append(this.searchInput);
    }

    const body = driveEl("div", "drive-body");
    this.sidebar = driveEl("div", "drive-sidebar");
    this.columnsEl = driveEl("div", "drive-columns");
    body.append(this.sidebar, this.columnsEl);
    this.root.append(toolbar, body);
    this.renderSidebar();
  }

  toolButton(label, title, action) {
    const btn = driveEl("button", "drive-tool", label);
    btn.type = "button";
    btn.title = title;
    btn.addEventListener("click", action);
    return btn;
  }

  renderSidebar() {
    this.sidebar.innerHTML = "";
    const addItem = (icon, label, active, action) => {
      const item = driveEl("div", "drive-sidebar-item" + (active ? " selected" : ""));
      item.innerHTML = icon;
      item.append(driveEl("span", null, label));
      item.addEventListener("click", action);
      this.sidebar.append(item);
    };
    const kind = this.location && this.location.kind;
    if (this.options.local) {
      addItem(DRIVE_ICON_COMPUTER, "This Computer", kind === "local", () => this.showLocal());
    }
    this.visiblePlaces().forEach(p => addItem(p.icon || DRIVE_ICON_FOLDER, p.label, kind === p.kind, () => this.showPlace(p.kind)));
    if (this.options.drive === false) return;
    this.sidebar.append(driveEl("div", "drive-sidebar-heading", "Google Drive"));
    addItem(DRIVE_ICON_FOLDER, DRIVE_APP_FOLDER_NAME, kind === "folder" || kind === "connect", () => this.openApp());
    if (this.mode !== "save") {
      addItem(DRIVE_ICON_CLOCK, "Recent", kind === "recent", () => this.openRecent());
    }
    if (this.options.onBrowseAll) {
      const browseAll = driveEl("button", "drive-browse-all", "Browse all of Drive");
      browseAll.type = "button";
      browseAll.title = "Open Google's file picker to choose a file anywhere in your Drive";
      browseAll.addEventListener("click", () => this.options.onBrowseAll());
      this.sidebar.append(browseAll);
    }
  }

  // --- navigation ---

  // Opens the LumaTools folder, then the saved path inside it where possible
  async start(path = getSavedDrivePath()) {
    if (this.options.isConnected && !this.options.isConnected()) {
      this.location = { kind: "connect", path };
      this.columns = [];
      this.selectedFile = null;
      this.render();
      return;
    }
    this.showMessage("Connecting to Google Drive…");
    let appFolder;
    try {
      appFolder = await driveAppFolder();
    } catch (error) {
      this.showMessage(error.message, true);
      return;
    }
    const folders = (path.length && path[0].id === appFolder.id) ? path : [appFolder];
    await this.openPath(folders);
  }

  openApp() {
    return this.start([]);
  }

  visiblePlaces() {
    return (this.options.places || []).filter(p => !p.show || p.show());
  }
  place(kind) {
    return (this.options.places || []).find(p => p.kind === kind);
  }

  showPlace(kind, record = true) {
    this.location = { kind };
    this.columns = [];
    this.selectedFile = null;
    if (record) this.recordHistory();
    this.render();
  }

  showLocal(record = true) {
    this.location = { kind: "local" };
    this.columns = [];
    this.selectedFile = null;
    if (record) this.recordHistory();
    this.render();
  }

  // Shows folders[0] … folders[n-1] as columns, each selected in the one before.
  // Stops at the first folder that can't be listed (deleted or moved).
  async openPath(folders, selectedFileId = null, record = true) {
    this.location = { kind: "folder" };
    this.multiSelected = [];
    this.columns = [];
    this.selectedFile = null;
    for (let i = 0; i < folders.length; i++) {
      const column = { folder: folders[i], items: null, error: null, selectedId: null };
      try {
        column.items = await driveListFolder(folders[i].id);
      } catch (error) {
        if (i > 0) break;
        column.error = error.message;
      }
      if (i > 0) this.columns[i - 1].selectedId = folders[i].id;
      this.columns.push(column);
    }
    if (selectedFileId) {
      const last = this.columns[this.columns.length - 1];
      const file = last.items && last.items.find(f => f.id === selectedFileId);
      if (file) {
        last.selectedId = file.id;
        this.selectedFile = file;
      }
    }
    if (record) this.recordHistory();
    this.render();
  }

  async openRecent(record = true) {
    await this.openList({ kind: "recent" }, "Recent",
      () => driveListFiles(`mimeType != '${DRIVE_FOLDER_MIME}' and trashed = false`, "recency desc", 200), record);
  }

  async search(query, record = true) {
    await this.openList({ kind: "search", query }, `Search: “${query}”`,
      () => driveListFiles(`name contains ${driveQuote(query)} and trashed = false`, "folder,name_natural", 500), record);
  }

  async openList(location, title, load, record) {
    this.location = location;
    const column = { folder: null, title, items: null, error: null, selectedId: null };
    this.columns = [column];
    this.selectedFile = null;
    if (record) this.recordHistory();
    this.render();
    try {
      column.items = await load();
    } catch (error) {
      column.error = error.message;
    }
    if (this.columns[0] === column) this.render();
  }

  path() {
    return this.location && this.location.kind === "folder" ? this.columns.map(c => c.folder) : [];
  }

  // The folder a save or new folder goes into: the last open column
  currentFolder() {
    const path = this.path();
    return path.length ? path[path.length - 1] : null;
  }

  // The files picked, in the order their column lists them: selectedFile, and with
  // options.multiple the others picked with it
  selectedFiles() {
    if (!this.selectedFile) return [];
    const column = this.columns.find(c => c.selectedId === this.selectedFile.id);
    if (!this.options.multiple || !column || !column.items || this.multiSelected.length < 2) return [this.selectedFile];
    const picked = column.items.filter(item => this.multiSelected.includes(item.id) && this.isEnabled(item));
    return picked.includes(this.selectedFile) ? picked : [this.selectedFile];
  }

  // Cmd/Ctrl-click adds or takes away a file; Shift-click picks every file from the last
  // one clicked. Only among the files of the column the selection is in.
  // Returns whether the click was one of these.
  extendSelection(columnIndex, item, e) {
    const column = this.columns[columnIndex];
    if (!this.options.multiple || !e || !(e.metaKey || e.ctrlKey || e.shiftKey) || driveIsFolder(item)
      || !this.selectedFile || column.selectedId !== this.selectedFile.id) return false;
    const files = column.items.filter(f => !driveIsFolder(f) && this.isEnabled(f));
    let ids = this.selectedFiles().map(f => f.id);
    if (e.shiftKey) {
      const a = files.indexOf(this.selectedFile), b = files.indexOf(item);
      ids = files.slice(Math.min(a, b), Math.max(a, b) + 1).map(f => f.id);
    } else if (ids.includes(item.id)) {
      if (ids.length === 1) return true; // the last one stays
      ids = ids.filter(id => id !== item.id);
      if (item === this.selectedFile) {
        // The next one picked becomes the one the selection is anchored on
        this.selectedFile = files.find(f => ids.includes(f.id));
        column.selectedId = this.selectedFile.id;
      }
    } else {
      ids.push(item.id);
    }
    this.multiSelected = ids;
    this.render();
    return true;
  }

  async selectItem(columnIndex, item, e) {
    if (!this.isEnabled(item)) return;
    if (this.extendSelection(columnIndex, item, e)) return;
    this.multiSelected = driveIsFolder(item) ? [] : [item.id];
    this.cancelNewFolder();
    this.columns = this.columns.slice(0, columnIndex + 1);
    this.columns[columnIndex].selectedId = item.id;
    this.selectedFile = null;
    if (driveIsFolder(item)) {
      if (this.location.kind !== "folder") {
        // A folder found by Recent or Search opens as its own location
        await this.openPath([item]);
        return;
      }
      const column = { folder: item, items: null, error: null, selectedId: null };
      this.columns.push(column);
      this.recordHistory();
      this.render();
      try {
        column.items = await driveListFolder(item.id);
      } catch (error) {
        column.error = error.message;
      }
      if (this.columns.includes(column)) this.render();
    } else {
      this.selectedFile = item;
      this.recordHistory();
      this.render();
    }
  }

  // Shows only the first index + 1 columns, with nothing selected in the last
  truncateTo(index) {
    this.cancelNewFolder();
    this.columns = this.columns.slice(0, index + 1);
    this.columns[index].selectedId = null;
    this.selectedFile = null;
    this.recordHistory();
    this.render();
  }

  goUp() {
    if (this.location.kind === "folder" && this.columns.length > 1) {
      this.truncateTo(this.columns.length - 2);
    }
  }

  recordHistory() {
    const state = {
      location: this.location,
      path: this.path(),
      fileId: this.selectedFile && this.selectedFile.id
    };
    this.history = this.history.slice(0, this.historyIndex + 1);
    this.history.push(state);
    this.historyIndex = this.history.length - 1;
    if (this.location.kind === "folder") saveDrivePath(state.path);
  }

  goHistory(step) {
    const index = this.historyIndex + step;
    if (index < 0 || index >= this.history.length) return;
    this.historyIndex = index;
    const state = this.history[index];
    if (state.location.kind === "local") this.showLocal(false);
    else if (this.place(state.location.kind)) this.showPlace(state.location.kind, false);
    else if (state.location.kind === "folder") this.openPath(state.path, state.fileId, false);
    else if (state.location.kind === "recent") this.openRecent(false);
    else this.search(state.location.query, false);
  }

  refresh() {
    if (!this.location || this.location.kind === "connect") return this.start();
    if (this.location.kind === "local") return;
    const place = this.place(this.location.kind);
    if (place) return place.refresh && place.refresh();
    if (this.location.kind === "folder") {
      this.columns.forEach(c => driveInvalidateFolder(c.folder.id));
      const path = this.path();
      const last = this.columns[this.columns.length - 1];
      return this.openPath(path, last.selectedId, false);
    }
    return this.goHistory(0);
  }

  // Drops the cached listing of folderId and redraws it if it is showing
  folderChanged(folderId) {
    driveInvalidateFolder(folderId);
    if (this.path().some(f => f.id === folderId)) this.refresh();
  }

  // --- new folder ---

  startNewFolder() {
    if (!this.currentFolder()) return;
    this.newFolderColumn = this.columns.length - 1;
    this.render();
  }

  cancelNewFolder() {
    this.newFolderColumn = -1;
  }

  async createFolder(name) {
    const parent = this.currentFolder();
    this.cancelNewFolder();
    if (!name || !parent) {
      this.render();
      return;
    }
    try {
      const folder = await driveCreateFolder(name, parent.id);
      await this.openPath([...this.path(), folder]);
    } catch (error) {
      this.render();
      showDriveToast("Could not create folder: " + error.message, true);
    }
  }

  // --- rendering ---

  isEnabled(item) {
    if (driveIsFolder(item) || this.mode === "save") return true;
    const name = item.name.toLowerCase();
    if (this.options.accept && !this.options.accept.some(ext => name.endsWith(ext))) return false;
    return !this.options.canOpen || this.options.canOpen(item);
  }

  showMessage(text, isError = false) {
    this.columnsEl.innerHTML = "";
    const message = driveEl("div", "drive-message" + (isError ? " error" : ""), text);
    if (isError) message.append(this.retryButton());
    this.columnsEl.append(message);
  }

  retryButton() {
    const retry = driveEl("button", "drive-tool", "Try again");
    retry.type = "button";
    retry.addEventListener("click", async () => {
      if (await ensureDriveToken()) this.refresh();
    });
    return retry;
  }

  render() {
    // a place that is hidden now (e.g. Luma-1 in Luma-Mu mode): show This Computer instead
    const place = this.place(this.location.kind);
    if (place && place.show && !place.show()) {
      if (this.options.local) return this.showLocal();
      if (this.options.drive !== false) return this.start();
    }
    this.renderSidebar();
    this.renderPath();
    this.backBtn.disabled = this.historyIndex <= 0;
    this.forwardBtn.disabled = this.historyIndex >= this.history.length - 1;
    this.upBtn.disabled = !(this.location.kind === "folder" && this.columns.length > 1);
    this.newFolderBtn.disabled = !this.currentFolder();

    this.columnsEl.innerHTML = "";
    if (this.location.kind === "local") this.columnsEl.append(this.options.renderLocal());
    if (this.location.kind === "connect") this.columnsEl.append(this.renderConnect());
    if (place) this.columnsEl.append(place.render());
    this.columns.forEach((column, index) => this.columnsEl.append(this.renderColumn(column, index)));
    const picked = this.selectedFiles();
    if (picked.length > 1) this.columnsEl.append(this.renderPreviewMany(picked));
    else if (this.selectedFile) this.columnsEl.append(this.renderPreview(this.selectedFile));
    // Like Finder, keep the newest column in view
    this.columnsEl.scrollLeft = this.columnsEl.scrollWidth;
    if (this.options.onChange) this.options.onChange();
  }

  renderPath() {
    this.pathBar.innerHTML = "";
    const titles = { local: "This Computer", connect: "Google Drive" };
    (this.options.places || []).forEach(p => { titles[p.kind] = p.label; });
    if (titles[this.location.kind]) {
      this.pathBar.append(driveEl("span", "drive-path-item current", titles[this.location.kind]));
      return;
    }
    if (this.location.kind !== "folder") {
      this.pathBar.append(driveEl("span", "drive-path-item current", this.columns[0].title));
      return;
    }
    this.columns.forEach((column, index) => {
      if (index > 0) this.pathBar.append(driveEl("span", "drive-path-sep", "›"));
      const last = index === this.columns.length - 1;
      const crumb = driveEl("span", "drive-path-item" + (last ? " current" : ""), column.folder.name);
      if (!last) crumb.addEventListener("click", () => this.truncateTo(index));
      this.pathBar.append(crumb);
    });
  }

  renderConnect() {
    const el = driveEl("div", "drive-message");
    el.append("Connect to Google Drive to see your files.");
    const connect = driveEl("button", "drive-tool", "Connect to Google Drive");
    connect.type = "button";
    connect.addEventListener("click", async () => {
      if (await this.options.connect()) this.start(this.location.path);
    });
    el.append(connect);
    return el;
  }

  renderColumn(column, index) {
    const el = driveEl("div", "drive-column");
    if (index === this.newFolderColumn) el.append(this.renderNewFolderRow());
    if (column.error) {
      const message = driveEl("div", "drive-message error", column.error);
      message.append(this.retryButton());
      el.append(message);
      return el;
    }
    if (!column.items) {
      el.append(driveEl("div", "drive-message", "Loading…"));
      return el;
    }
    if (!column.items.length && index !== this.newFolderColumn) {
      el.append(driveEl("div", "drive-message", "No items"));
    }
    const picked = this.selectedFiles();
    column.items.forEach(item => {
      const folder = driveIsFolder(item);
      const enabled = this.isEnabled(item);
      const dimmed = !enabled || (this.mode === "save" && !folder);
      const row = driveEl("div", "drive-row"
        + (item.id === column.selectedId || picked.includes(item) ? " selected" : "")
        + (dimmed ? " dimmed" : ""));
      row.title = item.name;
      row.innerHTML = folder ? DRIVE_ICON_FOLDER : DRIVE_ICON_FILE;
      row.append(driveEl("span", "drive-row-name", item.name));
      if (folder) row.append(driveEl("span", "drive-row-chevron", "›"));
      if (enabled) {
        row.addEventListener("click", (e) => this.selectItem(index, item, e));
        // Shift-click picks files, not the text of the rows between
        row.addEventListener("mousedown", (e) => { if (e.shiftKey) e.preventDefault(); });
        if (!folder) row.addEventListener("dblclick", () => this.openFile(item));
      }
      el.append(row);
    });
    return el;
  }

  renderNewFolderRow() {
    const row = driveEl("div", "drive-row selected");
    row.innerHTML = DRIVE_ICON_FOLDER;
    const input = driveEl("input", "drive-rename");
    input.value = "untitled folder";
    input.addEventListener("keydown", e => {
      e.stopPropagation();
      if (e.key === "Enter") this.createFolder(input.value.trim());
      if (e.key === "Escape") {
        e.preventDefault();
        this.cancelNewFolder();
        this.render();
      }
    });
    input.addEventListener("blur", () => {
      if (this.newFolderColumn >= 0) this.createFolder(input.value.trim());
    });
    row.append(input);
    setTimeout(() => { input.focus(); input.select(); });
    return row;
  }

  renderPreview(file) {
    const el = driveEl("div", "drive-column drive-preview");
    const icon = driveEl("div", "drive-preview-icon");
    icon.innerHTML = DRIVE_ICON_FILE;
    el.append(icon, driveEl("div", "drive-preview-name", file.name));
    const details = [
      ["Size", driveFormatSize(file.size)],
      ["Modified", file.modifiedTime ? new Date(file.modifiedTime).toLocaleString() : ""]
    ];
    details.forEach(([label, value]) => {
      if (!value) return;
      const line = driveEl("div", "drive-preview-detail");
      line.append(driveEl("span", null, label), driveEl("span", null, value));
      el.append(line);
    });
    return el;
  }

  renderPreviewMany(files) {
    const el = driveEl("div", "drive-column drive-preview");
    const icon = driveEl("div", "drive-preview-icon");
    icon.innerHTML = DRIVE_ICON_FILE;
    el.append(icon, driveEl("div", "drive-preview-name", `${files.length} files`));
    const total = files.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
    if (total) {
      const line = driveEl("div", "drive-preview-detail");
      line.append(driveEl("span", null, "Size"), driveEl("span", null, driveFormatSize(String(total))));
      el.append(line);
    }
    return el;
  }

  openFile(file) {
    if (this.mode !== "save" && this.isEnabled(file) && this.options.onOpen) this.options.onOpen(file);
  }

  // --- keyboard ---

  onKeyDown(e) {
    // The column holding the current selection
    let active = -1;
    this.columns.forEach((c, i) => { if (c.selectedId) active = i; });
    const column = this.columns[Math.max(active, 0)];
    const enabledItems = column && column.items ? column.items.filter(item => this.isEnabled(item)) : [];
    const current = column && enabledItems.findIndex(item => item.id === column.selectedId);

    if (e.key === "ArrowUp" && (e.metaKey || e.ctrlKey)) {
      this.goUp();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!enabledItems.length) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      const next = current < 0 ? 0 : Math.min(Math.max(current + step, 0), enabledItems.length - 1);
      this.selectItem(Math.max(active, 0), enabledItems[next]);
    } else if (e.key === "ArrowRight") {
      const next = this.columns[active + 1];
      const first = next && next.items && next.items.find(item => this.isEnabled(item));
      if (active >= 0 && first) this.selectItem(active + 1, first);
    } else if (e.key === "ArrowLeft") {
      if (active > 0) this.truncateTo(active);
    } else if (e.key === "Enter" && this.selectedFile) {
      const picked = this.selectedFiles();
      if (picked.length > 1 && this.options.onOpenFiles) this.options.onOpenFiles(picked);
      else this.openFile(this.selectedFile);
    } else {
      return;
    }
    e.preventDefault();
  }
}

// --- Load/Save dialog: This Computer or Google Drive ---

const STORAGE_LOCATION_KEY = "storageLocation"; // "local" or "drive", the last one used

function lastStorageLocation() {
  try { return localStorage.getItem(STORAGE_LOCATION_KEY); } catch (e) { return null; } // private mode
}

// options:
//   mode: "open" or "save"
//   title
//   accept: openable file extensions (open); canOpen(file): see DriveBrowser
//   actionLabel: the button that opens the file (open; default "Open")
//   defaultName: the name field (save)
//   formats: [{label, extensions}] the save can write; a menu when more than one.
//     Every extension of the chosen format is written, and checked for files it would replace.
//   drive: false for This Computer only (no Google Drive)
//   isConnected(), connect(): whether there is a Drive token, and getting one
//   startLocal: start on This Computer; startPath: start in this Drive folder path
//     (default: wherever the last load or save went)
//   onBrowseAll(choice): adds "Browse all of Drive"; the dialog closes first (open).
//     choice: the choice menu's value, so the file picked there opens the same way
//   multiple: several files can be picked (open); the result also has files or localFiles
//   choice: {label, options: [{value, label}], value, note}: a menu of how to open it (open),
//     with the note to its right;
//     the result's choice is the one picked
// Resolves to null if cancelled, or
//   open: {file} (Drive) or {localFile} (a File)
//   save: {format, name} plus {local: true}, or {folder, existing} for Drive,
//     where existing maps each extension to the id of the file it replaces
function openStorageDialog(options) {
  return new Promise(resolve => {
    const overlay = driveEl("div", "drive-dialog-overlay");
    const dialog = driveEl("div", "drive-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-label", options.title);
    dialog.append(driveEl("div", "drive-dialog-title", options.title));
    overlay.append(dialog);

    const save = options.mode === "save";
    const formats = options.formats || [];
    const allExtensions = [...new Set(formats.flatMap(f => f.extensions))];
    let format = formats[0];
    let nameInput = null;
    let filledFromId = null;
    let choiceSelect = null;
    const finish = (result) => {
      if (result && choiceSelect) result.choice = choiceSelect.value;
      if (result) {
        try { localStorage.setItem(STORAGE_LOCATION_KEY, browser.location.kind === "local" ? "local" : "drive"); } catch (e) { /* private mode */ }
      }
      overlay.remove();
      document.removeEventListener("keydown", onKey);
      resolve(result);
    };
    // Text fields and the replace sheet handle their own Escape and stop it here
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(null);
      }
    };

    const browserHost = driveEl("div", "drive-dialog-browser");
    const footer = driveEl("div", "drive-dialog-footer");
    const primary = driveEl("button", "drive-primary", save ? "Save" : (options.actionLabel || "Open"));
    primary.type = "button";
    const cancel = driveEl("button", "drive-tool", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => finish(null));

    const isLocal = () => browser.location && browser.location.kind === "local";
    const chooseFile = async () => {
      const picked = await chooseLocalFile(options.accept || [], !!options.multiple);
      if (options.multiple && picked) finish({ localFile: picked[0], localFiles: picked });
      else if (picked) finish({ localFile: picked });
    };
    // Several files can be loaded: how to pick them, under the Drive browser
    // (This Computer says so in its own text)
    const modKey = /Mac|iPhone|iPad/.test(navigator.platform) ? "Cmd" : "Ctrl";
    const multiHint = driveEl("div", "drive-multi-hint", `To load several files, ${modKey}-click or Shift-click them.`);
    multiHint.hidden = true;
    const updatePrimary = () => {
      if (save) primary.disabled = !nameInput.value.trim() || !(isLocal() || browser.currentFolder());
      else primary.disabled = !isLocal() && !browser.selectedFile;
      multiHint.hidden = !options.multiple || save || !browser.location || ["local", "connect"].includes(browser.location.kind);
    };
    const renderLocal = () => {
      const el = driveEl("div", "drive-local");
      if (save) {
        el.append(driveEl("div", null, format.extensions.length > 1
          ? "Save asks for a folder on this computer and saves " + format.extensions.map(ext => "“" + (nameInput.value.trim() || "Untitled") + ext + "”").join(" and ") + " in it."
          : "Save asks where to put it on this computer."));
      } else {
        el.append(driveEl("div", null, options.multiple
          ? `Choose one or more files on this computer. To load several, select them all in the file chooser (${modKey}-click or Shift-click).`
          : "Choose a file on this computer."));
        const choose = driveEl("button", "drive-tool", options.multiple ? "Choose Files" : "Choose File");
        choose.type = "button";
        choose.addEventListener("click", chooseFile);
        el.append(choose);
      }
      return el;
    };

    const browser = new DriveBrowser(browserHost, {
      mode: options.mode,
      accept: options.accept,
      canOpen: options.canOpen,
      local: true,
      drive: options.drive,
      isConnected: options.isConnected,
      connect: options.connect,
      renderLocal,
      multiple: !!options.multiple,
      onOpen: (file) => finish({ file }),
      onOpenFiles: (files) => finish({ file: files[0], files }),
      onChange: () => {
        if (save && browser.selectedFile && browser.selectedFile.id !== filledFromId) {
          // Clicking an existing file fills in its name, to replace it
          nameInput.value = stripExtension(browser.selectedFile.name, allExtensions);
        }
        filledFromId = browser.selectedFile && browser.selectedFile.id;
        updatePrimary();
      },
      onBrowseAll: options.onBrowseAll && (() => {
        const choice = choiceSelect ? choiceSelect.value : undefined;
        finish(null);
        options.onBrowseAll(choice);
      })
    });

    if (save) {
      const label = driveEl("label", "drive-save-as", "Save As");
      nameInput = driveEl("input", "drive-save-name");
      nameInput.value = stripExtension(options.defaultName || "Untitled", allExtensions);
      nameInput.addEventListener("input", () => {
        updatePrimary();
        if (isLocal()) browser.render();
      });
      nameInput.addEventListener("keydown", e => {
        e.stopPropagation();
        if (e.key === "Enter" && !primary.disabled) primary.click();
        if (e.key === "Escape") finish(null);
      });
      label.append(nameInput);
      footer.append(label);
      if (formats.length > 1) {
        const formatLabel = driveEl("label", "drive-save-as", "Format");
        const select = driveEl("select", "drive-format");
        formats.forEach((f, i) => select.append(new Option(f.label, String(i))));
        select.addEventListener("change", () => {
          format = formats[Number(select.value)];
          if (isLocal()) browser.render();
        });
        select.addEventListener("keydown", e => e.stopPropagation());
        formatLabel.append(select);
        footer.append(formatLabel);
      }
    }
    if (!save && options.choice) {
      const choiceLabel = driveEl("label", "drive-save-as", options.choice.label);
      choiceSelect = driveEl("select", "drive-format drive-load-choice");
      options.choice.options.forEach(o => choiceSelect.append(new Option(o.label, o.value)));
      choiceSelect.value = options.choice.value || options.choice.options[0].value;
      choiceSelect.addEventListener("keydown", e => e.stopPropagation());
      choiceLabel.append(choiceSelect);
      footer.append(choiceLabel);
      if (options.choice.note) footer.append(driveEl("span", "drive-choice-note", options.choice.note));
    }
    footer.append(driveEl("span", "drive-spacer"), cancel, primary);
    dialog.append(browserHost, multiHint, footer);

    primary.addEventListener("click", async () => {
      if (!save) {
        if (isLocal()) chooseFile();
        else if (browser.selectedFile) {
          const files = browser.selectedFiles();
          finish(files.length > 1 ? { file: files[0], files } : { file: browser.selectedFile });
        }
        return;
      }
      const name = stripExtension(nameInput.value.trim(), allExtensions);
      if (!name) return;
      if (isLocal()) {
        finish({ local: true, name, format });
        return;
      }
      const folder = browser.currentFolder();
      if (!folder) return;
      // Files this save would overwrite, as Finder asks before replacing
      const items = await driveListFolder(folder.id).catch(() => []);
      const existing = {};
      format.extensions.forEach(ext => {
        const match = items.find(f => !driveIsFolder(f) && f.name.toLowerCase() === (name + ext).toLowerCase());
        if (match) existing[ext] = match.id;
      });
      const replacing = Object.keys(existing).map(ext => name + ext);
      if (replacing.length && !(await confirmReplace(dialog, replacing, folder.name))) return;
      finish({ folder, name, existing, format });
    });

    document.body.append(overlay);
    document.addEventListener("keydown", onKey);
    primary.disabled = true;
    // Start where asked, else where the last load or save went; This Computer until Drive has been used
    const last = lastStorageLocation();
    const connected = !options.isConnected || options.isConnected();
    if (options.drive === false || options.startLocal) browser.showLocal();
    else if (options.startPath && options.startPath.length) browser.start(options.startPath);
    else if (last === "local" || (!last && !connected)) browser.showLocal();
    else browser.start();
    if (save) {
      nameInput.focus();
      nameInput.select();
    } else {
      browser.root.focus();
    }
  });
}

// The browser's file chooser; resolves to the chosen File, or never if cancelled
// Resolves to the File chosen, or with multiple, an array of the Files (null if none)
function chooseLocalFile(accept, multiple = false) {
  return new Promise(resolve => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept.join(",");
    input.multiple = multiple;
    input.onchange = () => resolve(multiple ? (input.files.length ? Array.from(input.files) : null) : input.files[0] || null);
    input.click();
  });
}

function stripExtension(name, extensions = []) {
  const ext = extensions.find(e => name.toLowerCase().endsWith(e));
  return ext ? name.slice(0, -ext.length) : name;
}

// A sheet inside the dialog asking whether to replace existing files
function confirmReplace(dialog, names, folderName) {
  return new Promise(resolve => {
    const sheet = driveEl("div", "drive-sheet");
    const quoted = names.map(n => `“${n}”`).join(" and ");
    sheet.append(driveEl("div", "drive-sheet-title",
      `${quoted} already ${names.length > 1 ? "exist" : "exists"} in “${folderName}”. Do you want to replace ${names.length > 1 ? "them" : "it"}?`));
    const buttons = driveEl("div", "drive-sheet-buttons");
    const done = (answer) => {
      sheet.remove();
      resolve(answer);
    };
    const cancel = driveEl("button", "drive-tool", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => done(false));
    const replace = driveEl("button", "drive-primary", "Replace");
    replace.type = "button";
    replace.addEventListener("click", () => done(true));
    sheet.addEventListener("keydown", e => {
      e.stopPropagation();
      if (e.key === "Escape") done(false);
    });
    buttons.append(cancel, replace);
    sheet.append(buttons);
    dialog.append(sheet);
    cancel.focus();
  });
}

// A short message at the bottom of the window, for loads and saves started outside the Librarian
function showDriveToast(message, isError = false) {
  const toast = driveEl("div", "drive-toast" + (isError ? " error" : ""), message);
  document.body.append(toast);
  setTimeout(() => toast.remove(), isError ? 6000 : 3500);
}
