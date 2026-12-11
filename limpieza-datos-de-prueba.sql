-- ===========================================================================
-- EROika Caja · Limpieza total de datos de prueba
-- Borra TODOS los datos ingresados en la caja (incluido el historial y los
-- nombres de los operarios). Conserva solo lo necesario para que la app
-- siga funcionando: sucursales, computadoras, perfiles de acceso y las
-- cuentas de autenticacion.
--
-- Donde: Supabase -> SQL Editor -> pegar -> Run
-- ===========================================================================

BEGIN;

-- 1) Anulaciones de ventas (referencian sales)
DELETE FROM sale_voids;

-- 2) Renglones de venta (referencian sales y products)
DELETE FROM sale_items;

-- 3) Ventas (historial de cobros)
DELETE FROM sales;

-- 4) Ahorros y depositos automáticos
DELETE FROM savings_movements;

-- 5) Movimientos de caja (ingresos y egresos)
DELETE FROM cash_movements;

-- 6) Turnos de caja
DELETE FROM cash_sessions;

-- 7) Gastos y movimiento de inventario (productos de prueba)
DELETE FROM expenses;
DELETE FROM inventory_movements;

-- 8) Productos de prueba y sus datos por sucursal
DELETE FROM product_branch_prices;
DELETE FROM product_branch_stock;
DELETE FROM products;

-- 9) Auditoria
DELETE FROM audit_log;

-- 10) Nombres de los operarios (el directorio de la caja)
--     -> "Omar Maure", "Luicito", "operario1", "o" y cualquiera otro
DELETE FROM operators;

-- 11) Reiniciar la numeracion de comprobantes (deja los tickets en 0001)
UPDATE receipt_counters SET last_seq = 0;

COMMIT;

-- ===========================================================================
-- Verificacion: todo lo de arriba debe dar 0
-- ===========================================================================
SELECT 'sales'                AS tabla, COUNT(*) AS filas FROM sales
UNION ALL SELECT 'sale_items',                    COUNT(*) FROM sale_items
UNION ALL SELECT 'sale_voids',                    COUNT(*) FROM sale_voids
UNION ALL SELECT 'cash_sessions',                 COUNT(*) FROM cash_sessions
UNION ALL SELECT 'cash_movements',                COUNT(*) FROM cash_movements
UNION ALL SELECT 'savings_movements',             COUNT(*) FROM savings_movements
UNION ALL SELECT 'expenses',                      COUNT(*) FROM expenses
UNION ALL SELECT 'inventory_movements',           COUNT(*) FROM inventory_movements
UNION ALL SELECT 'products',                      COUNT(*) FROM products
UNION ALL SELECT 'product_branch_stock',          COUNT(*) FROM product_branch_stock
UNION ALL SELECT 'product_branch_prices',         COUNT(*) FROM product_branch_prices
UNION ALL SELECT 'audit_log',                     COUNT(*) FROM audit_log
UNION ALL SELECT 'operators (SE CONSERVA? NO)',   COUNT(*) FROM operators
UNION ALL SELECT 'branches  (SE CONSERVA)',       COUNT(*) FROM branches
UNION ALL SELECT 'terminals (SE CONSERVA)',       COUNT(*) FROM terminals
UNION ALL SELECT 'profiles  (SE CONSERVA)',       COUNT(*) FROM profiles
ORDER BY 1;
