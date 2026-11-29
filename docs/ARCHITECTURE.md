# Architecture

Gitaru shares one responsive web interface across platforms.

- **Windows:** Electron renders the interface and runs `electron/engine.cjs`. Direct HTTP downloads support progress, cancellation, retries, and partial resume. Standalone yt-dlp and FFmpeg sidecars support authorized media sources and audio conversion.
- **Android:** Capacitor renders the interface. Kotlin native code uses a foreground download service for progress, notifications, MediaStore storage, pause/cancel, shared URLs, and file opening.
- **State:** Browser local storage holds settings and history.
- **Security:** HTTP/HTTPS only, private-network targets blocked, filenames sanitized, and storage availability checked.
