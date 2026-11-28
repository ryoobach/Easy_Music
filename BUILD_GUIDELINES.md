# Easy Music Build Guidelines

## Project identity
- Repository: `ryoobach/Easy_Music`
- Product name: Easy Music
- Initial target: responsive installable web app (PWA)
- Keep the existing repository and application identity; do not create a replacement project.

## Required workflow
1. Read this file and `feedback.md` before every implementation/build.
2. Implement and build in GitHub Actions; do not ask the user to edit source code locally.
3. Record user feedback, implementation decisions, test results, and build failures in `feedback.md`.
4. Keep build output and app-visible version values consistent.
5. Increase the version only after a successful build. Failed attempts do not consume a version number.
6. Preserve existing user settings and saved music presets when updating the app. Do not clear browser local storage during upgrades.
7. Keep the approved ChatGPT knot symbol containing “JS” consistent across the app icon, header, launch experience, and About dialog.
8. About dialog must appear on every app launch and show app name, version, development date, and both creator identities.
9. Credit line must be exactly: `Ryoo Jaesang & 최피디`. Do not use “공동제작”.
10. Keep the UI Korean-first, responsive, and easy to operate on mobile and desktop.

## Product behavior agreed with the user
- A default “하루 종일” music preset is the baseline.
- Additional presets may apply to a selected time range; the default preset resumes outside those ranges.
- Time selection uses a seamless 24-hour ruler with larger, separate hour labels and no visible gaps between segments; the 48 underlying half-hour segments remain independently selectable.
- Language, release decade, vocal style, and genre are multi-select filters with an “추가” option. Long-pressing a user-added option opens a submenu with “수정” and “삭제”; do not show a permanent × delete button. Built-in options are protected.
- BPM uses two horizontal button rows stacked vertically: maximum BPM on the top row, minimum BPM on the bottom row. The minimum must never exceed the maximum.
- “리스트에 추가” stores the current selection in the list below the form.
- List entries have no permanent edit/delete buttons. Long-press opens a small menu with “수정” and “삭제”; deletion requires confirmation.
- Do not claim YouTube playback or recommendations are implemented until they are actually connected and tested.

## Supported native platforms
- Android: build an installable APK with Capacitor; keep application ID `com.ryoo.easymusic` stable.
- Windows x64: package a portable x64 ZIP containing the Electron desktop application; keep product name and app identity consistent.
- Use the same selected approved ChatGPT knot symbol containing “JS” artwork for Android launcher icon, Windows executable icon, app header, and About dialog.
- Build Android and Windows x64 independently in GitHub Actions and upload separate versioned artifacts.

## Build validation
- Validate HTML/CSS/JavaScript/manifest before packaging.
- Run `node --check app.js` and JSON parsing for `manifest.json`.
- Package the complete PWA, including the icon, into a versioned ZIP artifact.
- Store actionable failure details in `feedback.md`.

- Each non-time filter (language, release decade, BPM range, vocal style, and genre) has its own independent “랜덤” toggle beside its heading. When enabled, selected multi-choice values form a random candidate pool; BPM randomization selects tracks randomly within the chosen minimum/maximum range. Save each toggle with its preset and restore it when editing. Time selection itself has no random toggle.
