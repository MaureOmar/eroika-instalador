-- ===========================================================================
-- EROika Caja · Reporte de mantenimiento y control de uso
--
-- SOLO LECTURA: no modifica ningun dato. Se puede correr cada 2 meses (o
-- cuando quieras) para ver como se esta usando el sistema.
--
-- Donde: Supabase -> SQL Editor -> pegar -> Run
-- Nota:  las consultas son independientes: se pueden correr de a una.
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- 1) PANORAMA GENERAL
-- ---------------------------------------------------------------------------
SELECT
  (SELECT COUNT(*) FROM sales WHERE status = 'posted' AND created_at >= CURRENT_DATE)
    AS ventas_hoy,
  (SELECT COALESCE(SUM(total),0) FROM sales WHERE status = 'posted' AND created_at >= CURRENT_DATE)
    AS recaudado_hoy,
  (SELECT COALESCE(SUM(units),0) FROM sales WHERE status = 'posted' AND created_at >= CURRENT_DATE)
    AS unidades_hoy,
  (SELECT COUNT(*) FROM sales WHERE status = 'posted')
    AS ventas_total,
  (SELECT COALESCE(SUM(total),0) FROM sales WHERE status = 'posted')
    AS recaudado_total,
  (SELECT COUNT(*) FROM products WHERE deleted_at IS NULL)
    AS productos,
  (SELECT COUNT(*) FROM operators WHERE active)
    AS operarios_activos,
  (SELECT COUNT(*) FROM cash_sessions WHERE status = 'open')
    AS turnos_abiertos,
  (SELECT COALESCE(SUM(amount),0) FROM savings_movements WHERE type = 'ingreso' AND deleted_at IS NULL)
    AS ahorro_ingresado;


-- ---------------------------------------------------------------------------
-- 2) VENTAS POR DIA (ultimos 30 dias)
-- ---------------------------------------------------------------------------
SELECT s.date AS dia,
       COUNT(*) AS ventas,
       SUM(s.units) AS unidades,
       ROUND(SUM(s.total),2) AS recaudado,
       ROUND(AVG(s.total),2) AS ticket_promedio
FROM sales s
WHERE s.status = 'posted'
  AND s.created_at >= CURRENT_DATE - INTERVAL '30 days'
GROUP BY s.date
ORDER BY s.date DESC;


-- ---------------------------------------------------------------------------
-- 3) VENTAS POR SUCURSAL
-- ---------------------------------------------------------------------------
SELECT b.label AS sucursal,
       COUNT(*) AS ventas,
       SUM(s.units) AS unidades,
       ROUND(SUM(s.total),2) AS recaudado
FROM sales s
JOIN branches b ON b.id = s.branch_id
WHERE s.status = 'posted'
GROUP BY b.label
ORDER BY recaudado DESC;


-- ---------------------------------------------------------------------------
-- 4) VENTAS POR OPERARIO
-- ---------------------------------------------------------------------------
SELECT s.operator_name AS operario,
       COUNT(*) AS ventas,
       SUM(s.units) AS unidades,
       ROUND(SUM(s.total),2) AS recaudado,
       ROUND(AVG(s.total),2) AS ticket_promedio
FROM sales s
WHERE s.status = 'posted'
GROUP BY s.operator_name
ORDER BY recaudado DESC;


-- ---------------------------------------------------------------------------
-- 5) PRODUCTOS MAS VENDIDOS (top 15)
-- ---------------------------------------------------------------------------
SELECT i.name AS producto,
       i.barcode AS codigo,
       SUM(i.quantity) AS unidades,
       ROUND(SUM(i.subtotal),2) AS recaudado
FROM sale_items i
GROUP BY i.name, i.barcode
ORDER BY unidades DESC
LIMIT 15;


-- ---------------------------------------------------------------------------
-- 6) ALERTAS DE STOCK
--    OJO: el stock y el minimo viven en product_branch_stock (por sucursal),
--    no en products. Se cruzan con products para poner el nombre.
-- ---------------------------------------------------------------------------
SELECT p.name AS producto,
       p.barcode AS codigo,
       b.label AS sucursal,
       st.stock AS actual,
       st.min_stock AS minimo,
       CASE
         WHEN st.stock <= 0 THEN 'AGOTADO'
         WHEN st.stock <= st.min_stock THEN 'BAJO'
         ELSE 'OK'
       END AS estado
FROM product_branch_stock st
JOIN products p ON p.id = st.product_id
JOIN branches b ON b.id = st.branch_id
WHERE p.deleted_at IS NULL
  AND st.available = true
ORDER BY (st.stock <= st.min_stock) DESC, st.stock ASC;


-- ---------------------------------------------------------------------------
-- 7) HORARIOS PICO (hora local de Argentina, no UTC)
-- ---------------------------------------------------------------------------
SELECT EXTRACT(HOUR FROM (s.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires'))::int AS hora,
       COUNT(*) AS ventas,
       ROUND(SUM(s.total),2) AS recaudado
FROM sales s
WHERE s.status = 'posted'
GROUP BY 1
ORDER BY 1;


-- ---------------------------------------------------------------------------
-- 8) MEDIOS DE PAGO Y TIPO DE VENTA
-- ---------------------------------------------------------------------------
SELECT s.payment_method_label AS medio_de_pago,
       s.sale_type_label AS tipo,
       COUNT(*) AS ventas,
       ROUND(SUM(s.total),2) AS recaudado
FROM sales s
WHERE s.status = 'posted'
GROUP BY s.payment_method_label, s.sale_type_label
ORDER BY recaudado DESC;


-- ---------------------------------------------------------------------------
-- 9) CAJA: TURNOS ABIERTOS AHORA
-- ---------------------------------------------------------------------------
SELECT b.label AS sucursal,
       s.operator_name AS operario,
       s.opened_at AT TIME ZONE 'America/Argentina/Buenos_Aires' AS abrio,
       s.expires_at AT TIME ZONE 'America/Argentina/Buenos_Aires' AS cierra,
       ROUND(s.opening_balance,2) AS saldo_inicial,
       ROUND(COALESCE((SELECT SUM(m.amount)
                         FROM cash_movements m
                        WHERE m.session_id = s.id),0),2) AS movido
