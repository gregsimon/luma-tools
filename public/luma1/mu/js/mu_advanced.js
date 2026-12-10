// Luma-Mu Advanced tab (mu/advanced.html): PicoROM FW Update Mode.
// Restarts the PicoROM into the RP2040's USB boot mode, where it shows up as the RPI-RP2 drive and
// takes a new firmware (.uf2). It works from the PicoROM ROM firmware and the PicoROM MIDI firmware,
// which both speak the PicoROM serial protocol; the DAC firmware has no serial port (USB–GND jumper).
// A warning comes first; nothing is sent unless it's confirmed.
'use strict';

let usbBootBusy = false;

function showMessage(text, error = false) {
  const status = document.getElementById('app_status');
  status.textContent = text;
  status.classList.toggle('error', error);
}

async function usbBootPicoROMClicked() {
  if (usbBootBusy) return;
  const dialog = document.getElementById('usb_boot_dialog');
  const confirmed = await new Promise((resolve) => {
    dialog.returnValue = '';
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'boot'), { once: true });
    dialog.showModal();
  });
  if (!confirmed) { showMessage('PicoROM firmware update mode canceled.'); return; }
  const button = document.getElementById('usb_boot_picorom');
  usbBootBusy = true;
  button.disabled = true;
  try {
    showMessage('Choose the PicoROM to put in firmware update mode.');
    const name = await window.PicoROM.usbBoot();
    showMessage(`${name ? `PicoROM "${name}"` : 'The PicoROM'} is in firmware update mode. ` +
      'It shows up as the RPI-RP2 drive: copy the .uf2 firmware you want onto it. ' +
      'It restarts by itself once the copy is done.');
  } catch (error) {
    if (error && error.name === 'NotFoundError') showMessage('PicoROM firmware update mode canceled: no PicoROM was chosen.');
    else showMessage(`PicoROM firmware update mode failed: ${error.message}`, true);
  } finally {
    usbBootBusy = false;
    button.disabled = false;
  }
}
