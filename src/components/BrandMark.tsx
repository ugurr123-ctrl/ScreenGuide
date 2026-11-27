import React from 'react';

interface BrandMarkProps {
  size?: number;
  className?: string;
}

export const BrandMark: React.FC<BrandMarkProps> = ({ size = 28, className = '' }) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <defs>
        <linearGradient id="tavriqelo-sg-bg" x1="16" y1="2" x2="16" y2="30" gradientUnits="userSpaceOnUse">
          <stop stopColor="#7C3AED" />
          <stop offset="1" stopColor="#5B21B6" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="28" height="28" rx="8" fill="url(#tavriqelo-sg-bg)" />
      <rect
        x="7.5"
        y="9"
        width="17"
        height="14"
        rx="2.5"
        stroke="#FFFFFF"
        strokeWidth="2"
      />
      <rect x="10.5" y="12.5" width="6.5" height="2" rx="1" fill="#FFFFFF" />
      <rect x="10.5" y="16.5" width="4.5" height="2" rx="1" fill="#FFFFFF" fillOpacity="0.9" />
      <circle cx="19.5" cy="18" r="2.75" fill="#FFFFFF" />
      <circle cx="19.5" cy="18" r="1.25" fill="#131A36" />
    </svg>
  );
};
