// File handling, drag & drop, and export functions

// Pattern RAM in bank ZIPs: an 8 KB Luma-1 pattern RAM image (.bin, or .syx) may sit next to
// BANKNAME.TXT. It is loaded into the Pattern Editor with the samples, and Export Bank as Zip
// writes the current pattern RAM there (under the name it came with, or "<bank name>_ram.bin").
let ram_file_name = "";
const RAM_MAGIC_OFFSET = 0x35, RAM_MAGIC = 0x5A;   // set in every Luma-1 / LM-1 pattern RAM image

// Skip macOS clutter: __MACOSX/ resource forks and dot files (.DS_Store, ._name)
function zipEntryIsJunk(path) {
  const base = path.split("/").pop();
  return path.startsWith("__MACOSX/") || base[0] === ".";
}

function bankIdForName(name) {
  for (let i = 0; i < luma1_slot_names.length; i++) {
    if (name === luma1_slot_names[i]) return i;
  }
  for (let i = 0; i < lumamu_slot_names.length; i++) {
    if (name === lumamu_slot_names[i]) return i;
  }
  return -1;
}

// The .bin a bank zip holds for a slot: the sound without the Luma-1's
// padding (original_binary), as long as that is still what the slot plays;
// otherwise (a hi-hat flattened since, say) the slot's sound itself
function slotBinBytes(slot) {
  if (!slot.sampleData || !slot.sampleLength) return null;
  const sound = slot.sampleData.subarray(0, slot.sampleLength);
  const original = slot.original_binary && new Uint8Array(slot.original_binary);
  if (original && original.length && original.length <= sound.length) {
    let same = true;
    for (let i = 0; i < sound.length && same; i++) same = sound[i] === (i < original.length ? original[i] : 0);
    if (same) return original.slice();
  }
  return sound.slice();
}

// A bank zip has a .bin (the Luma's own bytes, exact) and a .wav for each
// slot. The .bin is used unless it isn't the same length as the .wav: banks
// saved before 2026-11-01 could have the whole original file in the .bin of
// a slot that held only part of it (a chopped sound, a selection), while the
// .wav had the part.
function useSlotFiles(slotFiles) {
  for (const [bankId, files] of Object.entries(slotFiles)) {
    const { bin, wav } = files;
    const useWav = wav && (!bin || bin.sampleData.length !== wav.sampleData.length);
    const slot = bank[bankId];
    if (useWav) {
      slot.name = wav.name;
      slot.sampleData = wav.sampleData;
      slot.sample_rate = wav.rate;
      slot.original_binary = wav.sampleData.slice().buffer;
    } else {
      slot.name = bin.name;
      slot.sampleData = bin.sampleData;
      slot.original_binary = cloneArrayBuffer(bin.data);
      if (wav) slot.sample_rate = wav.rate;
    }
    slot.sampleLength = slot.sampleData.length;
  }
}

