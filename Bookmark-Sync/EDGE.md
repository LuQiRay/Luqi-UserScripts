# Bookmark Sync for Edge

The **canonical management script** is `Bookmark-Sync.user.js`. Stay subscribes to it directly. The Edge build copies its bytes unchanged into `manager/unified.js`, and uses its `@version` for the Manifest V3 version. The native bookmark and background permission components live in `edge/`; do not commit generated `manager/unified.js` to that directory.

## Download and install

- [Versioned Edge ZIP releases](https://github.com/LuQiRay/UserScripts/releases)
- [Automatic builds and artifacts](https://github.com/LuQiRay/UserScripts/actions/workflows/bookmark-sync-edge.yml)

Extract the ZIP to a fixed directory. Open `edge://extensions`, enable developer mode, and load the folder containing `manifest.json`. On upgrades, close the extension manager page, replace files in the **same folder**, then click Reload. Do not uninstall first; extension storage is tied to the extension ID. Export a backup of Edge's native bookmarks before initial synchronization.

First configure the private GitHub vault in the extension settings, then unlock the background synchronizer in the popup. The built-in manager and background native synchronizer exchange changes via the same cloud vault; unlock the manager with the same password when using it. The separate Stay script is not required on Edge. The ZIP is not a store-signed CRX and cannot silently auto-update an unpacked installation.

## Build and test

Node.js 22 and Python 3 are sufficient; no npm dependencies are required.

```sh
npm --prefix Bookmark-Sync test
python3 Bookmark-Sync/build-edge.py --output dist-edge
```

The GitHub Actions workflow builds on changes to Bookmark Sync only, checks the sync regression tests, validates JavaScript, confirms the bundled management script is byte-identical, produces a versioned ZIP plus SHA-256, and publishes a versioned release if that version has not already been released. Increment `@version` when publishing a new installable version; an existing version's release assets are not overwritten.

The Windows native iCloud bridge is optional and not device-tested. The iOS iCloud and Baidu Netdisk file-transfer features remain manual; no Baidu OAuth automatic sync is included. Keep GitHub vault credentials in local extension configuration only, not in the source repository.
