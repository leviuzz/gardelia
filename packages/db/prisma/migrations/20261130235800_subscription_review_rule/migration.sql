-- Marketplace M7-1 «Fiori ogni settimana» (ADR-095): un'opinione per abbonamento, sulla prima
-- consegna (PROPOSTO). Nel contesto di chi compra la guardia lascia vedere solo il suo ordine:
-- questa funzione dice se un altro ordine dello stesso abbonamento è stato consegnato (o ritirato)
-- prima, o ha già la sua opinione. Solo per un ordine online della persona del contesto; per ogni
-- altro ordine dice false (il resto lo decidono le regole di sempre). La guardia dell'ordine
-- (`buyer_order_guard`, RESTRICTIVE) vale anche con la RLS aggirata: per la sola lettura si toglie
-- e poi si rimette com'era, come `app.bypass_rls`. Ne esce solo un sì o un no.
CREATE FUNCTION app_buyer_review_subscription_later(p_order uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  previous_order text := coalesce(current_setting('app.buyer_order_id', true), '');
  buyer uuid := app_current_user_id();
  later boolean := false;
BEGIN
  IF buyer IS NULL OR p_order IS NULL THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.bypass_rls', 'on', true);
  PERFORM set_config('app.buyer_order_id', '', true);
  SELECT EXISTS (
    SELECT 1
    FROM "Order" o
    JOIN "Order" other
      ON other."tenantId" = o."tenantId"
     AND other."subscriptionId" = o."subscriptionId"
     AND other.id <> o.id
    WHERE o.id = p_order
      AND o."buyerUserId" = buyer
      AND o."placedOnline"
      AND o."subscriptionId" IS NOT NULL
      AND (
        (other.status IN ('DELIVERED', 'PICKED_UP')
          AND other."subscriptionDate" < o."subscriptionDate")
        OR EXISTS (
          SELECT 1 FROM "OrderReview" r
          WHERE r."tenantId" = other."tenantId" AND r."orderId" = other.id
        )
      )
  ) INTO later;
  PERFORM set_config('app.buyer_order_id', previous_order, true);
  PERFORM set_config('app.bypass_rls', previous, true);
  RETURN later;
END;
$$;
