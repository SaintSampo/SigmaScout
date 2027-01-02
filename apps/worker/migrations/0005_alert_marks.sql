-- What the alert pass remembers between ticks: when a problem was first and last seen, and when
-- an alert for it was last sent. One row per problem key, plus one `webhook-accepted` row.
CREATE TABLE IF NOT EXISTS alert_marks (
  key          TEXT PRIMARY KEY,
  since_ms     INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  last_sent_ms INTEGER
);
