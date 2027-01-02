/** The Worker's typed bindings and vars. Secrets are set with `wrangler secret put`, never in the tracked `wrangler.toml`. */
export interface Env {
  /** Algorithm state and event cursors. Used only through `stateStore.ts`. */
  readonly DB: D1Database;
  /** Published page artifacts. */
  readonly ARTIFACTS: R2Bucket;
  /** Secret. */
  readonly TBA_API_KEY: string;
  /**
   * Secret TBA signs webhook bodies with (`X-TBA-HMAC`). The same value goes in the TBA account's
   * webhook entry. Optional so the unset case is handled: `tbaWebhook.ts` answers 503.
   */
  readonly TBA_WEBHOOK_SECRET?: string;
  /** TBA base URL. The replay rig overrides it at deploy time (see docs/worker-operations.md). */
  readonly TBA_BASE_URL: string;
  /**
   * Comma separated ids that fold live. It does not affect what is published. Optional because a
   * deploy time `--var` override may not carry it: unset falls back to `DEFAULT_LIVE_ALGORITHM_IDS`.
   */
  readonly LIVE_ALGORITHM_IDS?: string;
  /** Secret. Where `alerts.ts` posts. Unset, alerts are only logged. */
  readonly ALERT_WEBHOOK_URL?: string;
}
