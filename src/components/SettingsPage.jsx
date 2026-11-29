import React from "react";
import { IconFolder } from "./Icons.jsx";

export function SettingsPage({
  settings,
  onUpdateSettings,
  appInfo,
  onChooseFolder,
  onOpenFolder
}) {
  const isAndroid = appInfo?.platform === "android";

  return (
    <section className="page-section">
      <div className="section-heading">
        <div>
          <p>Preferences</p>
          <h1>Settings</h1>
        </div>
      </div>

      <div className="settings-card">
        <div className="setting-row">
          <div>
            <strong>Appearance</strong>
            <p>Dark mode is active by default for high-contrast viewing</p>
          </div>
          <select
            aria-label="Theme"
            value={settings.theme}
            onChange={(e) => onUpdateSettings({ theme: e.target.value })}
          >
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </div>

        <div className="setting-row">
          <div>
            <strong>Destination folder</strong>
            <p className="mono-break">
              {settings.folder || appInfo?.defaultFolder || "System Downloads folder"}
            </p>
          </div>
          <div className="setting-actions">
            <button type="button" className="secondary-button compact" onClick={onOpenFolder}>
              <IconFolder />
              <span>Open</span>
            </button>
            {!isAndroid && (
              <button type="button" className="secondary-button compact" onClick={onChooseFolder}>
                Choose
              </button>
            )}
          </div>
        </div>

        <div className="setting-row">
          <div>
            <strong>Auto-inspect pasted links</strong>
            <p>Automatically load available resolutions and formats when a link is pasted</p>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.autoInspect}
              onChange={(e) => onUpdateSettings({ autoInspect: e.target.checked })}
            />
            <span className="slider" />
          </label>
        </div>

        <div className="setting-row">
          <div>
            <strong>Prevent duplicate downloads</strong>
            <p>Warn before re-downloading media already saved in your history</p>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.preventDuplicates}
              onChange={(e) => onUpdateSettings({ preventDuplicates: e.target.checked })}
            />
            <span className="slider" />
          </label>
        </div>

        <div className="setting-row">
          <div>
            <strong>Completion notifications</strong>
            <p>Show a native system notification when a download finishes</p>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.notifications}
              onChange={(e) => onUpdateSettings({ notifications: e.target.checked })}
            />
            <span className="slider" />
          </label>
        </div>
      </div>

      <div className="settings-card secondary-card">
        <div className="setting-row">
          <div>
            <strong>Download Engine</strong>
            <p>
              {appInfo?.platform === "android"
                ? "Android Native Foreground Downloader (MediaStore + HTTP Range resume)"
                : appInfo?.capabilities?.ytdlp
                  ? `yt-dlp${appInfo?.capabilities?.ffmpeg ? " + FFmpeg" : ""} & Native HTTP/S Engine`
                  : "Native HTTP/S Direct Media Engine"}
            </p>
          </div>
          <span className="pill pill-completed">v{appInfo?.version || "1.0.0"}</span>
        </div>

        <div className="setting-row">
          <div>
            <strong>Privacy & Legal</strong>
            <p>
              Gitaru operates 100% locally on your device with no accounts, analytics, or external
              developer server. Gitaru does not bypass DRM, paywalls, or access controls.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