function droppedFileLoadedZip(event) {
  var droppedZip = new JSZip();
  droppedZip.loadAsync(event.target.result).then(function (zip) {
    var bank_path_prefix = "";
    var found_bank = false;
    for (const [key, value] of Object.entries(zip.files)) {
      if (!value.dir && !zipEntryIsJunk(value.name)) {
        if (value.name.split("/").pop().toUpperCase() === "BANKNAME.TXT") {
          found_bank = true;
          bank_path_prefix = value.name.slice(0, -12);
          break;
        }
      }
    }

    if (found_bank == false) {
      alert("Zip archive contains no folder with the file BANKNAME.TXT");
      finishImporting();
      return;
    }

    // Collect all file loading promises
    var filePromises = [];
    var slotFiles = {}; // bankId -> {bin, wav}: a slot's .bin and .wav, chosen between below

    // Read bank name from BANKNAME.TXT
    var bankNamePromise = droppedZip.file(bank_path_prefix + "BANKNAME.TXT").async("string").then(function (content) {
      const name = content.trim();
      if (name) {
        bank_name = name;
        const bankNameField = (current_mode === "luma1") ? "bank_name" : "bank_name_mu";
        const bnInput = document.getElementById(bankNameField);
        if (bnInput) bnInput.value = name;
      }
    });
    filePromises.push(bankNamePromise);

    // Pattern RAM next to BANKNAME.TXT (Luma-1 only)
    if (current_mode === "luma1") {
      const ramEntries = Object.values(zip.files).filter(f => !f.dir && !zipEntryIsJunk(f.name) &&
        f.name.startsWith(bank_path_prefix) && !f.name.slice(bank_path_prefix.length).includes("/") &&
        /\.(bin|syx)$/i.test(f.name));
      if (ramEntries.length) {
        filePromises.push(loadRamFromZip(ramEntries));
      }
    }

    for (const [key, value] of Object.entries(zip.files)) {
      if (!value.dir) {
        if (value.name.slice(0, bank_path_prefix.length) != bank_path_prefix) {
          continue;
        }
        var name = value.name.slice(bank_path_prefix.length);
        var tokens = name.split("/");
        var bankId = bankIdForName(tokens[0]);
        if (bankId >= 0) {
          if (tokens[1][0] == ".") continue;
          (function (bankId, filename) {
            var filePromise = droppedZip.file(value.name).async("ArrayBuffer").then(function (data) {
              bank[bankId].name = filename;
              const fileext = filename.slice(-4).toLowerCase();
              const fileext5 = filename.slice(-5).toLowerCase();
              if (fileext === ".wav") {
                const wavFile = new wav(data);
                if (wavFile.readyState === wavFile.DONE) {
                  const sRate = wavFile.sampleRate;
                  const numChannels = wavFile.numChannels;
                  const bitsPerSample = wavFile.bitsPerSample;
                  const dataOffset = wavFile.dataOffset;
                  const dataLength = wavFile.dataLength;
                  const numFrames = dataLength / (bitsPerSample / 8) / numChannels;
                  
                  const audioBuffer = actx.createBuffer(1, numFrames, sRate);
                  const channelData = audioBuffer.getChannelData(0);
                  const dataView = new DataView(data, dataOffset, dataLength);
                  
                  if (bitsPerSample === 8) {
                    for (let i = 0; i < numFrames; i++) {
                      if (numChannels === 1) channelData[i] = (dataView.getUint8(i) - 128) / 128.0;
                      else channelData[i] = ((dataView.getUint8(i * 2) - 128) + (dataView.getUint8(i * 2 + 1) - 128)) / 2 / 128.0;
                    }
                  } else if (bitsPerSample === 16) {
                    for (let i = 0; i < numFrames; i++) {
                      if (numChannels === 1) channelData[i] = dataView.getInt16(i * 2, true) / 32768.0;
                      else channelData[i] = (dataView.getInt16(i * 4, true) + dataView.getInt16(i * 4 + 2, true)) / 2 / 32768.0;
                    }
                  } else if (bitsPerSample === 24) {
                    for (let i = 0; i < numFrames; i++) {
                      const offset = i * 3 * numChannels;
                      let left = dataView.getUint8(offset) | (dataView.getUint8(offset + 1) << 8) | (dataView.getUint8(offset + 2) << 16);
                      if (left & 0x800000) left |= ~0xFFFFFF;
                      if (numChannels === 1) channelData[i] = left / 8388608.0;
                      else {
                        let right = dataView.getUint8(offset + 3) | (dataView.getUint8(offset + 4) << 8) | (dataView.getUint8(offset + 5) << 16);
                        if (right & 0x800000) right |= ~0xFFFFFF;
                        channelData[i] = (left + right) / 2 / 8388608.0;
                      }
                    }
                  } else if (bitsPerSample === 32) {
                    for (let i = 0; i < numFrames; i++) {
                      if (numChannels === 1) channelData[i] = dataView.getInt32(i * 4, true) / 2147483648.0;
                      else channelData[i] = (dataView.getInt32(i * 8, true) + dataView.getInt32(i * 8 + 4, true)) / 2 / 2147483648.0;
                    }
                  }
                  
                  // Which of a slot's .wav and .bin to use is decided once both are read
                  slotFiles[bankId] = slotFiles[bankId] || {};
                  slotFiles[bankId].wav = { name: filename, sampleData: fitToSlot(bankId, createBytesFromAudioBuffer(audioBuffer)), rate: sRate };
                  return Promise.resolve();
                }
              }

              if (fileext === ".aif" || fileext === ".mp3" || fileext5 === ".aiff") {
                return new Promise(function(resolve) {
                  // Use a temporary AudioContext to avoid resampling to 12000Hz
                  let decodeCtx;
                  try {
                    decodeCtx = new classAudioContext();
                  } catch (e) {
                    decodeCtx = actx;
                  }
                  decodeCtx.decodeAudioData(data, function (buf) {
                    const sampleData = fitToSlot(bankId, createBytesFromAudioBuffer(buf));
                    bank[bankId].sampleData = sampleData;
                    bank[bankId].sampleLength = sampleData.length;
                    bank[bankId].sample_rate = buf.sampleRate;
                    if (decodeCtx && decodeCtx !== actx && typeof decodeCtx.close === 'function') decodeCtx.close();
                    resolve();
                  }, function(error) {
                    console.error("Error decoding audio for slot", bankId, error);
                    if (decodeCtx && decodeCtx !== actx && typeof decodeCtx.close === 'function') decodeCtx.close();
                    resolve();
                  });
                });
              } else if (fileext5 === ".flac") {
                return new Promise(function(resolve) {
                  const flacDecoder = new flac(data);
                  flacDecoder.decode(function(buf) {
                    if (buf) {
                      const sampleData = fitToSlot(bankId, createBytesFromAudioBuffer(buf));
                      bank[bankId].sampleData = sampleData;
                      bank[bankId].sampleLength = sampleData.length;
                      bank[bankId].sample_rate = buf.sampleRate;
                    }
                    resolve();
                  });
                });
              } else if (fileext === ".bin") {
                slotFiles[bankId] = slotFiles[bankId] || {};
                slotFiles[bankId].bin = { name: filename, data, sampleData: fitToSlot(bankId, convert_8b_ulaw_to_bytes(data)) };
                return Promise.resolve();
              }
              return Promise.resolve();
            });
            filePromises.push(filePromise);
          })(bankId, tokens[1]);
        }
      }
    }

    // Wait for all files to load, then redraw waveforms once
    Promise.all(filePromises).then(function() {
      currentDropZone = null;
      useSlotFiles(slotFiles);

      // Update sample rate picker if we found at least one audio file with a standard rate
      const firstAudioSlot = bank.find(s => s.sampleData && s.sample_rate);
      if (firstAudioSlot) {
        const picker = document.getElementById('sample_rate_picker');
        if (picker) {
          const sRate = firstAudioSlot.sample_rate;
          if ([12000, 24000, 44100, 48000].includes(sRate)) {
            picker.value = sRate.toString();
          }
        }
      }

      if (typeof redrawAllWaveforms === 'function') redrawAllWaveforms();
      if (typeof updateStatusBar === 'function') updateStatusBar();
      finishImporting();
    }).catch(function(error) {
      currentDropZone = null;
      console.error("Error loading bank files:", error);
      if (typeof redrawAllWaveforms === 'function') redrawAllWaveforms();
      finishImporting();
    });
  });
}

