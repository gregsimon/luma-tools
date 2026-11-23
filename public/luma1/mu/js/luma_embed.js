// Bridge for the Luma Tools shell (../index.html), which hosts this editor in Luma-Mu mode.
// The shell's Librarian uses it to open Drive files here and to save this editor's sound and bank.
window.LumaMuBridge = Object.freeze({
  importFile(arrayBuffer, filename) {
    return importFiles([new File([arrayBuffer], filename)]);
  },
  hasEditorSound() {
    return !!editorSound;
  },
  // The current selection as it would be added to a slot (pitch applied), as ROM bytes and WAV.
  editorFiles() {
    if (!editorSound) throw new Error('No sound in the Luma-Mu editor.');
    const rendered = renderEditorSelection(false);
    const name = withoutExtension(de('sample_name_mu').value || sampleName);
    const wav = wavBytes(LumaSound.fromBytes(rendered.bytes, rendered.rate).pcm, rendered.rate);
    return { name, bin: rendered.bytes, wav };
  },
  bankZip() {
    return buildBankZip();
  },
  bankRom() {
    return buildMuRomBank();
  },
  // Default file names for the shell's Save dialog
  defaultNames() {
    return {
      bank: cleanName(de('bank_name_mu').value, 'Untitled'),
      sample: withoutExtension(de('sample_name_mu').value || sampleName)
    };
  },
  // Embedded in the shell: Load and Save (sample and bank) open the shell's dialog
  // (this computer or Google Drive), in place of this editor's own buttons
  useShellStorage() {
    document.querySelectorAll('.shell-storage').forEach(button => { button.hidden = false; });
    document.querySelectorAll('.own-storage').forEach(button => { button.hidden = true; });
  },
  stop() {
    stopPlayingSound();
  },
  // This editor's work as a project (as Save Project makes it), for the shell's autosave;
  // null when there's nothing in it
  async projectBytes() {
    if (!editorSound && !bank.some(slot => slot.sampleLength)) return null;
    return createProjectZip().generateAsync({ type: 'uint8array', compression: 'STORE' });
  },
  // Its controls' settings, and putting them back (../js/luma_settings.js)
  settings() {
    return settingsSnapshot();
  },
  applySettings(json) {
    settingsApply(json);
  },
});

// The shell talks to this editor with postMessage rather than by reaching into this window:
// opened from disk (file://), every file is its own origin and direct access is blocked.
// Request:  {lumaMu:'call', id, method, args}   Reply: {lumaMu:'result', id, ok, value|error}
// Sent once this editor is ready: {lumaMu:'ready'}
(function () {
  if (window.parent === window) return;
  const fromDisk = location.protocol === 'file:';
  const target = fromDisk ? '*' : location.origin; // a file:// origin is "null" and can't be named
  window.addEventListener('message', async event => {
    if (event.source !== window.parent || (!fromDisk && event.origin !== location.origin)) return;
    const msg = event.data;
    if (!msg || msg.lumaMu !== 'call') return;
    let reply;
    try {
      const fn = window.LumaMuBridge[msg.method];
      if (typeof fn !== 'function') throw new Error('Unknown request ' + msg.method);
      reply = { lumaMu: 'result', id: msg.id, ok: true, value: await fn(...(msg.args || [])) };
    } catch (error) {
      reply = { lumaMu: 'result', id: msg.id, ok: false, error: error.message || String(error) };
    }
    window.parent.postMessage(reply, target);
  });
  // Requests to the shell: {lumaMu:'shell', action}
  window.shellRequest = action => window.parent.postMessage({ lumaMu: 'shell', action }, target);
  // The work changed, so the shell keeps it (its autosave): {lumaMu:'changed'}. Every edit
  // starts with pushUndo, a control (a Drum Synth or pitch slider, a name) ends with change,
  // and a toggle is clicked.
  let changeTimer = null;
  const changed = () => {
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => window.parent.postMessage({ lumaMu: 'changed' }, target), 300);
  };
  const pushUndoFirst = window.pushUndo;
  window.pushUndo = function (...args) { const result = pushUndoFirst.apply(this, args); changed(); return result; };
  document.addEventListener('change', changed);
  document.addEventListener('click', e => { if (e.target.closest('button, input[type="button"]')) changed(); }, true);
  // A drag here near the window's edge scrolls the shell's page (it scrolls, not this frame)
  document.addEventListener('dragover', e => window.parent.postMessage({ lumaMu: 'dragY', y: e.clientY }, target), true);
  for (const type of ['dragend', 'drop']) document.addEventListener(type, () => window.parent.postMessage({ lumaMu: 'dragEnd' }, target), true);
  // Its height, whenever it changes (a section opens, the window narrows): the shell
  // sizes the frame to show all of it  {lumaMu:'height', height}
  const sendHeight = () => {
    const main = document.querySelector('main');
    if (main) window.parent.postMessage({ lumaMu: 'height', height: main.getBoundingClientRect().bottom + window.scrollY }, target);
  };
  window.addEventListener('load', () => new ResizeObserver(sendHeight).observe(document.querySelector('main')));
  // body onload (luma1_init) runs after this listener, so announce on the next tick
  window.addEventListener('load', () => setTimeout(() => window.parent.postMessage({ lumaMu: 'ready' }, target)));
})();
