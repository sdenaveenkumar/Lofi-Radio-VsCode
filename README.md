# Lofi Radio for VS Code

A minimalist, distraction-free lofi radio player, Pomodoro focus timer, and offline ambient sound mixer built right into VS Code. Stay in the flow without ever opening a browser tab.

## Features

- **Zero-Setup Playback + Native CLI Speed**: Uses `mpv`, `ffplay`, or `cvlc` when installed for ultra-low memory usage, and automatically falls back to the built-in **Sidebar HTML5 Audio Player** when no local player is installed.
- **Sidebar Player & Offline Ambient Mixer**: Theme-adaptive sidebar with animated equalizer bars, volume slider, clickable station cards, and a 100% offline Web Audio API mixer (**Rain**, **Fireplace**, **Vinyl Crackle**, **Brown Noise**) with independent volume controls.
- **Curated Stations, Favorites & Smart Fallback**: 14 built-in focus streams (Zeno.fm, SomaFM & Nightride FM) + custom HTTP/HTTPS streams (`lofiRadio.customStations`), inline `★` favorite pinning, and automatic health-probed fallback if a stream goes down.
- **Live "Now Playing" Metadata**: Displays real-time ICY track titles in the Status Bar and tooltip when streaming via `mpv`.
- **Pomodoro Focus Loop & Sleep Timer**: Repeating Focus/Break cycles (`25/5`, `50/10`, `15/3`, or custom) that pause music during breaks, auto-resume on focus, and track daily completed sessions.
- **Multi-Window Audio Guard**: Opening playback in a second VS Code window automatically hands off and stops audio in the previous window—zero overlapping streams.
- **Keyboard Shortcuts**:
  - `Ctrl+Alt+L` (`Cmd+Opt+L` on macOS) — Toggle Play/Stop
  - `Ctrl+Alt+S` (`Cmd+Opt+S` on macOS) — Select Station

## Optional CLI Audio Backends

Works out of the box via the Sidebar Webview, or install a native backend for headless background playback and live track metadata:
- [mpv](https://mpv.io/) *(Recommended — live IPC volume + "Now Playing" track titles)*
- [FFmpeg](https://ffmpeg.org/) (`ffplay`)
- [VLC](https://www.videolan.org/) (`cvlc`)

## Installation

### Build & Install Locally

```bash
git clone https://github.com/SdeNaveenKumar/Lofi-Radio-VsCode.git
cd Lofi-Radio-VsCode
npm install
npx @vscode/vsce package
code --install-extension lofi-radio-0.2.0.vsix --force
```

Or in VS Code: **Extensions** (`Cmd+Shift+X`) → **`...`** → **Install from VSIX...** → choose `lofi-radio-0.2.0.vsix`.

## Keyboard Shortcuts & Commands

All 11 commands have built-in, conflict-free shortcuts (using `Ctrl+Alt+R` / `Cmd+Opt+R` as the **R**adio chord prefix):

| Command | Windows / Linux | macOS |
| :--- | :--- | :--- |
| **Toggle Play/Stop** | `Ctrl+Alt+L` | `Cmd+Opt+L` |
| **Select Station** | `Ctrl+Alt+S` | `Cmd+Opt+S` |
| **Open Control Menu** | `Ctrl+Alt+R` `M` | `Cmd+Opt+R` `M` |
| **Open Sidebar Player & Mixer** | `Ctrl+Alt+R` `B` | `Cmd+Opt+R` `B` |
| **Toggle Favorite Station** | `Ctrl+Alt+R` `F` | `Cmd+Opt+R` `F` |
| **Set Volume** | `Ctrl+Alt+R` `V` | `Cmd+Opt+R` `V` |
| **Volume Up (+10%)** | `Ctrl+Alt+R` `Up` | `Cmd+Opt+R` `Up` |
| **Volume Down (-10%)** | `Ctrl+Alt+R` `Down` | `Cmd+Opt+R` `Down` |
| **Toggle Mute** | `Ctrl+Alt+R` `0` | `Cmd+Opt+R` `0` |
| **Start Pomodoro Focus Loop** | `Ctrl+Alt+R` `P` | `Cmd+Opt+R` `P` |
| **Set Sleep Timer** | `Ctrl+Alt+R` `T` | `Cmd+Opt+R` `T` |

## Settings

| Setting | Default | Description |
| :--- | :--- | :--- |
| `lofiRadio.playbackMode` | `"auto"` | `"auto"` (CLI with Webview fallback), `"cli"`, or `"webview"`. |
| `lofiRadio.defaultVolume` | `70` | Default volume level (`0–100`), updates live when changed. |
| `lofiRadio.preferredPlayer` | `"auto"` | Preferred CLI backend (`auto`, `mpv`, `ffplay`, `cvlc`). |
| `lofiRadio.autoReconnect` | `true` | Automatically retry up to 3 times before probing a fallback station. |
| `lofiRadio.showTrackInStatusBar` | `true` | Show live "Now Playing" track title in the Status Bar (`mpv`). |
| `lofiRadio.customStations` | `[]` | Array of `{ name, url, description? }` custom HTTP/HTTPS streams. |

## License

MIT — Designed by Naveen Kumar for developers who love the flow state.