// Load the first entry that is a valid pattern RAM image into the Pattern Editor
async function loadRamFromZip(entries) {
  for (const entry of entries) {
    const bytes = await entry.async("uint8array");
    const fname = entry.name.split("/").pop();
    let ram;
    try { ram = (typeof seqParseRamFile === "function") ? seqParseRamFile(bytes) : null; } catch (e) { ram = null; }
    if (!ram || ram.length !== 8192 || ram[RAM_MAGIC_OFFSET] !== RAM_MAGIC) {
      console.warn(`Bank ZIP: ${fname} is not a Luma-1 pattern RAM image, skipped`);
      continue;
    }
    // the whole file: a patterns file's settings (BPM, voices) come with it
    if (typeof seqLoadBinFile === "function") seqLoadBinFile(bytes, fname);
    else ram_dump = ram;
    ram_file_name = fname.replace(/\.syx$/i, ".bin");   // exported as the raw 8 KB image
    if (entries.length > 1) console.warn(`Bank ZIP: several .bin files next to BANKNAME.TXT; loaded ${fname}`);
    if (typeof seqShowStatus === "function") seqShowStatus(`Pattern RAM loaded from the bank ZIP: ${fname}`);
    return;
  }
}

function droppedFileLoadedBIN(event) {
  binaryFileOriginal = event.target.result;
  binaryFileRaw = event.target.result;
  const bf = document.getElementById("binaryFormat");
  if (bf) bf.removeAttribute("disabled");
  // Read it the way it was most likely written; the menu can still change it
  binaryFormat = detectBinaryFormat(new Uint8Array(binaryFileRaw));
  if (bf) bf.value = binaryFormat;
  interpretBinaryFile();
}

function droppedFileLoadedRomMu(event) {
  const SLOT_SIZE = 16384;
  const NUM_SLOTS = 8;
  const TOTAL_SIZE = SLOT_SIZE * NUM_SLOTS;
  
  if (event.target.result.byteLength !== TOTAL_SIZE) {
    alert("Invalid ROM file size. Expected 131072 bytes (128k)");
    finishImporting();
    return;
  }
  
  const romData = new Uint8Array(event.target.result);
  const slot_import_order = [7, 6, 1, 0, 2, 3, 5, 4];
  
  for (let i = 0; i < NUM_SLOTS; i++) {
    const slotIndex = slot_import_order[i];
    const slotOffset = i * SLOT_SIZE;
    const slotData = romData.slice(slotOffset, slotOffset + SLOT_SIZE);
    
    bank[slotIndex] = {
      id: slotIndex,
      name: `Slot ${i}`,
      sample_rate: 24000,
      original_binary: slotData.buffer,
      sampleData: slotData,
      sampleLength: SLOT_SIZE,
    };
  }
  
  const bankNameMu = document.getElementById("bank_name_mu");
  const bName = sampleName || "Imported ROM";
  if (bankNameMu) bankNameMu.value = bName;
  
  if (bank[0] && bank[0].sampleData) {
    editorSampleData = cloneSampleData(bank[0].sampleData, bank[0].sampleLength);
    editorSampleLength = bank[0].sampleLength;
    sampleName = bank[0].name;
    const snMu = document.getElementById("sample_name_mu");
    if (snMu) snMu.value = sampleName;
    binaryFileRaw = null;
    binaryFileOriginal = cloneArrayBuffer(bank[0].original_binary);
    if (typeof resetRange === 'function') resetRange();
  }
  
  currentDropZone = null;
  if (typeof resizeCanvasToParent === 'function') resizeCanvasToParent();
  if (typeof redrawAllWaveforms === 'function') redrawAllWaveforms();
  if (typeof updateStatusBar === 'function') updateStatusBar();
  finishImporting();
}

function droppedFileLoadedWav(event) {
  const bf = document.getElementById("binaryFormat");
  if (bf) bf.setAttribute("disabled", true);
  binaryFileRaw = null;

  const wavFile = new wav(event.target.result);
  if (wavFile.readyState !== wavFile.DONE) {
    alert("Error loading WAV file: " + wavFile.error);
    finishImporting();
    return;
  }
    
  const dataOffset = wavFile.dataOffset;
  const dataLength = wavFile.dataLength;
  const bitsPerSample = wavFile.bitsPerSample;
  const sRate = wavFile.sampleRate;
  const numChannels = wavFile.numChannels;
  
  if (numChannels !== 1 && numChannels !== 2) {
    alert(`Unsupported channel count: ${numChannels}. Only mono and stereo are supported.`);
    finishImporting();
    return;
  }

  const numFrames = dataLength / (bitsPerSample / 8) / numChannels;
  const audioBuffer = actx.createBuffer(1, numFrames, sRate);
  const channelData = audioBuffer.getChannelData(0);
  const dataView = new DataView(event.target.result, dataOffset, dataLength);

  if (bitsPerSample === 8) {
    for (let i = 0; i < numFrames; i++) {
      if (numChannels === 1) {
        channelData[i] = (dataView.getUint8(i) - 128) / 128.0;
      } else {
        const left = dataView.getUint8(i * 2);
        const right = dataView.getUint8(i * 2 + 1);
        channelData[i] = ((left - 128) + (right - 128)) / 2 / 128.0;
      }
    }
  } else if (bitsPerSample === 16) {
    for (let i = 0; i < numFrames; i++) {
      if (numChannels === 1) {
        channelData[i] = dataView.getInt16(i * 2, true) / 32768.0;
      } else {
        const left = dataView.getInt16(i * 4, true);
        const right = dataView.getInt16(i * 4 + 2, true);
        channelData[i] = ((left + right) / 2) / 32768.0;
      }
    }
  } else if (bitsPerSample === 24) {
    for (let i = 0; i < numFrames; i++) {
      const offset = i * 3 * numChannels;
      let left = dataView.getUint8(offset) | (dataView.getUint8(offset + 1) << 8) | (dataView.getUint8(offset + 2) << 16);
      if (left & 0x800000) left |= ~0xFFFFFF;
      if (numChannels === 1) {
        channelData[i] = left / 8388608.0;
      } else {
        let right = dataView.getUint8(offset + 3) | (dataView.getUint8(offset + 4) << 8) | (dataView.getUint8(offset + 5) << 16);
        if (right & 0x800000) right |= ~0xFFFFFF;
        channelData[i] = ((left + right) / 2) / 8388608.0;
      }
    }
  } else if (bitsPerSample === 32) {
    for (let i = 0; i < numFrames; i++) {
      if (numChannels === 1) {
        channelData[i] = dataView.getInt32(i * 4, true) / 2147483648.0;
      } else {
        const left = dataView.getInt32(i * 8, true);
        const right = dataView.getInt32(i * 8 + 4, true);
        channelData[i] = ((left + right) / 2) / 2147483648.0;
      }
    }
  }

  let processingData = channelData;
  let processingFrames = numFrames;

  const sampleData = new Uint8Array(processingFrames);
  for (let i = 0; i < processingFrames; i++) {
    const linear = Math.round(processingData[i] * 32767);
    const ulaw = linear_to_ulaw(linear);
    sampleData[i] = ~ulaw;
  }

  placeLoadedSound(sampleData, sRate);

  trimBufferToFitLuma();
  updateBinaryFileOriginal();
  const snInput = document.getElementById("sample_name");
  if (snInput) snInput.value = sampleName;
  finishImporting();
}

