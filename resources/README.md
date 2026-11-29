# Gitaru Sidecar Resources

When packaging Gitaru for Windows (`npm run dist:win`), `scripts/prepare-win-sidecars.mjs` populates this folder with:

- `yt-dlp.exe` (standalone official binary, Unlicense)
- `ffmpeg.exe` (for merging adaptive video+audio streams and converting audio formats)

These binaries are excluded from Git via `.gitignore` so the repository stays lightweight, and are bundled automatically during local builds and GitHub Actions release builds.
