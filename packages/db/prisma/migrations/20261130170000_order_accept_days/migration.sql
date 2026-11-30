-- Marketplace M4, revisione (ADR-093): i giorni per accettare di un ordine online sono quelli della
-- fioreria quando chi compra l'ha inviato (glieli abbiamo scritti nel modulo e nell'email). Se poi la
-- fioreria li cambia, valgono per gli ordini che arrivano dopo, non per quelli già in attesa.

ALTER TABLE "Order" ADD COLUMN "acceptDays" INTEGER;

ALTER TABLE "Order"
  ADD CONSTRAINT "Order_acceptDays_check"
    CHECK ("acceptDays" IS NULL OR "acceptDays" BETWEEN 1 AND 3);

-- Gli ordini online ancora da accettare tengono i giorni della loro fioreria di adesso (prima di M4
-- erano 3 per tutti; con M4-1 sono quelli dell'impostazione, 3 di default).
UPDATE "Order" o
SET "acceptDays" = coalesce(
  (SELECT s."acceptDays" FROM "OnlineStore" s WHERE s."tenantId" = o."tenantId"),
  3
)
WHERE o."placedOnline" AND o.status = 'PENDING_ACCEPTANCE';

-- Le due funzioni del lavoro di ogni giorno: prima i giorni dell'ordine, poi quelli della fioreria
-- (gli ordini senza, del banco o di prima), poi 3. La stessa regola del dominio
-- (`pendingOrderDeadline` con i giorni dell'ordine). Stessa firma e stessa sicurezza di M4-1.

CREATE OR REPLACE FUNCTION app_pending_orders_to_expire(max_rows integer)
RETURNS TABLE (tenant_id uuid, order_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT o."tenantId", o.id
    FROM "Order" o
    JOIN "Tenant" t ON t.id = o."tenantId"
    LEFT JOIN "OnlineStore" s ON s."tenantId" = o."tenantId"
    LEFT JOIN "OrderChangeRequest" c ON c."tenantId" = o."tenantId" AND c."orderId" = o.id
    WHERE o.status = 'PENDING_ACCEPTANCE'
      AND LEAST(
        GREATEST(o."createdAt", c."askedAt", c."answeredAt")
          + make_interval(days => coalesce(o."acceptDays", s."acceptDays", 3)),
        CASE WHEN o."scheduledDate" IS NULL THEN NULL
             ELSE ((o."scheduledDate" + 1)::timestamp AT TIME ZONE t.timezone) AT TIME ZONE 'UTC'
        END
      ) <= (now() AT TIME ZONE 'UTC')
    ORDER BY o."createdAt"
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

CREATE OR REPLACE FUNCTION app_pending_orders_to_remind(horizon_hours integer, max_rows integer)
RETURNS TABLE (tenant_id uuid, order_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  now_utc timestamp := now() AT TIME ZONE 'UTC';
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT d.tenant, d.id
    FROM (
      SELECT o."tenantId" AS tenant, o.id,
             GREATEST(o."createdAt", c."askedAt", c."answeredAt") AS clock_start,
             LEAST(
               GREATEST(o."createdAt", c."askedAt", c."answeredAt")
                 + make_interval(days => coalesce(o."acceptDays", s."acceptDays", 3)),
               CASE WHEN o."scheduledDate" IS NULL THEN NULL
                    ELSE ((o."scheduledDate" + 1)::timestamp AT TIME ZONE t.timezone)
                         AT TIME ZONE 'UTC'
               END
             ) AS deadline
      FROM "Order" o
      JOIN "Tenant" t ON t.id = o."tenantId"
      LEFT JOIN "OnlineStore" s ON s."tenantId" = o."tenantId"
      LEFT JOIN "OrderChangeRequest" c ON c."tenantId" = o."tenantId" AND c."orderId" = o.id
      WHERE o.status = 'PENDING_ACCEPTANCE' AND t.status = 'ACTIVE'
    ) d
    WHERE d.deadline > now_utc
      AND d.deadline <= now_utc + make_interval(hours => horizon_hours)
      AND NOT EXISTS (
        SELECT 1 FROM "OrderNotice" n
        WHERE n."tenantId" = d.tenant AND n."orderId" = d.id AND n.kind = 'EXPIRY_REMINDER'
          AND n."sentAt" >= d.clock_start
      )
    ORDER BY d.deadline, d.id
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