function droppedFileLoadedFlac(event) {
  const bf = document.getElementById("binaryFormat");
  if (bf) bf.setAttribute("disabled", true);
  binaryFileRaw = null;

  const data = event.target.result;
  const flacDecoder = new flac(data);
  
  flacDecoder.decode(function(buffer) {
    if (buffer) {
      processDecodedAudio(buffer);
    } else {
      alert("Error decoding FLAC file. Your browser might not support this format or the file is corrupt.");
      finishImporting();
    }
  });
}

function droppedFileLoadedMp3(event) {
  const bf = document.getElementById("binaryFormat");
  if (bf) bf.setAttribute("disabled", true);
  binaryFileRaw = null;

  const data = event.target.result;
  actx.decodeAudioData(data, function(buffer) {
    if (buffer) {
      processDecodedAudio(buffer);
    } else {
      alert("Error decoding MP3 file.");
      finishImporting();
    }
  }, function(error) {
    console.error("Error decoding MP3:", error);
    alert("Error decoding MP3 file: " + error.message);
    finishImporting();
  });
}

function droppedFileLoadedAif(event) {
  const bf = document.getElementById("binaryFormat");
  if (bf) bf.setAttribute("disabled", true);
  binaryFileRaw = null;

  const data = event.target.result;
  console.log("Attempting to decode audio, buffer size:", data.byteLength);
  
  // Try our custom AIFF parser first for standard PCM files, 
  // as it's more reliable than decodeAudioData in some browsers
  const aiffFile = new aiff(data);
  if (aiffFile.readyState === aiffFile.DONE && aiffFile.format === 'AIFF') {
    console.log("Using custom AIFF parser");
    const numChannels = aiffFile.numChannels;
    const bitsPerSample = aiffFile.sampleSize;
    const sRate = aiffFile.sampleRate;
    const dataOffset = aiffFile.dataOffset;
    const dataLength = aiffFile.dataLength;
    const numFrames = aiffFile.numSampleFrames;

    const audioBuffer = actx.createBuffer(1, numFrames, sRate);
    const channelData = audioBuffer.getChannelData(0);
    const dataView = new DataView(data, dataOffset, dataLength);

    if (bitsPerSample === 8) {
      for (let i = 0; i < numFrames; i++) {
        if (numChannels === 1) {
          channelData[i] = dataView.getInt8(i) / 128.0;
        } else {
          const left = dataView.getInt8(i * 2);
          const right = dataView.getInt8(i * 2 + 1);
          channelData[i] = (left + right) / 2 / 128.0;
        }
      }
    } else if (bitsPerSample === 16) {
      for (let i = 0; i < numFrames; i++) {
        if (numChannels === 1) {
          channelData[i] = dataView.getInt16(i * 2, false) / 32768.0;
        } else {
          const left = dataView.getInt16(i * 4, false);
          const right = dataView.getInt16(i * 4 + 2, false);
          channelData[i] = ((left + right) / 2) / 32768.0;
        }
      }
    } else if (bitsPerSample === 24) {
      for (let i = 0; i < numFrames; i++) {
        const offset = i * 3 * numChannels;
        let left = (dataView.getUint8(offset) << 16) | (dataView.getUint8(offset + 1) << 8) | dataView.getUint8(offset + 2);
        if (left & 0x800000) left |= ~0xFFFFFF;
        if (numChannels === 1) {
          channelData[i] = left / 8388608.0;
        } else {
          let right = (dataView.getUint8(offset + 3) << 16) | (dataView.getUint8(offset + 4) << 8) | dataView.getUint8(offset + 5);
          if (right & 0x800000) right |= ~0xFFFFFF;
          channelData[i] = ((left + right) / 2) / 8388608.0;
        }
      }
    } else if (bitsPerSample === 32) {
      for (let i = 0; i < numFrames; i++) {
        if (numChannels === 1) {
          channelData[i] = dataView.getInt32(i * 4, false) / 2147483648.0;
        } else {
          const left = dataView.getInt32(i * 8, false);
          const right = dataView.getInt32(i * 8 + 4, false);
          channelData[i] = ((left + right) / 2) / 2147483648.0;
        }
      }
    }

    processDecodedAudio(audioBuffer);
    return;
  }

  // Fallback to decodeAudioData for AIFC or if custom parser fails
  console.log("Falling back to decodeAudioData");
  let decodeCtx;
  try {
    decodeCtx = new classAudioContext();
  } catch (e) {
    decodeCtx = actx;
  }

  const decodePromise = new Promise((resolve, reject) => {
    try {
      const res = decodeCtx.decodeAudioData(data.slice(0), resolve, reject);
      if (res && typeof res.then === 'function') {
        res.then(resolve).catch(reject);
      }
    } catch (e) {
      reject(e);
    }
  });

  decodePromise.then(function(buffer) {
    processDecodedAudio(buffer);
    if (decodeCtx && decodeCtx !== actx && typeof decodeCtx.close === 'function') decodeCtx.close();
  }).catch(function(error) {
    console.error("Error decoding audio:", error);
    if (decodeCtx && decodeCtx !== actx && typeof decodeCtx.close === 'function') decodeCtx.close();
    
    const view = new Uint8Array(data.slice(0, 12));
    const magic = String.fromCharCode(view[0], view[1], view[2], view[3]);
    const format = String.fromCharCode(view[8], view[9], view[10], view[11]);
    
    let msg = `Error decoding audio file. The format (${magic}/${format}) may be unsupported by your browser.`;
    if (magic === "FORM" && format !== "AIFF" && format !== "AIFC") {
      msg = `This file appears to be an IFF file but not a standard AIFF (format: ${format}).`;
    }
    alert(msg);
    finishImporting();
  });
}

