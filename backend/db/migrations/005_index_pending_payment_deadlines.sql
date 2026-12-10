CREATE INDEX orders_pending_payment_deadline_idx ON orders (payment_deadline, id)
    WHERE status = 'pending_payment' AND payment_status = 'pending';
