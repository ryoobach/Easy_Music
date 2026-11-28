# Easy Music Feedback & Build Log

## 2026-11-28 — Initial implementation build

### User-approved design
- The Easy Music brand mark is the selected music note surrounded by a luminous orbit; retain it in the in-app header and About hero.
- The user's ChatGPT-knot + JS mark is the native launcher/executable icon and the ChoiPD creator mark in About.
- Show the About dialog every time the app launches.
- Display both creator identities and the exact credit line: **Ryoo Jaesang & 최피디**.
- Base music selection applies all day; scheduled selections apply only during their selected times and the base selection resumes outside those ranges.
- The time picker has 48 half-hour slots across 24 hours, displayed as a compact timeline.
- Language, release decade, vocal style, and genre are multi-select lists with an “추가” control.
- BPM selection has separate minimum and maximum rows.
- Add selections using “리스트에 추가”; saved selections appear in a list box.
- Long-press a list item to access “수정” or “삭제”; deletion asks for confirmation. No permanent edit/delete buttons.

### Initial repository review
- Existing repository: `ryoobach/Easy_Music`
- Existing project was a responsive web/PWA skeleton with a GitHub Actions ZIP packaging workflow.
- `BUILD_GUIDELINES.md` and `feedback.md` were added as required project records.
- Existing `assets/icon.svg` is the Easy Music music-orbit mark.

### Initial implementation and CI
- PWA build succeeded on run [46156967235](https://github.com/ryoobach/Easy_Music/actions/runs/46156967235), version 1.00.
- Android and Windows x64 native targets use stable Android ID `com.ryoo.easymusic` and Windows product name `Easy Music`.
- Version remains 1.00 until both native platform jobs pass.

## 2026-11-28 — Filter item management
- User-added language, decade, vocal, and genre options can be edited/deleted by long-press or right-click; built-in options are protected.
- The BPM display has maximum on the top row and minimum on the bottom row.
- Time selection is a continuous ruler with larger hour labels and 48 independently selectable half-hour segments.
- Every non-time filter has its own independent random toggle; settings are stored with each preset. Actual track selection/playback is not connected yet.

## 2026-11-29 — Native icon, app title, and Android SDK build correction

### User feedback
- Apply both agreed visual identities: Easy Music music-orbit artwork and the ChatGPT-knot + JS artwork.
- Make the app title explicit and consistent on Android and Windows.

### Implementation
- Added `assets/our-icon.svg` as the shared ChatGPT-knot + JS artwork.
- Generated Android launcher PNG and Windows ICO from that same SVG; retained the music-orbit mark in the app header and About hero.
- Added the JS artwork beside 최피디 in the About creator row.
- Kept the visible product title, Android app label, Electron window title, and Windows product name as `Easy Music`.
- Updated the PWA shortcut icon to the JS mark.
- Version remains 1.00; no version increase until the native Android and Windows x64 builds both succeed.

### Previous Android build failure and correction
- Failed run: [46158464442](https://github.com/ryoobach/Easy_Music/actions/runs/46158464442).
- Exact cause: `android-actions/setup-android` received the three SDK package names as one newline-delimited string and passed them to `sdkmanager` as one invalid package name.
- Correction: changed the action input to a comma-separated package list: `platform-tools,platforms;android-35,build-tools;35.0.0`.
- Windows x64 job from the previous run was still running when this correction was prepared; verify its result separately.

### Workflow syntax correction
- The first icon-update commit accidentally left a trailing brace at the end of the workflow YAML, so GitHub rejected the workflow before creating jobs (runs 46158890943 and 46158908531; zero jobs were scheduled).
- Removed the stray brace. This was a workflow-file syntax issue, separate from the Android SDK package-list correction above.

### Android SDK package argument format refinement
- The retry on run [46158947629](https://github.com/ryoobach/Easy_Music/actions/runs/46158947629) confirmed the action's `packages` input is a space-separated list (its documented default is `tools platform-tools`), not comma-separated.
- Changed the value to `platform-tools platforms;android-35 build-tools;35.0.0` so sdkmanager receives three separate package arguments.
- Android build remains unverified until a subsequent APK artifact is uploaded.