FROM cash_sessions s
JOIN branches b ON b.id = s.branch_id
WHERE s.status = 'open'
ORDER BY s.opened_at;


-- ---------------------------------------------------------------------------
-- 10) ANULACIONES (control de perdida)
-- ---------------------------------------------------------------------------
SELECT COUNT(*) AS anuladas,
       COALESCE(ROUND(SUM(total),2),0) AS monto_anulado
FROM sales
WHERE voided_at IS NOT NULL;

-- Detalle de las anulaciones
SELECT receipt_number AS comprobante,
       created_at AT TIME ZONE 'America/Argentina/Buenos_Aires' AS fecha,
       operator_name AS operario,
       ROUND(total,2) AS total,
       void_reason AS motivo
FROM sales
WHERE voided_at IS NOT NULL
ORDER BY voided_at DESC;


-- ---------------------------------------------------------------------------
-- 11) PRODUCTOS SIN ROTAR (nunca vendidos, capital inmovilizado)
-- ---------------------------------------------------------------------------
SELECT p.name AS producto,
       p.barcode AS codigo,
       b.label AS sucursal,
       st.stock AS stock
FROM products p
JOIN product_branch_stock st ON st.product_id = p.id
JOIN branches b ON b.id = st.branch_id
WHERE p.deleted_at IS NULL
  AND st.available = true
  AND NOT EXISTS (
        SELECT 1 FROM sale_items i
        WHERE i.product_id = p.id
      )
ORDER BY st.stock DESC;


-- ---------------------------------------------------------------------------
-- 12) ULTIMAS VENTAS (actividad reciente)
-- ---------------------------------------------------------------------------
SELECT created_at AT TIME ZONE 'America/Argentina/Buenos_Aires' AS cuando,
       receipt_number AS comprobante,
       operator_name AS operario,
       payment_method_label AS pago,
       sale_type_label AS tipo,
       units AS unidades,
       ROUND(total,2) AS total
FROM sales
WHERE status = 'posted'
ORDER BY created_at DESC
LIMIT 15;


-- ---------------------------------------------------------------------------
-- 13) AHORRO DEL PERSONAL (lo que se deposita solo, 20% de cada venta)
-- ---------------------------------------------------------------------------
SELECT date AS dia,
       COUNT(*) AS depositos,
       ROUND(SUM(amount),2) AS ahorrado
FROM savings_movements
WHERE type = 'ingreso' AND deleted_at IS NULL
GROUP BY date
ORDER BY date DESC;

-- Saldo acumulado de ahorro
SELECT COALESCE(ROUND(SUM(CASE WHEN type = 'ingreso' THEN amount ELSE -amount END),2),0) AS saldo_ahorro
FROM savings_movements
WHERE deleted_at IS NULL;


-- ---------------------------------------------------------------------------
-- 14) SALDOS DE CAJA POR TURNO CERRADO (historial de arqueos)
-- ---------------------------------------------------------------------------
SELECT b.label AS sucursal,
       s.operator_name AS operario,
       s.opened_at AT TIME ZONE 'America/Argentina/Buenos_Aires' AS abrio,
       s.closed_at AT TIME ZONE 'America/Argentina/Buenos_Aires' AS cerro,
       ROUND(s.opening_balance,2) AS saldo_inicial,
       ROUND(s.closing_balance,2) AS saldo_final,
       CASE WHEN s.auto_closed THEN 'CIERRE AUTOMATICO' ELSE 'CIERRE MANUAL' END AS tipo_cierre
FROM cash_sessions s
JOIN branches b ON b.id = s.branch_id
WHERE s.status = 'closed'
ORDER BY s.closed_at DESC
LIMIT 20;


-- ---------------------------------------------------------------------------
-- 15) ESTADO DEL SISTEMA (que esta cargado y que falta)
-- ---------------------------------------------------------------------------
SELECT 'Ventas' AS tabla, COUNT(*) AS filas FROM sales
UNION ALL SELECT 'Renglones de venta',  COUNT(*) FROM sale_items
UNION ALL SELECT 'Turnos de caja',      COUNT(*) FROM cash_sessions
UNION ALL SELECT 'Movimientos de caja', COUNT(*) FROM cash_movements
UNION ALL SELECT 'Anulaciones',         COUNT(*) FROM sale_voids
UNION ALL SELECT 'Ahorros',             COUNT(*) FROM savings_movements
UNION ALL SELECT 'Productos',           COUNT(*) FROM products WHERE deleted_at IS NULL
UNION ALL SELECT 'Operarios',           COUNT(*) FROM operators
UNION ALL SELECT 'Sucursales',          COUNT(*) FROM branches
UNION ALL SELECT 'Computadoras',        COUNT(*) FROM terminals
UNION ALL SELECT 'Perfiles (acceso)',   COUNT(*) FROM profiles
ORDER BY 1;
