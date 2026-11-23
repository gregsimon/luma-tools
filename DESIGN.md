# LumaTools design language

A small set of rules so every page is spaced and laid out the same way. The
values live as CSS variables at the top of `public/luma1/css/luma.css`; use the
variables, not raw pixel values.

## Spacing

All spacing comes from one scale:

| Token | Size | Used for |
| --- | --- | --- |
| `--space-xs` | 4px | A label and its control ("Bank Name" → text field) |
| `--space-s` | 8px | Controls within a group; a section heading and its content; panel padding; between panels; page gutter |
| `--row-gap` | 12px | Between stacked rows of controls (Sample Editor rows 1, 2 and 3): a little more than between controls in a row |
| `--space-m` | 16px | Groups within a row; the red device button and the controls before it; a section rule and what's around it |
| `--space-l` | 24px | Separate blocks on a page (a panel and the text after it) |

## Type

Two sizes, and one way to write words:

| Token | Size | Used for |
| --- | --- | --- |
| `--text` | 16px | Labels, headings, help text |
| `--text-small` | 12px | `.note`: notes, status messages, legends, values, counts beside a heading, the footer; also panels dense with sliders (Drum Synth, the hi-hat controls) |

- Controls (buttons, menus, text fields) keep the browser's size.
- Headings (`.section-heading`) are `--text`, regular weight, in the same style on
  every page: "Voice Bank", "Chains", "Firmware Management". A heading that
  opens and closes its section (Drum Synth, Z-80 RAM Usage Info) has ▸ / ▾ before it.
- **Title Case** for headings, buttons and labels: "Which Slot", "Sample Name",
  "Read Patterns from Luma-1", "Play Chain". Short joining words (from, to, in,
  this, of) stay lowercase. No ALL CAPS.
- Sentence case for notes, status messages, legends and help.
- Device displays are the one exception: the pattern grid's step numbers,
  voice names (BAS, SNR) and column heads, and the Z-80 encoding dump, keep
  their small monospace look, like the LM-1's panel.

## Toolbars

A row of controls is a `.toolbar` made of `.toolbar-group`s:

- **Left group: what to act on.** Read from the device, which slot or bank, names.
  Wrap each label and its control in a `.field`.
- **Right group (`.toolbar-end`): where it goes.** Load and Save first, then
  the red device button last.
- The right group's right edge lines up with the page's right edge, so its
  controls line up with the logotype and with the rows above and below.
- Everything on a row is centered vertically: control boxes are centered on the
  text beside them.
- A row is as tall as a button (`--row-h`); text and sliders in it don't make it
  taller, so a control that appears (Luma-Sim's Pitch, Auto Chop's settings)
  never moves the rows below. A control that appears goes where it doesn't move
  the others either: Auto Chop's settings show to the left of its button, which
  sits at the right end of its row.
- No `|` separators or `&nbsp;` for spacing; gaps come from the toolbar.

## The tab bar

The top row (Mode, the tabs, sign-in, MIDI Device and the logotype) stays at the
top of the window while the page scrolls under it (`.top-bar`, sticky). A rule
like a section rule runs under it, the tabs standing on it, with `--space-s` below. The
logotype ends it, `--space-m` more apart from MIDI Device than the controls are
from each other, its right edge on the page's right edge like the rows below (less 2px, so
the round of its final "s" doesn't look as if it overhangs the rule), and
raised `--space-xs` to clear the rule. The
Luma-Mu editor shows its own logotype only when opened on its own.

## Controls

- **Padding:** buttons, menus and text fields have `--control-pad-x` (10px)
  either side of their text. A menu has `--space-xs` on the right, since its
  arrow already sets the text apart.
- **Two fixed widths** keep rows from looking jumbled and line them up in columns:
  - `.ctl-1` (`--control-w`, 92px): narrow controls such as Undo, Preview,
    Loop, toggles, slot and bank menus, Load and Save.
  - `.ctl-2` (`--control-w2`): wide controls such as Read … from Device, the
    red device buttons, and name fields that need the room. It is two narrow
    widths plus `--space-s`, so two narrow controls side by side sit exactly
    above or below one wide one. On the Sample Editor, Undo | Redo sits above
    Preview | Loop, which sits above Read Sample from Device.
  - Pick the narrow width when the text fits; a control's width shouldn't
    change with its state.
- **Aligned left edges:** when rows are stacked, a control or group of controls
  that starts a column has the same left edge as the ones above and below it.
  Text beside a control doesn't have to line up; a label that leads a column is
  a `.lead-label`, a fixed width (`--lead-label-w`) with its text set right, so
  the labels' right ends line up `--space-xs` from their control boxes. On the
  Sample Editor each row starts with a wide column (Undo | Redo, Preview | Loop,
  Read Sample from Device), then a led field (Sel Index, Playback@, Which Slot);
  the Voice Bank row (Which Bank) follows the same columns.
