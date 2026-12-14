# luma-beats: make beats in LumaTools with an AI assistant

[![npm](https://img.shields.io/npm/v/luma-beats-mcp)](https://www.npmjs.com/package/luma-beats-mcp)

An MCP server that lets an AI assistant (Claude Code, the Claude desktop app, or any app that runs local MCP servers) write patterns, build chains, make drum
sounds and play them in LumaTools, in any style you ask for: "a darkwave beat at 118 BPM with a gated snare and a
4-bar chain with a fill".

```
AI app ──MCP (stdio)──▶ luma-beats server ──WebSocket 127.0.0.1:47811──▶ LumaTools in Chrome (MCP button on)
```

The page does the work (`public/luma1/js/luma_claude.js`), with the editor's own functions, so Undo, autosave,
Save Patterns and Write Patterns to Luma-1 all see what the assistant did.

## Setup

Users of the hosted site set it up from **Make beats with AI** at the bottom of LumaTools
([luma.tools/luma1/mcp/](https://luma.tools/luma1/mcp/)). Install the server once, in one of the ways below; after
that the AI app starts and stops it by itself, so there's nothing to keep running.

### 1. Claude desktop app: the extension (no Node.js needed)

Download `luma-beats.mcpb` from https://luma.tools/luma1/mcp/ and open it; Claude shows an install window. Its
settings (Settings → Extensions → LumaTools Beats → Configure): sample folders, Freesound API key, backups folder,
and file pages (off).

### 2. From npm: Claude Code and other AI apps

The server is published on npm as [`luma-beats-mcp`](https://www.npmjs.com/package/luma-beats-mcp). It needs
[Node.js](https://nodejs.org) 18 or newer (`node -v` to check).

**With npx (recommended): nothing to install by hand.** `npx` downloads the package the first time and runs it; with
`@latest` it also picks up new versions.

- Claude Code (once, in any folder; `--scope user` makes it available in every project):
  ```
  claude mcp add --scope user luma-beats -- npx -y luma-beats-mcp@latest
  ```
- Claude desktop app without the extension: Settings → Developer → Edit Config, add under `mcpServers`, then restart Claude:
  ```json
  "luma-beats": { "command": "npx", "args": ["-y", "luma-beats-mcp@latest"] }
  ```
- Other apps that run local (stdio) MCP servers (Cursor, VS Code, Gemini CLI, LM Studio…) take the same JSON in their
  MCP settings.

**Or install it globally** and use the `luma-beats-mcp` command:
```
npm install -g luma-beats-mcp
```
- Claude Code: `claude mcp add --scope user luma-beats -- luma-beats-mcp`
- Other apps: `"luma-beats": { "command": "luma-beats-mcp" }`
- Update later with `npm update -g luma-beats-mcp`; remove with `npm uninstall -g luma-beats-mcp`.

Settings go after the command, e.g. `npx -y luma-beats-mcp@latest --folders ~/Samples/Drums --backups ~/LumaBackups`,
or in `env` in the JSON (see [Settings](#settings)).

To check that it runs: `npx -y luma-beats-mcp@latest` prints "MCP server ready" and waits (Ctrl+C to stop). To check
the installed version: `npm view luma-beats-mcp version` (latest on npm) or `npm ls -g luma-beats-mcp` (global install).

### 3. From this folder (working on LumaTools)

`cd mcp/luma-beats && npm install`. Claude Code in the LumaTools folder picks it up from `.mcp.json` (approve it the
first time); it runs this folder's `server.mjs`, so changes take effect when the server is reconnected (`/mcp`).

### Then

Open LumaTools (https://luma.tools/luma1/, or locally `npx http-server public -p 8081` and
http://localhost:8081/luma1/) and click **MCP Off** in the top bar so it reads **MCP On** (green when connected).
It stays on next time. A copy opened straight from a file (`file://`) isn't let in unless allowed (see Settings).

Then ask for a beat. You don't need to name the server or its tools.

Apps that only connect to remote MCP servers over the internet can't use it: the server has to run on the computer
where LumaTools is open. Several chats or apps can use it at once: the first copy of the server holds the link to the
page and the others go through it.

The server tells the assistant about the Luma-1 (voices, levels, ratchets, swing, what the hardware can't play) and gives
genre starting points, so any capable model can use it. How good the beats are depends on the model.

### Settings

| Setting | Environment | Command line | Default |
|---|---|---|---|
| Sample folders | `LUMA_BEATS_SAMPLE_FOLDERS` (JSON `[{label, path}]`) | `--folders <dir>…` / `--folder <dir>` | `~/.config/luma-beats/sample_folders.json` |
| Freesound API key | `FREESOUND_API_KEY` | | `~/.config/luma-beats/freesound_api_key` |
| Backups folder | `LUMA_BEATS_BACKUPS` | `--backups <dir>` | `~/Documents/LumaTools Backups` |
| Let in pages opened from disk | `LUMA_BEATS_ALLOW_FILE_PAGES=1` | `--allow-file-pages` | off |
| Port | `LUMA_BEATS_PORT` | | 47811 |

## Releasing

1. Change the version in all three places: `package.json`, `manifest.json` and `server.mjs` (`VERSION`); also run
   `npm install --package-lock-only` so `package-lock.json` follows. A version can be published only once.
2. **npm** (needs an npm account with two-factor authentication, and `npm login`):
   ```
   cd mcp/luma-beats
   npm pack --dry-run      # should list LICENSE, README.md, package.json, server.mjs
   npm publish             # asks for the 2FA check in the browser (or: npm publish --otp=123456)
   npm view luma-beats-mcp version
   ```
   npm may take a few minutes to make a new version available (it shows a `0.0.0-stage` placeholder meanwhile).
   The README on npmjs.com is the one in the published package, so it changes with the next version.
3. **Desktop extension**: `sh build_mcpb.sh` (or `--fresh` to install the dependencies from the lock file) writes
   `public/luma1/mcp/luma-beats.mcpb`, which deploys with the site. Check the manifest with
   `npx @anthropic-ai/mcpb validate manifest.json`.

## Tools

| Tool | What it does |
|---|---|
| `luma_status` | Kit sounds, pattern slots with hits, chains, tempo, voice settings, Luma-1 connected |
| `get_pattern` | A pattern as rows (`.` off, `x` soft, `X` loud, `o` open hat), ratchets, nudges, shuffle |
| `set_pattern` | Write a beat into the next empty slot (or a given one, with `overwrite`); refused if the Luma-1 couldn't play it |
| `set_chain` | Chain 1–8 → list of patterns |
| `play` / `stop` | Play a pattern or chain in the page |
| `set_playback` | BPM, hi-hat decay, per-voice pitch and volume |
| `synth_info` / `make_sound` / `play_sound` | Drum Synth presets and controls; synthesize a sound into a kit slot |
| `backup` | Save the kit and patterns as a bank zip in `~/Documents/LumaTools Backups` (`LUMA_BEATS_BACKUPS` changes it) |
| `new_pattern_bank` | Start an empty pattern bank (the kit stays) |
| `list_sample_folders` | Your own sample folders on this computer (set up in `~/.config/luma-beats/sample_folders.json`), with counts and subfolders |
| `search_local_samples` | Search them by name; knows old library abbreviations (BD, SNR, HHCL, XSTICK, CYM…) |
| `find_samples` | Search Freesound.org for free samples by words, license (CC0 by default) and length |
| `load_sample` | Load one (a file from your folders, a Freesound id, or a direct https link) into a kit slot, as is or with edits (trim, pitch, reverse, filters, distortion, echoes, drive, gate, fades), or into the Sample Editor |
| `sample_credits` | Title, author, license and link of each downloaded sound in the kit (bank zips get a CREDITS.txt) |
| `send_patterns_to_luma1` | Send all patterns to the connected Luma-1's active memory |

## Your own samples

List the folders that hold your samples in `~/.config/luma-beats/sample_folders.json`, each with a label:

```json
[
  { "label": "Fairlight CMI IIX", "path": "~/Documents/.../FAIRLIGHT CMI IIX LIBRARY" },
  { "label": "My Drums", "path": "~/Music/Samples/Drums" }
]
```

Any WAV, AIFF, MP3, FLAC, OGG or M4A file in them (and their subfolders) can be searched and loaded, as is or with
edits. Only files inside these folders can be read. After adding files, ask for a rescan (`list_sample_folders`
with `rescan`).

## Free samples (Freesound)

`find_samples` and `load_sample` use [Freesound.org](https://freesound.org), a library of hundreds of thousands of
Creative Commons sounds. It needs a free API key, which you set up yourself (never paste it into a chat):

1. Make a free account at freesound.org.
2. Get a key at https://freesound.org/apiv2/apply (any name, e.g. "LumaTools").
3. Save just the key in `~/.config/luma-beats/freesound_api_key`, for example:
   `mkdir -p ~/.config/luma-beats && pbpaste > ~/.config/luma-beats/freesound_api_key` (with the key copied).
   Or set `FREESOUND_API_KEY` in the server's environment.
4. Reconnect the luma-beats server in your AI app (in Claude Code: `/mcp` → luma-beats → Reconnect).

Licenses: searches default to **CC0** (public domain: use freely). **CC BY** sounds can be used if the author is
credited; the assistant tells you what to credit, `sample_credits` lists them, and Save Bank puts a CREDITS.txt in the
zip. **Non-commercial** (BY-NC) sounds are only for music you won't release or sell; they're used only if you ask.
Samples are Freesound's high-quality MP3 previews, which is more than the Luma-1's 8-bit sound needs.

## Safety

- The WebSocket listens on 127.0.0.1 only and accepts only LumaTools pages: served on this computer (localhost,
  127.0.0.1) or the hosted site (luma.tools, luma-tools.web.app). Pages opened from disk (`file://`) have the origin
  "null", which a sandboxed frame on any web site also has, so they're refused unless file pages are allowed; so are
  connections with no Origin (programs, not pages).
- Downloads are https only. Only files inside the sample folders can be read.
- The assistant writes into empty pattern slots unless asked to replace one; every change is one Undo step in the page.
- One LumaTools tab is linked at a time: a newer tab takes over and the older one's button turns off.
- `LUMA_BEATS_PORT` changes the port (the page then needs `window.LUMA_CLAUDE_PORT` set to match).
