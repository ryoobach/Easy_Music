# Easy Music diagnostic logs

Easy Music uploads diagnostic batches automatically while the Windows app is running.

- The first automatic upload is attempted one minute after startup, then every 15 minutes while the app is open.
- Renderer errors trigger an earlier upload attempt, with a two-minute minimum interval to avoid excessive commits.
- Upload requires a GitHub Fine-grained token for `ryoobach/Easy_Music` with Contents: Read and write permission. The token is encrypted on the user's PC with Electron safeStorage and is never uploaded.
- Each batch is a separate timestamped file under `YYYY/MM/DD/`. Only newly appended WinAmp/WACUP diagnostic lines are included after a successful upload.
- Reports may contain app version, OS/architecture, Electron/Node versions, playback/playlist state, warnings, errors, and execution stages.
- This repository is public. Before upload, the app redacts GitHub tokens, bearer credentials, email addresses, and known Windows profile/application-data paths.
- Failed uploads do not advance the upload cursor; local logs are retained so the next attempt can retry them.
- Do not manually add passwords, access tokens, private URLs, or personal information to diagnostic logs.
