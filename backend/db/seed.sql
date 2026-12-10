INSERT INTO customers (name, email, delivery_country, order_currency)
VALUES
    ('Amelia Reed', 'amelia.reed@example.com', 'GB', 'GBP'),
    ('Finn Doyle', 'finn.doyle@example.com', 'IE', 'EUR')
ON CONFLICT (email) DO NOTHING;

INSERT INTO products (
    sku, name, short_description, stock_quantity, allow_selling_when_out_of_stock,
    category, price_gbp_minor, price_eur_minor
)
VALUES
    ('OAK-DESK', 'Oak Writing Desk', 'Compact desk with an oak finish.', 8, false, 'furniture', 14900, 17500),
    ('DESK-LAMP', 'LED Desk Lamp', 'Adjustable lamp with a dimmer.', 0, true, 'electronics', 3500, 4200),
    ('CABLE-TIES', 'Cable Ties', 'Reusable fabric ties for loose cables.', 0, false, NULL, 0, NULL)
ON CONFLICT (sku) DO NOTHING;

INSERT INTO discount_coupons (code, expired, discount_percentage, category)
VALUES
    ('WELCOME10', false, 10, NULL),
    ('FURNITURE15', false, 15, 'furniture'),
    ('ELECTRONICS20', false, 20, 'electronics'),
    ('SPRING5', true, 5, NULL)
ON CONFLICT (code) DO NOTHING;