function processDecodedAudio(buffer) {
  const processingFrames = buffer.length;
  const sRate = buffer.sampleRate;

  // Mix to mono if necessary
  let channelData;
  if (buffer.numberOfChannels > 1) {
    channelData = new Float32Array(processingFrames);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);
    for (let i = 0; i < processingFrames; i++) {
      channelData[i] = (left[i] + right[i]) / 2;
    }
  } else {
    channelData = buffer.getChannelData(0);
  }

  // Convert to internal format (u-law bytes)
  const sampleData = new Uint8Array(processingFrames);
  for (let i = 0; i < processingFrames; i++) {
    const linear = Math.round(Math.max(-1, Math.min(1, channelData[i])) * 32767);
    const ulaw = linear_to_ulaw(linear);
    sampleData[i] = ~ulaw;
  }

  placeLoadedSound(sampleData, sRate);

  trimBufferToFitLuma();
  updateBinaryFileOriginal();
  const snInput = document.getElementById("sample_name");
  if (snInput) snInput.value = sampleName;
  finishImporting();
}

// How a loaded sound goes in: by a drop's zone (Insert at Beginning, Append to End, Add as
// Chop, else Replace), or as a chop when Load asked for one (importAsChop): true adds it
// after what's there, "fresh" makes it the only chop (the first of several sounds loaded
// in place of what's there). importQuiet: no "Added as chop" note (several are loading).
let importAsChop = false;
let importQuiet = false;

// sampleData: the sound as u-law bytes; rate: its sample rate (null: a .bin, which has none)
function placeLoadedSound(sampleData, rate) {
  const chop = importAsChop || currentDropZone === "chop";
  const fresh = importAsChop === "fresh";
  const zone = currentDropZone;
  importAsChop = false;
  currentDropZone = null;
  editorZoomLevel = 1.0;
  editorViewStart = 0;
  if (chop && typeof chopAddSound === "function") {
    // After what's there, as a chop of its own, at the editor's rate; the name stays
    const snInput = document.getElementById("sample_name");
    if (fresh) {
      editorSampleData = null;
      editorSampleLength = 0;
    }
    const had = chopAddSound(sampleData, rate);
    if (!importQuiet && typeof showDriveToast === "function") showDriveToast(`Added as chop ${chopRegions.length}`);
    if (had && snInput && snInput.value) sampleName = snInput.value;
    if (!had) setRatePicker(rate);
    return;
  }
  if (zone === "start" || zone === "end") {
    const combined = new Uint8Array(editorSampleLength + sampleData.length);
    const old = editorSampleData ? editorSampleData.subarray(0, editorSampleLength) : new Uint8Array(0);
    combined.set(zone === "start" ? sampleData : old);
    combined.set(zone === "start" ? old : sampleData, zone === "start" ? sampleData.length : old.length);
    editorSampleData = combined;
    editorSampleLength = combined.length;
  } else {
    editorSampleData = sampleData;
    editorSampleLength = sampleData.length;
  }
  editor_in_point = 0;
  editor_out_point = editorSampleLength - 1;
  setRatePicker(rate);
}

function setRatePicker(rate) {
  const picker = document.getElementById('sample_rate_picker');
  if (picker && rate) picker.value = [12000, 24000, 44100, 48000].includes(rate) ? rate.toString() : "24000";
}

// How many files are being dragged over the editor (set by dropZoneAt)
let dropFileCount = 0;

// Where a file dragged over the editor would go: the left quarter inserts it at the
// beginning, the right quarter appends it; in between, the top half replaces what's
// there and the bottom half adds it as a chop (when there's a sound to add it to).
// Several files (Luma-1) load as chops: the top half in place of what's there, the
// bottom half after it.
function dropZoneAt(ev) {
  const rect = ev.currentTarget.getBoundingClientRect();
  const x = ev.clientX - rect.left, y = ev.clientY - rect.top;
  const canvas = document.getElementById("editor_canvas");
  const h = canvas ? canvas.getBoundingClientRect().height : rect.height;
  const items = ev.dataTransfer ? Array.from(ev.dataTransfer.items || []) : [];
  dropFileCount = items.filter(item => item.kind === "file").length;
  if (dropFileCount > 1 && current_mode !== "lumamu") return canAddChop() && y > h / 2 ? "chop" : "center";
  if (x < rect.width / 4) return "start";
  if (x > (rect.width * 3) / 4) return "end";
  return canAddChop() && y > h / 2 ? "chop" : "center";
}

// A sound can be added as a chop: Luma-1 editor with a sound in it
function canAddChop() {
  return current_mode !== "lumamu" && !!editorSampleData && editorSampleLength > 0;
}

