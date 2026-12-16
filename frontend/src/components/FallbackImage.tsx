import { useState, type ImgHTMLAttributes, type ReactNode } from "react";

type FallbackImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, "alt" | "onError" | "src"> & {
  alt: string;
  // Shown instead of the browser's broken-image icon when there is no picture or it fails to load (#683).
  fallback: ReactNode;
  src: string | null;
};

export function FallbackImage({ alt, fallback, src, ...imageProps }: FallbackImageProps) {
  // The picture that failed, so a new one (a fresh upload, a card's other face) still gets its try.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (!src || src === failedSrc) {
    return <>{fallback}</>;
  }

  return <img {...imageProps} alt={alt} onError={() => setFailedSrc(src)} src={src} />;
}
