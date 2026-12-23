# Windows and macOS

Lurkbox is built for SteamOS and Linux first. Windows and macOS builds come from the same code and are attached to
each release, but they are **unsigned** and less tested.

| System | File |
|---|---|
| Windows 10 / 11 (x64) | `Lurkbox-<version>-setup-x64.exe` (installs for your user, no admin rights) or `Lurkbox-<version>-portable-x64.exe` |
| macOS (Apple Silicon) | `Lurkbox-<version>-mac-arm64.dmg` |
| macOS (Intel) | `Lurkbox-<version>-mac-x64.dmg` |

Check a download against `SHA256SUMS.txt` (whose Ed25519 signature `SHA256SUMS.txt.sig` verifies with the key in
`packages/core/src/shared/updates.js`).

## First start

- **Windows:** SmartScreen says "Windows protected your PC". Choose **More info**, then **Run anyway**.
- **macOS:** drag Lurkbox to Applications. The first time, right-click (or Control-click) Lurkbox and choose **Open**,
  then **Open** again. If macOS says the app is damaged, run `xattr -dr com.apple.quarantine /Applications/Lurkbox.app`.

## What differs from Linux

- **Updates:** Lurkbox tells you when a new version is out and shows the release page. The in-app download and restart
  is for the AppImage only.
- **Steam integration:** library art syncing, Steam's on-screen keyboard and the Floater audio handling are Linux/SteamOS
  features. Controllers work through the browser's gamepad support (Steam Input's virtual pad included).
- **Hardware video decoding** uses the system's decoders (Media Foundation, VideoToolbox) instead of VA-API.
- The mini player, screenshots (saved to your Pictures folder), the sleep timer and everything else work the same.

## Building

`npm run dist:win -w apps/desktop` on Windows, `npm run dist:mac -w apps/desktop` on macOS (electron-builder only builds
these on their own systems). CI builds Windows for every pull request and both on main ("Windows build", "macOS build") and the release
workflow attaches them. Both dmgs are built on an Intel macOS runner; GitHub's Apple Silicon runners often have no
capacity. If a release still goes out without the macOS build, run the **Release macOS backfill** workflow with the
tag: it adds the dmgs and re-signs `SHA256SUMS.txt`.