function dropHandler(ev) {
  ev.preventDefault();

  // If drag is internal (started from editor or slot), disable side zones.
  // Internal drags have "text/plain" (the slot ID) but no "Files".
  // External drags always have "Files", and might also have "text/plain".
  const types = ev.dataTransfer ? Array.from(ev.dataTransfer.types) : [];
  if (types.includes("text/plain") && !types.includes("Files")) {
    currentDropZone = null;
    if (typeof drawEditorCanvas === "function") drawEditorCanvas();
    return;
  }

  if (typeof audio_init === 'function') audio_init();

  currentDropZone = dropZoneAt(ev);

  // Several sounds: each its own chop, loaded one after another
  const files = [...ev.dataTransfer.items].filter(item => item.kind === "file").map(item => item.getAsFile());
  const sounds = files.filter(f => !f.name.toLowerCase().endsWith(".zip"));
  if (sounds.length > 1 && current_mode !== "lumamu") {
    const choice = currentDropZone === "chop" ? "chop" : "replace";
    isImporting = true;
    if (typeof drawEditorCanvas === "function") drawEditorCanvas();
    openSoundsInSampleEditor(sounds.map(f => ({ name: f.name, read: () => f.arrayBuffer() })), choice)
      .catch(error => {
        console.error("Drop failed:", error);
        finishImporting();
      });
    return;
  }

  [...ev.dataTransfer.items].forEach((item, i) => {
    if (item.kind === "file") {
      const file = item.getAsFile();
      var name = `${file.name}`;
      const lastDot = name.lastIndexOf('.');
      const ext = lastDot !== -1 ? name.slice(lastDot).toLowerCase() : "";
      sampleName = lastDot !== -1 ? name.slice(0, lastDot) : name;

      isImporting = true;
      if (typeof drawEditorCanvas === "function") drawEditorCanvas();

      fileReader = new FileReader();
      if (ext === ".bin") {
        if (current_mode === "lumamu" && file.size === 131072) {
          fileReader.onload = droppedFileLoadedRomMu;
        } else {
          fileReader.onload = droppedFileLoadedBIN;
        }
      }       else if (ext === ".wav")
        fileReader.onload = droppedFileLoadedWav;
      else if (ext === ".aif" || ext === ".aiff")
        fileReader.onload = droppedFileLoadedAif;
      else if (ext === ".flac")
        fileReader.onload = droppedFileLoadedFlac;
      else if (ext === ".mp3")
        fileReader.onload = droppedFileLoadedMp3;
      else if (ext === ".zip")
        fileReader.onload = droppedFileLoadedZip;

      if (fileReader.onload) {
        fileReader.onerror = function() {
          console.error("FileReader error");
          finishImporting();
        };
        fileReader.readAsArrayBuffer(file);
      } else {
        isImporting = false;
        if (typeof drawEditorCanvas === "function") drawEditorCanvas();
      }
    }
  });
}

function dragOverHandler(ev) {
  ev.preventDefault();

  // If drag is internal (started from editor or slot), disable side zones.
  // Internal drags have "text/plain" (the slot ID) but no "Files".
  const types = ev.dataTransfer ? Array.from(ev.dataTransfer.types) : [];
  if (types.includes("text/plain") && !types.includes("Files")) {
    if (currentDropZone !== null) {
      currentDropZone = null;
      if (typeof drawEditorCanvas === "function") drawEditorCanvas();
    }
    return;
  }

  const newDropZone = dropZoneAt(ev);

  if (newDropZone !== currentDropZone) {
    currentDropZone = newDropZone;
    if (typeof drawEditorCanvas === "function") drawEditorCanvas();
  }
}

function dragLeaveHandler(ev) {
  currentDropZone = null;
  if (typeof drawEditorCanvas === "function") drawEditorCanvas();
}

function interpretBinaryFile() {
  let newSampleData;
  // binaryFileOriginal is replaced by the converted sample below; read the file as loaded
  const raw = binaryFileRaw || binaryFileOriginal;
  if (binaryFormat === "ulaw_u8") {
    newSampleData = convert_8b_ulaw_to_bytes(raw);
  } else if (binaryFormat === "pcm_u8") {
    newSampleData = loadBIN_8b_pcm_data(raw, false);
  } else if (binaryFormat === "pcm_s8") {
    newSampleData = loadBIN_8b_pcm_data(raw, true);
  }

  if (newSampleData) placeLoadedSound(newSampleData, null);
  else {
    currentDropZone = null;
    importAsChop = false;
  }

  trimBufferToFitLuma();
  updateBinaryFileOriginal();
  const snInput = document.getElementById("sample_name");
  if (snInput) snInput.value = sampleName;
  finishImporting();
}

function convert_8b_ulaw_to_bytes(arraybuf) {
  var dv = new DataView(arraybuf);
  var sampleData = new Uint8Array(dv.byteLength);
  for (let i = 0; i < dv.byteLength; i++) {
    sampleData[i] = dv.getUint8(i);
  }
  return sampleData;
}

// Raw 8-bit PCM: unsigned (128 is silence) or signed (0 is silence)
function loadBIN_8b_pcm_data(arraybuf, signed) {
  let dv = new DataView(arraybuf);
  let data = new Uint8Array(dv.byteLength);
  for (let i = 0; i < dv.byteLength; i++) {
    var sample = (signed ? dv.getInt8(i) : dv.getUint8(i) - 128) / 128.0;
    const linear = Math.round(sample * 32767);
    const ulaw = linear_to_ulaw(linear);
    data[i] = ~ulaw;
  }
  return data;
}

function loadBIN_u8b_pcm(arraybuf) {
  editorSampleData = loadBIN_8b_pcm_data(arraybuf, false);
  editorSampleLength = editorSampleData.length;
}