- **Inside and outside a panel:** controls just outside a panel that line up
  with its contents are indented by `--panel-inset` (its border and padding).
  On the Pattern Editor, Play, the Pattern Storage Manager heading and controls, the
  status line, and each panel's heading, buttons, boxes and legend all share one
  left edge; Write Patterns to Luma-1 ends on Clear Grid's right edge.
- **Pattern Editor control row:** Play is wide, like Play Chain, in a column as
  wide as the voice controls (`--seq-label-col`), so BPM's text starts on the
  event grid's left edge. Then, a group apart each: the pattern length menu, HH
  Decay, Luma-Sim (on to start, its pitch beside it); Undo, Redo, Quantize and Clear Grid end
  the row, on a line of their own when it's too long for one.
- **A section named on its row:** the Pattern Storage Manager and Chains are one row each, as
  Autopilot is: the name in Play's column (`.seq-row-head`), the controls from the event grid's
  left edge. The bank's name (just the name: no "default bank", no .bin) takes the room left,
  and is cut short (…) only when it's longer than that, so the row doesn't wrap.
- **Chains:** a section of its own between the Pattern Storage Manager and Pattern Selection,
  as tall as the Pattern Storage Manager: its name, then Play, Edit and the 8
  chains left to right (each narrow, its number and its links). Click a chain, then Play or
  Edit; both wait for a chain to be picked (Play for one with links). Playing, the grid shows
  each pattern in turn and Pattern Selection lights it. Play opens the chain's links (where the page
  is, so the grid stays in view) and Stop closes them; the links' panel says which is playing, and a line on the playing link's picture follows the grid. After the last link it goes
  back to the first, as the Luma-1 does. Hovering
  over a chain shows its patterns in order, each a small grid over its number, with arrows
  between, left to right and row after row (smaller when a long chain wouldn't fit the window).
- **Editing a chain:** Edit (then Done) opens the chain's links under the row, as in the tip but twice as big,
  with empty links to the end of the row, and scrolls the page so the row is near the top and
  Pattern Selection is in view. Patterns are dragged up from Pattern Selection: onto a link puts
  one there, onto an empty one adds it at the end. A link dragged onto another takes its place;
  one clicked is removed with Delete. Each change is one Undo step, which puts back only that
  chain (not the grid, which may be playing another pattern by then). A chain has 99 links at most
  and keeps one (the Luma-1 can't play a chain with none). Its links are bytes 1–99 of its 100;
  the Luma-1 never plays byte 0.
- **Pattern Selection:** the 100 patterns' buttons, under Write Grid to Other Pattern. Each is
  the size of a tile of the grid, with just its number, across to the right edge, then the next row.
  Hovering over one shows its length, size and voices, and its grid (as the overwrite
  dialog does). Write Grid to Other Pattern asks
  for a target beside it (Escape, the button again or the grid's own pattern cancels);
  an empty pattern is written at once, and one with hits asks first in a dialog that
  shows its grid and can copy it to the next empty pattern before overwriting it. The
  write is one Undo step, which puts the patterns back too.
- **Z-80 RAM Usage Info** (the heap end and room left, and the encoding of the pattern
  on the grid) is closed until its heading is clicked, like the Drum Synth, and
  remembered.
- **Autopilot rows:** under the control row after a rule (dimmer than a section rule,
  `--space-s` from the rows), in the same columns. Row 1: "Autopilot"
  and Generate share Play's column (Generate ends on Play's right edge), the style
  menu starts on the event grid's left edge, then Less | More and Auto Tempo | Auto
  Shuffle. Row 2: I Feel Lucky
  under Generate, then the Hits, Shuffle, Ratchet, Nudge and Grooviness sliders, from
  the style menu's left edge.
- **Sliders** are all one width, `--slider-w` (80px), on every page, but a voice's Volume and
  Pitch on the Pattern Editor's grid (they fit its row's columns). Its value follows it, in the
  slider's color. A slider keeps focus when clicked, so ← and → nudge it.
- **Load and Save** (`.storage_button`) are narrow; the red device button
  (`.device_write`) is wide. So Load, Save and Write line up from row to row.
- **Toggles** name the setting and its state with no colon: "Loop Off" / "Loop
  On", "Auto Chop Off" / "Auto Chop On", "Luma-Sim Off" / "Luma-Sim On",
  "Show SysEx Off" / "Show SysEx On", "Snap Zero Off", "Flatten Off", "Repeat Off",
  "Random Start Off", "Auto Tempo Off", "Auto Shuffle Off". A setting that turns on is a toggle button, not a
  checkbox; anything it reveals (Luma-Sim's Pitch) appears to its right.

## Luma-Mu mode

The Luma-Mu editor (`public/luma1/mu/index.html`, in a frame in the Sample
Editor tab) loads the same `luma.css`, and `mu/css/mu.css` only adds what is
its own. Its rows use the Luma-1 editor's columns: Undo | Crop, Preview | Loop
and Add Selection to Slot share the wide first column; Sel Index, Pitch, Which
Slot and Bank Name are led fields. Its device button is Write Bank to PicoROM.
Auto Chop (`js/luma_chop.js`) and the Drum Synth (`js/luma_drumsynth.js`) are
the Luma-1 editor's own files (every sound that's loaded goes through
`placeLoadedSound` in `js/luma_files.js`: by a drop's zone, as a chop with
`chopAddSound`, or in place of what's there); the Drum Synth has one shots only there (the
LM-1 hi-hat loop needs the Luma-1's HIHAT slot). The frame is as tall as the
editor, so the page scrolls as one.

## Device buttons

Buttons that write to the Luma (Write Sample, Write Bank, Write Patterns, Flash) are
red (`.red_button`) and also `.device_write`: they all have the same width
(`--device-write-width`), sit last in their row, and have `--space-m` before
them instead of `--space-s`, so they stand apart from the storage controls.

## Sections

- A section starts with a `.section-heading`, `--space-s` above its content.
  A heading right after a rule hangs `--space-xs` under it.
- Sections are separated by an `<hr class="section-rule">`, with `--space-m` above and below.
  The space is from the controls themselves: nothing (a status line, a note) sits between a
  section's last row and its rule, so every rule is the same distance from what's above it.
  A status line goes in a toolbar instead: the Pattern Editor's ends Pattern Selection's
  toolbar, one line, its whole text on hover.
- A workspace in a box (the pattern grid, the chain and pattern lists, the
  firmware form) is a `.panel`: dark, a 1px border, 3px corners, `--space-s`
  padding, `--space-s` between panels. Its heading is the first thing in it,
  with any count beside it as a `.note`.

## Load and Save

- Each thing the app edits has one **Load…** and one **Save…** button: Sample,
  Bank, Patterns. There are no separate Export, Download or "… to Drive" buttons.
- Both open the same dialog (`openStorageDialog`). Its sidebar picks the place:
  **This Computer** or **Google Drive**. Saving has a **Format** menu when there
  is more than one (bank: zip or ROM image; sample: WAV and/or .bin).
- The dialog opens where the last load or save went; This Computer until Google
  Drive has been used.
- Load dialogs dim files that can't be loaded as that thing, by extension and
  size (an 8 KB .bin is a patterns file, or one a little over that LumaTools saved; a 128 KB
  .bin is a Luma-Mu ROM image).
- **A patterns file** (what Save Patterns writes) is the Luma-1's 8 KB as it is, so a tool that
  reads the first 8 KB still can; then, just past it, the magic number 69 69 80 08, a version
  byte (1) and 3 zero bytes, and the Pattern Editor's playback controls the 8 KB doesn't hold:
  the JSON's length (4 bytes, little endian) and the JSON (`bpm`, `hhDecayMs`, `lumaSim` {`on`,
  `knob`}, `voices` [{`name`, `pitch`, `volume`}]). Loading one sets every control to its
  default, then each setting the file has. A file with no magic number at 8 KB is a raw RAM
  image (from the Luma-1, or another tool): it loads with every control at its default. The
  Luma-1 only ever gets the 8 KB.
