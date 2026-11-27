// Device actions are explicit. One transfer owns the port and both controls.
let picoOperationInProgress = false;

function setPicoROMBusy(busy) {
  picoOperationInProgress = busy;
  for (const id of ['read_picorom', 'program_picorom', 'usb_boot_picorom']) {
    const button = de(id);
    if (button) button.disabled = busy;
  }
}

async function uploadToPicoROMClicked() {
  if (picoOperationInProgress) return;
  setPicoROMBusy(true);
  try {
    // Export and programming use the same committed bytes, in physical slot order.
    const rom = buildMuRomBank();
    const name = de('bank_name_mu').value.trim() || 'Untitled';
    showMessage('Choose the PicoROM to program.');
    await window.PicoROM.upload(rom.buffer, (written, total) => {
      showMessage(`Programming PicoROM: ${Math.floor(written / total * 100)}%`);
    }, name);
    showMessage('PicoROM programming complete.');
  } catch (error) {
    showMessage(`PicoROM programming failed: ${error.message}`, true);
  } finally {
    setPicoROMBusy(false);
  }
}

async function readFromPicoROMClicked() {
  if (picoOperationInProgress) return;
  setPicoROMBusy(true);
  try {
    invalidateImports();
    const generation = editorImportGeneration;
    showMessage('Choose the PicoROM to read.');
    const image = await window.PicoROM.readImage((read, total) => {
      if (generation === editorImportGeneration) {
        showMessage(`Reading PicoROM: ${Math.floor(read / total * 100)}%`);
      }
    });
    // A newer import, edit or clear always wins over an unfinished hardware read.
    if (generation !== editorImportGeneration) return;
    if (image.byteLength !== 131072 && image.byteLength !== 262144) {
      throw new Error('Expected a complete 128 KiB bank or 256 KiB image.');
    }
    // Use the normal transactional importer, including the 256 KiB half chooser.
    await importFiles([new File([image], 'PicoROM.bin')]);
  } catch (error) {
    showMessage(`PicoROM read failed: ${error.message}`, true);
  } finally {
    setPicoROMBusy(false);
  }
}

// PicoROM FW Update Mode (Advanced section): restarts the PicoROM into the RP2040's USB boot mode, where it shows up as the
// RPI-RP2 drive and takes a new firmware (.uf2): to switch it between the DAC firmware and the
// PicoROM ROM firmware. A warning comes first; nothing is sent unless it's confirmed.
async function usbBootPicoROMClicked() {
  if (picoOperationInProgress) return;
  const dialog = de('usb_boot_dialog');
  const confirmed = await new Promise((resolve) => {
    dialog.returnValue = '';
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'boot'), { once: true });
    dialog.showModal();
  });
  if (!confirmed) { showMessage('PicoROM firmware update mode canceled.'); return; }
  setPicoROMBusy(true);
  try {
    showMessage('Choose the PicoROM to put in firmware update mode.');
    const name = await window.PicoROM.usbBoot();
    showMessage(`${name ? `PicoROM "${name}"` : 'The PicoROM'} is in firmware update mode. ` +
      'It shows up as the RPI-RP2 drive: copy the .uf2 firmware you want onto it (the DAC firmware, or the PicoROM ROM firmware). ' +
      'It restarts by itself once the copy is done.');
  } catch (error) {
    if (error && error.name === 'NotFoundError') showMessage('PicoROM firmware update mode canceled: no PicoROM was chosen.');
    else showMessage(`PicoROM firmware update mode failed: ${error.message}`, true);
  } finally {
    setPicoROMBusy(false);
  }
}