function trimBufferToFitLuma() {
  // We no longer truncate to max size here. 
  // The editor now allows longer samples to be loaded.
  
  if (typeof resizeCanvasToParent === 'function') resizeCanvasToParent();
  if (typeof redrawAllWaveforms === 'function') redrawAllWaveforms();
  if (typeof updateStatusBar === 'function') updateStatusBar();
}

// Resolved when the load under way finishes (see openInSampleEditor)
let importWaiters = [];

function finishImporting() {
  isImporting = false;
  const waiters = importWaiters;
  importWaiters = [];
  waiters.forEach(resolve => resolve());
  importAsChop = false; // a load that failed doesn't make the next one a chop
  currentDropZone = null;

  const loopBtn = document.getElementById('loop_playback_button');
  if (loopBtn && loopBtn.classList.contains('loop_active')) {
    loopBtn.classList.remove('loop_active');
    loopBtn.value = "Loop Off";
  }

  if (typeof redrawAllWaveforms === "function") redrawAllWaveforms();
}

function changeBinFormat(event) {
  const bf = document.getElementById("binaryFormat");
  if (bf) {
    binaryFormat = bf.value;
    interpretBinaryFile();
  }
}

function getSelectedSampleRate() {
  const picker = document.getElementById('sample_rate_picker');
  return picker ? parseInt(picker.value) : 24000;
}

function saveLocalByteAray(name, buffer) {
  var blob = new Blob([buffer], { type: "application/octet-stream" });
  var link = document.createElement("a");
  link.href = window.URL.createObjectURL(blob);
  link.download = name;
  link.click();
}

function exportSample() {
  if (!editorSampleData) {
    alert("No sample loaded");
    return;
  }

  const sampleNameField = (current_mode === "luma1") ? "sample_name" : "sample_name_mu";
  let nameInput = document.getElementById(sampleNameField);
  let name = nameInput ? nameInput.value : "untitled";
  
  const exportSampleRate = getSelectedSampleRate();
  const audioBuffer = createAudioBufferFromBytes(editorSampleData, exportSampleRate);
  if (!audioBuffer) {
    alert("Error creating audio buffer for export");
    return;
  }
  
  var channelData = audioBuffer.getChannelData(0);
  var encoder = new WavAudioEncoder(exportSampleRate, 1);
  encoder.encode([channelData]);
  var blob = encoder.finish();
  let url = URL.createObjectURL(blob);
  let a = document.createElement("a");
  a.href = url;
  a.download = name + ".wav";
  a.click();
}

function exportBankAsRom() {
  if (current_mode === "lumamu") {
    exportBankAsRomMu();
    return;
  }
  const SLOT_SIZE = 16384;
  const NUM_SLOTS = 8;
  const TOTAL_SIZE = SLOT_SIZE * NUM_SLOTS;
  const romBuffer = new Uint8Array(TOTAL_SIZE);

  for (let i = 0; i < NUM_SLOTS; i++) {
    if (!bank[i] || !bank[i].sampleData) continue;
    const slotData = bank[i].sampleData;
    const copyLength = Math.min(SLOT_SIZE, slotData.length);
    romBuffer.set(slotData.subarray(0, copyLength), i * SLOT_SIZE);
  }

  saveLocalByteAray("ROM.BIN", romBuffer.buffer);
}

function exportBankAsRomMu() {
  const SLOT_SIZE = 16384;
  const NUM_SLOTS = 8;
  const TOTAL_SIZE = SLOT_SIZE * NUM_SLOTS;
  const romBuffer = new Uint8Array(TOTAL_SIZE);

  const slot_export_order = [7, 6, 1, 0, 2, 3, 5, 4];
  for (let i = 0; i < NUM_SLOTS; i++) {
    const idx = slot_export_order[i];
    if (!bank[idx] || !bank[idx].sampleData) continue;
    const slotData = bank[idx].sampleData;
    const copyLength = Math.min(SLOT_SIZE, slotData.length);
    romBuffer.set(slotData.subarray(0, copyLength), i * SLOT_SIZE);
  }

  const bnMu = document.getElementById("bank_name_mu");
  const bankName = (bnMu ? bnMu.value : "Untitled") || "Untitled";
  saveLocalByteAray(`${bankName}.bin`, romBuffer.buffer);
}

// One bank zip for every way of saving a bank (Save Bank, Export): BANKNAME.TXT, each slot's
// sound as its own .bin (slotBinBytes) and .wav, and, on the Luma-1 with patterns on, the
// Pattern Editor's patterns next to BANKNAME.TXT as a patterns file (the 8 KB, then BPM and the
// voices' settings: seqPatternsFile), under the name it came with or "<bank name>_ram.bin".
// Edits on the grid go into their pattern first, so what's saved is what's on screen.
function luma1BankZip(name, { patterns = true } = {}) {
  const lumamu = current_mode === "lumamu";
  var zip = new JSZip();
  zip.file("BANKNAME.TXT", name);
  // Credits for downloaded samples (title, author, license), when there are any
  const credits = typeof claudeCreditsText === "function" ? claudeCreditsText() : "";
  if (!lumamu && credits) zip.file("CREDITS.txt", credits);

  if (!lumamu && patterns && ram_dump) {
    if (typeof seqCommitEdits !== "function" || seqCommitEdits()) {
      const safe = name.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "bank";
      const file = typeof seqPatternsFile === "function" ? seqPatternsFile(ram_dump) : ram_dump;
      zip.file(ram_file_name || `${safe}_ram.bin`, file);
    }
  }

  const exportSlotNames = lumamu ? lumamu_slot_names : slot_names;
  const numSlotsToExport = lumamu ? 8 : 10;
  for (let i = 0; i < numSlotsToExport; i++) {
    const slot_name = exportSlotNames[i];
    let sample_name_base = trim_filename_ext(bank[i].name);
    if (!sample_name_base || sample_name_base === "") {
      if (lumamu) {
        const match = slot_name.match(/SLOT (\d+)/);
        sample_name_base = match ? `sample_${match[1]}` : `sample_${i}`;
      } else {
        sample_name_base = `sample_${i + 1}`;
      }
    }
    const bin = slotBinBytes(bank[i]);
    if (bin) zip.folder(slot_name).file(sample_name_base + ".bin", bin);

    const exportSampleRate = getSelectedSampleRate();
    const audioBuffer = createAudioBufferFromBytes(bank[i].sampleData, exportSampleRate);
    if (audioBuffer) {
      var channelData = audioBuffer.getChannelData(0);
      var encoder = new WavAudioEncoder(exportSampleRate, 1);
      encoder.encode([channelData]);
      zip.folder(slot_name).file(sample_name_base + ".wav", encoder.finish());
    }
  }
  return zip;
}

