CREATE TABLE order_confirmation_jobs (
    order_id integer PRIMARY KEY REFERENCES orders (id),
    recipient text NOT NULL,
    subject text NOT NULL,
    message_body text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
    attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    next_attempt_at timestamptz DEFAULT clock_timestamp(),
    delivered_at timestamptz,
    CHECK ((status = 'pending') = (next_attempt_at IS NOT NULL)),
    CHECK ((status = 'delivered') = (delivered_at IS NOT NULL))
);

CREATE INDEX order_confirmation_jobs_due_idx ON order_confirmation_jobs (next_attempt_at, order_id)
    WHERE status = 'pending';
