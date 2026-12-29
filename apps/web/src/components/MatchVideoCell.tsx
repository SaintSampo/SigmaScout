import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { parseMatchVideoKey, youTubeEmbedUrl } from "../lib/matchVideo.js";

export interface MatchVideoCellProps {
  /** Used only for the `data-testid`. */
  matchKey: string;
  /** e.g. "Qual 12". Used in the accessible name and dialog title. */
  matchLabel: string;
  /** The raw video key; absent when the match has no video. */
  videoKey?: string;
}

/**
 * Renders nothing when `videoKey` is absent or does not parse, so a bad key
 * never reaches the iframe `src`.
 *
 * `DialogContent` mounts only while open, which keeps a long event page at zero
 * iframes. Do not pass `forceMount` to `DialogPortal` or `DialogContent`.
 */
export function MatchVideoCell({ matchKey, matchLabel, videoKey }: MatchVideoCellProps) {
  const parsed = parseMatchVideoKey(videoKey);
  if (parsed === undefined) return null;

  const accessibleName = `Watch video: ${matchLabel}`;

  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          className="match-video-trigger"
          aria-label={accessibleName}
          data-testid={`match-video-trigger-${matchKey}`}
        >
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
            <path d="M4 2.5v11l9-5.5z" fill="currentColor" />
          </svg>
        </button>
      </DialogTrigger>
      <DialogContent className="match-video-dialog" data-testid={`match-video-dialog-${matchKey}`}>
        <DialogTitle>{matchLabel}</DialogTitle>
        <div className="match-video-frame">
          <iframe
            title={accessibleName}
            src={youTubeEmbedUrl(parsed)}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            loading="lazy"
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
