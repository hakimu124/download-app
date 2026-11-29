# GITARU

**Paste. Choose Quality. Download.**

Gitaru is a local-first media downloader for Windows and Android. It has no account system or Gitaru backend.

## Installation

Open the [Gitaru GitHub Releases page](https://github.com/hakimu124/download-app/releases) and download the appropriate package:

- Android: [Download the v1.0.1 APK](https://github.com/hakimu124/download-app/releases/download/v1.0.1/Gitaru-v1.0.1-Android.apk)
- `Gitaru-v<version>-Windows-x64-Portable.exe`
- `Gitaru-v<version>-arm64.apk`
- `Gitaru-v<version>-universal.apk`

On Windows, run the portable `.exe`; it does not install system-wide. On Android, install the ARM64 APK on modern 64-bit phones, or choose the universal APK for a broader device range. If Android blocks installation, allow installs for the browser or file manager used to open the APK.

## Publishing a GitHub Release

1. For signed Android updates, configure the persistent release keystore in repository Actions secrets: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD`. Without all four secrets, the workflow builds a debug APK suitable for fresh installs.
2. Push the project to GitHub and ensure Actions are enabled.
3. Create and push a version tag, for example `git tag v1.0.0` and `git push origin v1.0.0`.
4. In **Actions**, confirm the workflow builds the Windows and Android assets.
5. Open **Releases**. The workflow publishes the compiled APKs and Windows portable executable.

The release workflow publishes a debug APK when signing secrets are absent. A debug APK signed on GitHub Actions may not update an APK signed with another key; uninstall the existing app first or configure the same persistent release keystore for signed updates.

Only download media you are permitted to download. Gitaru does not bypass DRM, login requirements, or access controls, and it does not remove watermarks.

## Development

Requirements: Node.js 20+, npm.

```powershell
npm install
npm run prepare:icons
npm run build:web
npm run dev
```

For browser-preview development, `npm run dev:web` can inspect media pages through a same-origin local endpoint when `yt-dlp` is available. The browser preview does not perform verified downloads; use `npm run dev` to test downloads in the Windows app.

Windows package:

```powershell
npm run prepare:icons
npm run prepare:sidecars
npm run dist:win
```

Android package:

```powershell
npm run prepare:icons
npm run build:web
npx cap sync android
gradle -p android assembleDebug
```

Android builds require JDK 17, Android SDK Platform 34 / Build Tools 34.0.0, and Gradle 8.7. This project does not include Gradle wrapper scripts. The debug build is signed with the local debug key; a release build requires `GITARU_KEYSTORE_PATH`, `GITARU_KEYSTORE_PASSWORD`, `GITARU_KEY_ALIAS`, and `GITARU_KEY_PASSWORD`.

## Troubleshooting

- Browser preview can inspect media pages in development when `yt-dlp` is available, but verified downloads require the Windows or Android app.
- If an Android update reports a signature mismatch, it was signed with a different release key. Keep the same keystore in the GitHub Actions secrets for every release.
- The Windows portable executable is not code-signed. Windows may show an unknown-publisher warning; only run packages you trust from your own release page.

## Features

- Direct HTTP/HTTPS media inspection and downloading
- Local yt-dlp and FFmpeg integration on Android and Windows for authorized supported sources
- Video and audio format/quality selection
- Progress, download speed, remaining time, cancellation, pause/resume, and retry
- Download history, local settings, and destination-folder selection
- Android foreground service, notification progress, media storage integration, and share-intent URL input
- Private-network address protection and sanitized file names

## License

Gitaru is distributed under GPL-3.0-only; see [LICENSE](./LICENSE). Third-party notices and source links are in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

## Privacy

Gitaru does not use accounts, analytics, passwords, or a Gitaru server. URLs are sent directly to the source selected by the user.
