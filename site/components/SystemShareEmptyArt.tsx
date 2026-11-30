"use client";

/**
 * The illustration for the share confirmation route's "nothing to publish"
 * state. It is a self-contained SVG so it inherits the theme through CSS
 * variables and needs no extra asset request. Drawn in the Nature Interface
 * palette: a sheet of paper drifting away from an open tray.
 */
export default function SystemShareEmptyArt() {
  return (
    <svg
      className="system-share-empty-art"
      viewBox="0 0 240 160"
      role="img"
      aria-label="一张纸从空的托盘上飘走的插图"
      focusable="false"
    >
      <defs>
        <linearGradient id="system-share-empty-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgba(var(--nature-accent-rgb), 0.18)" />
          <stop offset="100%" stopColor="rgba(var(--nature-accent-rgb), 0.02)" />
        </linearGradient>
        <linearGradient id="system-share-empty-tray" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgba(var(--nature-border-rgb), 0.16)" />
          <stop offset="100%" stopColor="rgba(var(--nature-border-rgb), 0.06)" />
        </linearGradient>
      </defs>

      <circle cx="120" cy="74" r="62" fill="url(#system-share-empty-sky)" />

      {/* the drifting sheet */}
      <g transform="rotate(-14 128 54)">
        <rect
          x="104"
          y="24"
          width="52"
          height="66"
          rx="7"
          fill="rgba(var(--nature-surface-rgb), 0.92)"
          stroke="rgba(var(--nature-accent-rgb), 0.5)"
          strokeWidth="1.6"
        />
        <rect
          x="113"
          y="38"
          width="34"
          height="3.6"
          rx="1.8"
          fill="rgba(var(--nature-accent-rgb), 0.5)"
        />
        <rect
          x="113"
          y="48"
          width="26"
          height="3.6"
          rx="1.8"
          fill="rgba(var(--nature-border-rgb), 0.34)"
        />
        <rect
          x="113"
          y="58"
          width="30"
          height="3.6"
          rx="1.8"
          fill="rgba(var(--nature-border-rgb), 0.26)"
        />
        <rect
          x="113"
          y="68"
          width="18"
          height="3.6"
          rx="1.8"
          fill="rgba(var(--nature-border-rgb), 0.2)"
        />
      </g>

      {/* motion trails */}
      <path
        d="M96 96c-8 4-14 9-18 15M158 98c8 5 13 11 16 17"
        stroke="rgba(var(--nature-accent-rgb), 0.34)"
        strokeWidth="2"
        strokeLinecap="round"
        fill="none"
      />

      {/* empty tray */}
      <path
        d="M58 118h124a8 8 0 0 1 8 8v10a8 8 0 0 1-8 8H58a8 8 0 0 1-8-8v-10a8 8 0 0 1 8-8Z"
        fill="url(#system-share-empty-tray)"
        stroke="rgba(var(--nature-border-rgb), 0.34)"
        strokeWidth="1.6"
      />
      <path
        d="M66 130h108"
        stroke="rgba(var(--nature-border-rgb), 0.24)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
