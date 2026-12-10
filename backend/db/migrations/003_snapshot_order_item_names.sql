ALTER TABLE order_items ADD COLUMN product_name text;

UPDATE order_items
SET product_name = products.name
FROM products
WHERE products.id = order_items.product_id;

ALTER TABLE order_items ALTER COLUMN product_name SET NOT NULL;