- The Librarian is the one place that starts from a file instead: select a
  file, then **Load Sample**, **Load Bank** or **Load Patterns**, each enabled only
  when the file can be loaded that way. Its **Save** buttons (right) are
  enabled when there's something to save, and open the dialog where the
  browser is.

## Autosave

- The work is kept in the browser as it changes (`js/luma_autosave.js`). When the
  page opens with unsaved work from an earlier visit, a dialog over the dimmed page
  (the Load/Save dialog's overlay), "Restore Your Work?", says when and what, with
  **Discard** and **Restore** at its right end (Restore last, and focused). It is
  part of the page, never a browser dialog. Escape closes it without deciding.
- The controls' settings come back with the work (`js/luma_settings.js`): every
  slider, menu and On/Off toggle, found by its id (or, for the Pattern Editor's
  Volume and Pitch per voice, by its class and voice), on the Luma-1 page and in the
  Luma-Mu editor alike. A new control is kept without being listed; the few that
  aren't settings, or are kept with the pattern, an Undo step or the Luma-Mu
  project, are listed in `SETTINGS_SKIP`.
- A tab Chrome unloaded while it sat idle (Memory Saver) and loads again gets its own
  work back without the dialog, and a note saying why (`document.wasDiscarded`; the tab's
  `sessionStorage` remembers which work was its own).
- The tab showing is kept with the work, and a restore shows it again.
- Picking another pattern in the Pattern Editor keeps the grid's edits in their slot,
  so nothing on the grid is lost by moving between patterns.

## Enabled and disabled

- A button that can't be used now is disabled and dimmed (opacity .4), not hidden.

## Labels

- "Load" brings a file into an editor; "Save" stores the current work in a
  format of the user's choosing; "Write … to Device" / "Read … from Device"
  talk to the Luma.
- No colon after a label ("Bank Name", not "Bank Name:").
- A label shown next to a value (not a control) is dimmer than the value
  (`.info_label` / `.info_value`), so the two read apart without a colon.
- No "…" on Load and Save buttons, or in the Load/Save dialog.
