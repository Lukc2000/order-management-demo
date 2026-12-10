CREATE TABLE orders (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id integer NOT NULL REFERENCES customers (id),
    coupon_id integer REFERENCES discount_coupons (id),
    coupon_code text,
    delivery_country text NOT NULL CHECK (delivery_country IN ('GB', 'IE')),
    currency text NOT NULL CHECK (currency IN ('GBP', 'EUR')),
    status text NOT NULL DEFAULT 'pending_payment',
    payment_status text NOT NULL DEFAULT 'pending',
    created_at timestamptz NOT NULL,
    payment_deadline timestamptz NOT NULL,
    vat_rate integer NOT NULL CHECK (vat_rate BETWEEN 0 AND 100),
    subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
    discount_minor bigint NOT NULL CHECK (discount_minor BETWEEN 0 AND subtotal_minor),
    vat_minor bigint NOT NULL CHECK (vat_minor >= 0),
    total_minor bigint NOT NULL CHECK (total_minor = subtotal_minor - discount_minor + vat_minor),
    CHECK (payment_deadline = created_at + interval '10 minutes')
);

CREATE TABLE order_items (
    order_id integer NOT NULL REFERENCES orders (id),
    product_id integer NOT NULL REFERENCES products (id),
    quantity integer NOT NULL CHECK (quantity > 0),
    reserved_quantity integer NOT NULL CHECK (reserved_quantity >= 0),
    backordered_quantity integer NOT NULL CHECK (backordered_quantity >= 0),
    unit_price_minor integer NOT NULL CHECK (unit_price_minor >= 0),
    discount_percentage integer NOT NULL CHECK (discount_percentage BETWEEN 0 AND 100),
    vat_rate integer NOT NULL CHECK (vat_rate BETWEEN 0 AND 100),
    subtotal_minor bigint NOT NULL CHECK (subtotal_minor = unit_price_minor::bigint * quantity),
    discount_minor bigint NOT NULL CHECK (discount_minor BETWEEN 0 AND subtotal_minor),
    vat_minor bigint NOT NULL CHECK (vat_minor >= 0),
    total_minor bigint NOT NULL CHECK (total_minor = subtotal_minor - discount_minor + vat_minor),
    PRIMARY KEY (order_id, product_id),
    CHECK (reserved_quantity <= quantity - backordered_quantity)
);

CREATE INDEX order_items_reserved_product_idx ON order_items (product_id)
    WHERE reserved_quantity > 0;

COMMENT ON COLUMN order_items.reserved_quantity IS 'Units currently held. Clear or reduce this quantity when the reservation is released or consumed.';
