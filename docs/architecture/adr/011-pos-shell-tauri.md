# ADR 011: POS shell
Status: Accepted (Windows first)
## Options
1. Tauri 2 desktop (WebView2 + Rust). 2. Electron. 3. Browser PWA. 4. Capacitor (Android).
## Decision
Tauri 2 on Windows 10+ touchscreens, shared React POS UI. Rust side owns SQLite (ADR 003), the hardware bridge (ESC/POS over USB/Serial/Network/Bluetooth, cash drawer via printer kick, scale on serial, HID scanner as keyboard wedge with prefix/suffix handling, customer display) and the sync worker's durable timers. Each device sits behind a TypeScript interface with a simulator. Android is a later slice via Capacitor or Tauri Android depending on measured plugin support; RRA's own Android EBM is irrelevant to us.
## Consequences
Rust skills needed for the native layer; installer must bundle WebView2. Peripheral compatibility is verified on real devices in a later slice; simulators come first.

## Slice 1 deviation (recorded 2026-12-13)
Tauri/Rust is not built yet. Slice 1 ships the till as a Node till-agent (`node:sqlite`, sync worker, printer simulator, HTTP on localhost) serving the React UI. The agent's `LocalStore` schema and sync protocol are what the Tauri build will host natively. Reason: the Tauri/WebView2 toolchain and real hardware can't be exercised in this environment (Linux cloud VM); the shell is a packaging decision that does not change the offline design. Still open: Windows packaging, real device drivers, running the sync worker natively.
