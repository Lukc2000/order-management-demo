CREATE TABLE customers (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    email text NOT NULL UNIQUE,
    delivery_country text NOT NULL CHECK (delivery_country IN ('GB', 'IE')),
    order_currency text NOT NULL CHECK (order_currency IN ('GBP', 'EUR')),
    completed_orders_count integer NOT NULL DEFAULT 0 CHECK (completed_orders_count >= 0),
    abandoned_orders_count integer NOT NULL DEFAULT 0 CHECK (abandoned_orders_count >= 0)
);

CREATE TABLE products (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sku text NOT NULL UNIQUE,
    name text NOT NULL,
    short_description text NOT NULL,
    stock_quantity integer NOT NULL CHECK (stock_quantity >= 0),
    allow_selling_when_out_of_stock boolean NOT NULL,
    category text CHECK (category IN ('furniture', 'electronics')),
    price_gbp_minor integer CHECK (price_gbp_minor >= 0),
    price_eur_minor integer CHECK (price_eur_minor >= 0)
);

COMMENT ON COLUMN products.price_gbp_minor IS 'Price in GBP minor units, excluding VAT.';
COMMENT ON COLUMN products.price_eur_minor IS 'Price in EUR minor units, excluding VAT.';

CREATE TABLE discount_coupons (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code text NOT NULL UNIQUE,
    expired boolean NOT NULL DEFAULT false,
    discount_percentage integer NOT NULL CHECK (discount_percentage BETWEEN 1 AND 100),
    category text CHECK (category IN ('furniture', 'electronics'))
);

COMMENT ON COLUMN discount_coupons.category IS 'NULL applies to all order items, including uncategorised products.';
