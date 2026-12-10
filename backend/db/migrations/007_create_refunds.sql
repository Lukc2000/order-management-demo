ALTER TABLE payment_attempts ADD UNIQUE (order_id, id);

CREATE TABLE refunds (
    order_id integer PRIMARY KEY REFERENCES orders (id),
    payment_attempt_id integer NOT NULL,
    amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
    currency text NOT NULL CHECK (currency IN ('GBP', 'EUR')),
    provider_reference text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (order_id, payment_attempt_id) REFERENCES payment_attempts (order_id, id)
);
