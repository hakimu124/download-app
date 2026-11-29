import React from "react";

export function Logo({ small = false, showWordmark = true }) {
  return (
    <div className={`brand ${small ? "brand-small" : ""}`} aria-label="Gitaru">
      <svg className="logo-mark" viewBox="0 0 512 512" aria-hidden="true">
        <defs>
          <linearGradient id="gitaruMarkBg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#f4684f" />
            <stop offset="100%" stopColor="#d83f28" />
          </linearGradient>
        </defs>
        <rect x="24" y="24" width="464" height="464" rx="112" fill="url(#gitaruMarkBg)" />
        <path
          d="M342 184 A114 114 0 1 0 364 276 L276 276"
          fill="none"
          stroke="#ffffff"
          strokeWidth="48"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M256 176 L256 294 M210 250 L256 298 L302 250"
          fill="none"
          stroke="#ffffff"
          strokeWidth="34"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {showWordmark && !small && (
        <div className="brand-text">
          <span className="brand-name">GITARU</span>
          <span className="brand-tag">Paste. Choose Quality. Download.</span>
        </div>
      )}
    </div>
  );
}
