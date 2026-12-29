/**
 * Picks one robot photo URL from TBA's media list: an allowed type with an
 * `https://` `direct_url`, preferring `preferred`, else TBA's order; `null` if
 * none. Filtering by type first keeps avatar base64 and social entries out. The
 * `https://` check keeps bad values out of an image source.
 */
import type { TbaMedia } from "./schemas.js";

export const PHOTO_MEDIA_TYPES = ["imgur", "cdphotothread", "instagram-image"] as const;

function isPhotoBearing(media: TbaMedia): boolean {
  return (PHOTO_MEDIA_TYPES as readonly string[]).includes(media.type);
}

function hasUsableDirectUrl(media: TbaMedia): media is TbaMedia & { direct_url: string } {
  return typeof media.direct_url === "string" && media.direct_url.length > 0 && media.direct_url.startsWith("https://");
}

export function pickRobotPhotoUrl(media: TbaMedia[]): { imageUrl: string; mediaType: string } | null {
  const candidates = media.filter(isPhotoBearing).filter(hasUsableDirectUrl);
  if (candidates.length === 0) return null;

  const preferred = candidates.find((entry) => entry.preferred === true);
  const chosen = preferred ?? candidates[0];
  if (!chosen) return null; // unreachable — candidates.length > 0 guarantees this, kept for exhaustiveness

  return { imageUrl: chosen.direct_url, mediaType: chosen.type };
}
