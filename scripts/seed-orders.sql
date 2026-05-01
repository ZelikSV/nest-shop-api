-- seed-orders.sql
-- Inserts 500 orders (with 3 items each) for the first mock user.
-- Run after `docker compose run --rm seed` (which creates users + products).
--
-- Usage:
--   docker compose exec -T postgres psql -U postgres -d nest_shop < scripts/seed-orders.sql
--
-- The script is idempotent: it skips if orders already exist for this user.

DO $$
DECLARE
  v_user_id  uuid := 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
  v_count    int;
  i          int;
  v_order_id uuid;
  v_prod1    uuid;
  v_prod2    uuid;
  v_prod3    uuid;
BEGIN
  SELECT COUNT(*) INTO v_count FROM orders WHERE "userId" = v_user_id;
  IF v_count > 0 THEN
    RAISE NOTICE 'Orders already exist for user %, skipping (count=%).', v_user_id, v_count;
    RETURN;
  END IF;

  -- grab 3 product ids (any available)
  SELECT id INTO v_prod1 FROM products OFFSET 0 LIMIT 1;
  SELECT id INTO v_prod2 FROM products OFFSET 1 LIMIT 1;
  SELECT id INTO v_prod3 FROM products OFFSET 2 LIMIT 1;

  FOR i IN 1..500 LOOP
    v_order_id := gen_random_uuid();

    INSERT INTO orders (
      id, "userId", status, "totalPrice", "idempotencyKey",
      "invoiceFileId", "processedAt", "createdAt", "updatedAt"
    ) VALUES (
      v_order_id,
      v_user_id,
      'pending',
      (10 + (i % 90))::numeric,
      'seed-key-' || i,
      NULL,
      NULL,
      NOW() - (i || ' minutes')::interval,
      NOW() - (i || ' minutes')::interval
    );

    INSERT INTO order_items ("orderId", "productId", quantity, price)
    VALUES
      (v_order_id, v_prod1, 1, 49.99),
      (v_order_id, v_prod2, 2, 89.99),
      (v_order_id, v_prod3, 1, 199.99);
  END LOOP;

  RAISE NOTICE 'Seeded 500 orders for user %', v_user_id;
END $$;
