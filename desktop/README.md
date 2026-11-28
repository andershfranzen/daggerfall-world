# Daggerfall World desktop client

A desktop app for Windows, macOS and Linux that runs the Daggerfall World game client in its own
window. It connects to `https://daggerfall.world/play.html` by default and reads your Daggerfall
`ARENA2` folder straight from disk, so the world loads on launch without a browser permission
prompt.

The app contains no game data. You need your own copy of Daggerfall; the files stay on your
computer and are never uploaded or copied.

## What it does

- **Servers.** Official (`https://daggerfall.world`), Local (`http://127.0.0.1:8080`) or a custom
  `http://` / `https://` address. The choice is remembered.
- **Game data.** Pick the `ARENA2` folder (or the install folder above it) once with the native
  folder picker, or let *Find my install* look in the usual Steam, GOG, Bethesda.net, Daggerfall
  Unity, DOSBox and Wine/Proton locations. The folder is validated and remembered permanently.
- **Sign-in.** Cookies and local storage persist between launches.
- **Connection problems.** If the server cannot be reached you get a screen with *Retry* and
  *Switch server* instead of a blank window. It retries by itself.
- **One window.** Starting the app a second time focuses the running window.

| Shortcut | Action |
| --- | --- |
| `F11`, `Alt+Enter` (macOS also `Ctrl+Cmd+F`) | Toggle fullscreen |
| `Ctrl+,` (macOS `Cmd+,`) | Launcher and settings |
| `Ctrl+Shift+R` (macOS `Cmd+Shift+R`) | Reload the game |

The first launch opens the launcher. Once a folder is set, the app goes straight into the game;
tick *Show this launcher every time the app starts* to change that.

## Requirements

- Node.js 22.13 or newer and npm
- For packaging: nothing extra on Windows and macOS. On Linux, `xvfb` is used for the end-to-end
  test, and Wine is needed only if you cross-build the Windows installers from Linux.

## Run from source

All commands run in this `desktop/` directory, on any of the three systems.

```sh
npm install
npm start          # run the app
npm run dev        # run with developer tools open
```

To try it against a server on your machine, start one from the repository root
(`npm install && npm run dev`), then choose **Local** in the launcher.

## Test

```sh
npm test           # unit tests and the Electron end-to-end test
npm run test:unit  # unit tests only; opens no window
```

The end-to-end test launches the real app against the real game server on a random port, with
synthetic game files and all state in a temp directory that is removed afterwards. It needs the
server dependencies too: run `npm install` in the repository root once. On Linux it runs under
`xvfb-run` when that is installed.

The unit tests (`test/desktop-*.test.mjs`) also run as part of the repository's `npm test`.

## Build installers

Build each system's packages on that system. Output goes to `desktop/dist/`.

| System | Command | Produces |
| --- | --- | --- |
| Windows | `npm run dist:win` | NSIS installer (`…-windows-x64-setup.exe`) and portable `.exe` |
| macOS | `npm run dist:mac` | `.dmg` and `.zip`, for Intel and Apple silicon |
| Linux | `npm run dist:linux` | `.AppImage`, `.deb` and `.tar.gz` |

`npm run pack` builds the unpacked app only, which is quick for checking a change.

The builds are unsigned. Windows SmartScreen and macOS Gatekeeper will warn about them until
signing certificates are set up; on macOS, right-click the app and choose *Open* the first time.

`.github/workflows/desktop.yml` runs the tests and builds all three sets of packages on
`ubuntu-latest`, `windows-latest` and `macos-latest`, and keeps them as workflow artifacts. It
publishes nothing.

## Where settings live

One small JSON file, `config.json`, in the app's user-data directory:

| System | Path |
| --- | --- |
| Windows | `%APPDATA%\Daggerfall World\` |
| macOS | `~/Library/Application Support/Daggerfall World/` |
| Linux | `~/.config/Daggerfall World/` |

It holds the server choice, the `ARENA2` path, display options and the window size. It never holds
credentials. Set `DFW_DESKTOP_USER_DATA` to an absolute path to keep all state somewhere else, for
example next to a portable copy.

## How the `ARENA2` bridge works

The game page is a normal web page from the selected server, in a sandboxed renderer
(`sandbox`, `contextIsolation`, no Node integration). The preload script exposes one small frozen
object to it:

```js
window.dfwDesktop.arena2.manifest()              // { ok, dir, files: [{ name, size, mtime }] }
window.dfwDesktop.arena2.read(name, start, end)  // Uint8Array of that byte range
window.dfwDesktop.arena2.choose()                // native folder picker, then like manifest()
```

`client/lib/desktop-bridge.js` turns the listing into the same lazy file objects the client
already uses for its localhost convenience, so the game readers work unchanged. In a browser the
object does not exist and that module does nothing. A server has to serve a client that includes
this module for the automatic load to happen; against an older client the app still works and the
page's own folder picker is used.

The main process is the only place that touches the disk, and it only serves:

- regular files directly inside the one folder you chose (no subfolders, no symlinks),
- whose names are in that folder's listing and look like Daggerfall 8.3 file names,
- to the main frame of the game window, when it is showing the selected server or a bundled page.

Paths, `..`, separators, encoded names and out-of-range reads are refused before any file is
opened. The page is told the folder's name, never its location.

## Layout

```
desktop/
  src/main.js       Electron main process: window, navigation guard, permissions, IPC
  src/preload.cjs   the contextBridge surface described above
  src/arena2.js     folder validation, read-only access, install detection
  src/servers.js    server choices, URL validation, navigation rules
  src/policy.js     who may call what; permission and shortcut rules
  src/config.js     settings file
  renderer/         launcher and connection-error pages (bundled, strict CSP)
  build/            app icon (original artwork; regenerate with `npm run icons`)
  scripts/          test runner, test harness, screenshot capture
```

`npm run capture` saves screenshots of the launcher, the connection-error screen and the game's
start screen to the git-ignored `progress/screenshots/agents/`. Add `-- --arena2 <folder>` with
your own install to also capture a view inside the world.

The bundled fonts are the same SIL Open Font License faces the game client ships
(`renderer/fonts/OFL-*.txt`, credits in `client/fonts/CREDITS.md`).
