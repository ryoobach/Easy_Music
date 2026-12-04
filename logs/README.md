# Easy Music diagnostic logs

Windows Easy Music uploads two independent diagnostic files automatically while the app is running.

- The first automatic upload is attempted one minute after startup, then every 15 minutes while the app is open.
- Renderer errors trigger an earlier upload attempt, with a two-minute minimum interval to avoid excessive commits.
- Easy Music renderer/application diagnostics are saved as `easy-music-<timestamp>.log`.
- WinAmp/WACUP bridge, playback integration, and MP3 supply diagnostics are saved separately as `winamp-wacup-<timestamp>.log`.
- Both files are placed under the same date folder: `YYYY/MM/DD/`.
- Upload requires a GitHub Fine-grained token for `ryoobach/Easy_Music` with Contents: Read and write permission. The token is encrypted on the user's PC with Electron safeStorage and is never uploaded.
- Only newly appended WinAmp/WACUP diagnostic lines are sent after a successful WinAmp/WACUP log upload. If that upload fails, its byte offset is not advanced and the next attempt retries it.
- Reports may contain app version, OS/architecture, Electron/Node versions, playback/playlist state, warnings, errors, and execution stages.
- This repository is public. Before upload, the app redacts GitHub tokens, bearer credentials, email addresses, and known Windows profile/application-data paths.
- Failed uploads do not advance the WinAmp/WACUP upload cursor; local logs are retained so the next attempt can retry them.
- Do not manually add passwords, access tokens, private URLs, or personal information to diagnostic logs.
