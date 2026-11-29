CREATE TABLE telegram_alert_state (
  timeframe TEXT PRIMARY KEY,
  alert_key TEXT NOT NULL,
  price NUMERIC(12, 2),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
