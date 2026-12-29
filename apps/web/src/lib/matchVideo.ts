/** Parses TBA's video key, which ingest stores as is, sometimes with a timestamp. */

const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/** Longer input is rejected before any parsing. */
const MAX_INPUT_LENGTH = 512;

export interface MatchVideo {
    /** Validated 11 character YouTube id. */
  readonly id: string;
  /** Whole seconds into the video the player should start at, when the source carried a timestamp. */
  readonly startSeconds?: number;
}

/** Seconds from `95` or `1m35s` forms, else `undefined`. */
function parseTimestamp(raw: string): number | undefined {
  if (raw.length === 0) return undefined;
  if (/^\d+$/.test(raw)) return Number(raw);

  const compound = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (compound === null) return undefined;
  const [, hours, minutes, seconds] = compound;
  if (hours === undefined && minutes === undefined && seconds === undefined) return undefined;
  return Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0);
}

function extractStartSeconds(suffix: string): number | undefined {
  const params = new URLSearchParams(suffix);
  const value = params.get("t");
  if (value === null) return undefined;
  return parseTimestamp(value);
}

/** Watch, `youtu.be` and embed URLs only; any other host is rejected. */
function tryParseUrl(input: string): MatchVideo | undefined {
  const looksLikeUrl = /^https?:\/\//i.test(input) || /^(www\.)?youtu\.be\//i.test(input) || /^(www\.)?youtube\.com\//i.test(input);
  if (!looksLikeUrl) return undefined;

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return undefined;
  }

  const host = url.hostname.toLowerCase().replace(/^(www|m)\./, "");
  let id: string | undefined;
  if (host === "youtu.be") {
    id = url.pathname.slice(1).split("/")[0];
  } else if (host === "youtube.com") {
    if (url.pathname === "/watch") {
      id = url.searchParams.get("v") ?? undefined;
    } else if (url.pathname.startsWith("/embed/")) {
      id = url.pathname.slice("/embed/".length).split("/")[0];
    }
  }

  if (id === undefined || !YOUTUBE_ID_PATTERN.test(id)) return undefined;

  const timestampRaw = url.searchParams.get("t") ?? url.searchParams.get("start");
  const startSeconds = timestampRaw !== null ? parseTimestamp(timestampRaw) : undefined;
  return startSeconds === undefined ? { id } : { id, startSeconds };
}

/**
 * A validated video, or `undefined`. This is a security boundary: the id goes
 * into an iframe `src`, so never pass unrecognised input through.
 */
export function parseMatchVideoKey(raw: string | undefined): MatchVideo | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_INPUT_LENGTH) return undefined;

  const fromUrl = tryParseUrl(trimmed);
  if (fromUrl !== undefined) return fromUrl;
    // A URL that did not resolve must not be read as a bare id.
  if (/^https?:\/\//i.test(trimmed) || /^(www\.)?youtu\.be\//i.test(trimmed) || /^(www\.)?youtube\.com\//i.test(trimmed)) {
    return undefined;
  }

  const separatorIndex = trimmed.search(/[?&#]/);
  const idPart = separatorIndex === -1 ? trimmed : trimmed.slice(0, separatorIndex);
  if (!YOUTUBE_ID_PATTERN.test(idPart)) return undefined;
  if (separatorIndex === -1) return { id: idPart };

  const startSeconds = extractStartSeconds(trimmed.slice(separatorIndex + 1));
  return startSeconds === undefined ? { id: idPart } : { id: idPart, startSeconds };
}

/** `youtube-nocookie.com` embed URL with autoplay, since the reader just clicked. */
export function youTubeEmbedUrl(video: MatchVideo): string {
  const url = new URL(`https://www.youtube-nocookie.com/embed/${video.id}`);
  url.searchParams.set("autoplay", "1");
  if (video.startSeconds !== undefined) {
    url.searchParams.set("start", String(video.startSeconds));
  }
  return url.toString();
}