function exportBankAsZip({ patterns = true } = {}) {
  const bankNameField = (current_mode === "luma1") ? "bank_name" : "bank_name_mu";
  const bnInput = document.getElementById(bankNameField);
  bank_name = (bnInput ? bnInput.value : "Untitled") || "Untitled";
  luma1BankZip(bank_name, { patterns }).generateAsync({ type: "blob" }).then(function (blob_) {
    var link = document.createElement("a");
    link.href = window.URL.createObjectURL(blob_);
    link.download = bank_name + ".zip";
    link.click();
  });
}

function copyWaveFormBetweenSlots(srcId, dstId) {
  if (srcId == dstId) return;

  if (srcId == 255) {
    // Copying from editor to a slot. 
    // Slots have a hard limit based on the mode and the slot (TOM/CONGA hold 16 KB on the Luma-1).
    const max = getSlotMaxSize(dstId);
    let numSamples = editor_out_point - editor_in_point + 1;
    if (numSamples > max) numSamples = max;

    bank[dstId].sampleData = applyHardwarePadding(cloneSampleData(editorSampleData, editorSampleLength, editor_in_point, editor_in_point + numSamples));
    bank[dstId].sampleLength = bank[dstId].sampleData.length;
    
    const snInput = (current_mode === "luma1") ? document.getElementById("sample_name") : document.getElementById("sample_name_mu");
    bank[dstId].name = snInput ? snInput.value : "untitled";
    // An Auto Chop sound is named for its number: "Kit 3"
    if (typeof chopSlotName === "function") bank[dstId].name = chopSlotName(bank[dstId].name);
    // A Drum Synth hi-hat loop brings its envelope to the HIHAT slot, so it sounds the same there
    const hat = dstId == DRUM_HIHAT && typeof dsHatSettingsFor === "function" && dsHatSettingsFor(editorSampleData);
    if (hat) hhTakeSettings(hat);
    // Just the part that went in (before padding), not the whole file in the editor
    bank[dstId].original_binary = cloneSampleData(editorSampleData, editorSampleLength, editor_in_point, editor_in_point + numSamples).slice().buffer;
    bank[dstId].sample_rate = getSelectedSampleRate();
    // A downloaded sample's credit goes with it (luma_claude.js)
    if (typeof claudeKeepSource === "function") claudeKeepSource(editorSampleData, bank[dstId].sampleData);
  } else if (dstId == 255) {
    editorSampleData = cloneSampleData(bank[srcId].sampleData, bank[srcId].sampleLength);
    editorSampleLength = bank[srcId].sampleLength;
    sampleName = bank[srcId].name;
    const snInput = document.getElementById("sample_name");
    if (snInput) snInput.value = sampleName;
    binaryFileRaw = null;
    binaryFileOriginal = cloneArrayBuffer(bank[srcId].original_binary);
    
    // Update sample rate picker from slot
    const sRate = bank[srcId].sample_rate;
    const picker = document.getElementById('sample_rate_picker');
    if (picker && sRate && [12000, 24000, 44100, 48000].includes(sRate)) {
      picker.value = sRate.toString();
    }
    
    const loopBtn = document.getElementById('loop_playback_button');
    if (loopBtn && loopBtn.classList.contains('loop_active')) {
      loopBtn.classList.remove('loop_active');
      loopBtn.value = "Loop Off";
    }

    if (typeof resetRange === 'function') resetRange();
  } else {
    bank[dstId].sampleData = fitToSlot(dstId, cloneSampleData(bank[srcId].sampleData, bank[srcId].sampleLength));
    bank[dstId].sampleLength = bank[dstId].sampleData ? bank[dstId].sampleData.length : 0;
    bank[dstId].name = bank[srcId].name;
    bank[dstId].original_binary = cloneArrayBuffer(bank[srcId].original_binary);
    bank[dstId].sample_rate = bank[srcId].sample_rate;
  }

  if (typeof redrawAllWaveforms === 'function') redrawAllWaveforms();
  currentDropZone = null;
}

function stretchTo16kClicked() {
  if (current_mode !== "lumamu" || !editorSampleData || editorSampleLength >= 16384 || editorSampleLength === 0) {
    return;
  }

  editorSampleData = stretchULawBuffer(editorSampleData, 16384);
  editorSampleLength = 16384;
  
  editor_in_point = 0;
  editor_out_point = editorSampleLength - 1;
  editorZoomLevel = 1.0;
  editorViewStart = 0;

  trimBufferToFitLuma(); // This will redraw and update status bar
  updateBinaryFileOriginal();
}

function downloadRAMBuffer() {
  if (!ram_dump) return;
  if (typeof seqCommitEdits === 'function' && !seqCommitEdits()) return;
  var ram_blob = new Blob([ram_dump]);
  var link = document.createElement("a");
  link.href = window.URL.createObjectURL(ram_blob);
  link.download = "luma1_ram.bin";
  link.click();
}

