CREATE TABLE payment_attempts (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id integer NOT NULL REFERENCES orders (id),
    idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 255),
    requested_outcome text NOT NULL CHECK (requested_outcome IN ('succeeded', 'declined')),
    result text NOT NULL CHECK (result IN ('succeeded', 'declined')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    provider_reference text,
    UNIQUE (order_id, idempotency_key)
);

ALTER TABLE order_items
    ADD COLUMN consumed_quantity integer NOT NULL DEFAULT 0 CHECK (consumed_quantity >= 0),
    ADD CHECK (consumed_quantity <= quantity - backordered_quantity - reserved_quantity);
