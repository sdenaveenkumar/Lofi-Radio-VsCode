# Change Log

## [0.2.0] - 2026-12-12

- **Added**: Zero-setup **Sidebar Webview Player** (`Lofi Radio` Activity Bar icon) with theme-adaptive UI, animated equalizer, clickable station cards, and automatic HTML5 `<audio>` fallback (`lofiRadio.playbackMode`).
- **Added**: 100% offline **Procedural Ambient Sound Mixer** (Rain, Fireplace, Vinyl Crackle, Brown Noise) with independent volume sliders.
- **Added**: Full **Pomodoro Work/Break Focus Loop** (`25/5`, `50/10`, `15/3`, custom) with automatic pause on break, auto-resume on focus, and daily completed-session counter.
- **Added**: Inline **★ Favorite Station Pinning** in QuickPick & Sidebar plus **Smart Stream Health Fallback** when a stream exhausts retries.
- **Added**: Live **"Now Playing" ICY track metadata** over `mpv` IPC (`lofiRadio.showTrackInStatusBar`), **Multi-Window Audio Guard**, and **Volume Up/Down (±10%)** commands.
- **Added**: MIT `LICENSE`, VS Code Marketplace metadata, and GitHub Actions CI workflow (`.github/workflows/ci.yml`).

## [0.1.0] - 2026-12-12

- **Fixed**: Race condition on rapid play/stop toggles, shell-free executable detection with macOS/Windows fallback paths, and ESM test compatibility.
- **Added**: 6 curated stations, custom stations setting, live `mpv` IPC volume control, sleep timer, auto-reconnect, and OutputChannel diagnostics.
- **Changed**: Switched activation event to `onStartupFinished` and lowered `engines.vscode` to `^1.80.0`.

## [0.0.1]

- Initial release with status bar toggle and `mpv` / `ffplay` / `cvlc` support.
