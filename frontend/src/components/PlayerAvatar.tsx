import type { ImgHTMLAttributes } from "react";

import { FallbackImage } from "./FallbackImage";

type PlayerAvatarProps = Omit<ImgHTMLAttributes<HTMLImageElement>, "alt" | "onError" | "src"> & {
  alt?: string;
  // Whose initials stand in for the picture.
  name: string;
  src: string | null;
};

// A player's picture, or their initials when they have none (#463) or it fails to load (#683).
export function PlayerAvatar({ alt = "", name, src, ...imageProps }: PlayerAvatarProps) {
  return (
    <FallbackImage
      {...imageProps}
      alt={alt}
      fallback={<img {...imageProps} alt={alt} src={initialsAvatarUri(name)} />}
      src={src}
    />
  );
}

function initialsAvatarUri(label: string): string {
  const initials = initialsFor(label);
  return `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#f5d59a"/>
          <stop offset="1" stop-color="#8fb8c9"/>
        </linearGradient>
      </defs>
      <rect width="160" height="160" rx="80" fill="url(#bg)"/>
      <text
        x="80"
        y="96"
        text-anchor="middle"
        font-family="Cinzel, Trajan Pro, Georgia, serif"
        font-size="58"
        font-weight="700"
        fill="#1f1407"
      >
        ${initials}
      </text>
    </svg>`
  )}`;
}

function initialsFor(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return "?";
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}
