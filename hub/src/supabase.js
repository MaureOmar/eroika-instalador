'use strict'

const { currentEnv } = require('./env')

/**
 * Lectura de ventas en Supabase para la impresora térmica.
 *
 * El hub ya no es el dueño de los datos: la venta vive en Supabase y el hub
 * la consulta con el token del operario (nunca con `service_role`). Si el
 * proyecto no está configurado, el hub sigue funcionando con su base local.
 */

/**
 * Configuración de Supabase del hub.
 *
 * Por defecto relee el `.env` de esa PC en cada llamada: el archivo manda
 * sobre lo que el proceso cargó al arrancar, así una PC nueva (o un cambio de
 * clave) funciona sin reiniciar nada. Si se pasa `env` explícito, se usa ese
 * objeto tal cual (lo usan las pruebas).
 */
function readSupabaseConfig(env = null) {
  const source = env ?? currentEnv()
  const url = String(source.SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
  const key = String(source.SUPABASE_ANON_KEY ?? source.SUPABASE_PUBLISHABLE_KEY ?? '').trim()
  return { url, key, configured: Boolean(url && key) }
}

/**
 * Normaliza la venta que devuelve `get_sale` a la forma que usa el ticket.
 */
function normalizeSupabaseSale(row) {
  if (!row || typeof row !== 'object') return null
  const items = Array.isArray(row.items) ? row.items : []
  const paymentMethod = row.paymentMethod ?? row.payment_method ?? 'efectivo'
  const paymentMethodLabel =
    row.paymentMethodLabel ?? row.payment_method_label ?? null
  const saleType = row.saleType ?? row.sale_type ?? 'retail'

  return {
    ...row,
    id: row.id,
    receiptNumber: row.receiptNumber ?? row.receipt_number ?? '',
    ticketNumber: row.ticketNumber ?? row.ticket_number ?? row.receiptNumber ?? row.receipt_number ?? '',
    client: row.client || 'Consumidor Final',
    branch: Number(row.branch ?? row.branch_id ?? 1),
    createdAt: row.createdAt ?? row.created_at ?? row.date ?? null,
    date: row.date ?? null,
    cashier: row.operatorName ?? row.operator_name ?? row.cashier ?? '',
    saleType,
    saleTypeLabel: row.saleTypeLabel ?? row.sale_type_label ?? null,
    paymentMethod,
    paymentMethodLabel,
    paymentLabel: paymentMethodLabel ?? paymentMethod,
    subtotalGross: Number(row.subtotalGross ?? row.subtotal ?? 0),
    subtotal: Number(row.subtotalGross ?? row.subtotal ?? 0),
    discountTotal: Number(row.discountTotal ?? row.discount_total ?? 0),
    total: Number(row.total ?? 0),
    items: items.map((item) => ({
      ...item,
      code: item.code ?? item.sku ?? '',
      sku: item.sku ?? item.code ?? '',
      name: item.name ?? '',
      quantity: Number(item.quantity ?? 0),
      unitPrice: Number(item.unitPrice ?? item.unit_price ?? 0),
      discountPercent: Number(item.discountPercent ?? item.discount_percent ?? 0),
      gross: Number(item.gross ?? 0),
      discountAmount: Number(item.discountAmount ?? item.discount_amount ?? 0),
      subtotal: Number(item.subtotal ?? 0)
    })),
    itemsSummary: row.itemsSummary ?? row.items_summary ?? ''
  }
}

/**
 * Busca la venta en Supabase usando el token del operario.
 * Devuelve `null` si no hay proyecto configurado o si la venta no existe.
 */
async function fetchSaleFromSupabase({ saleId, accessToken, env = null, fetchImpl = fetch } = {}) {
  const { url, key, configured } = readSupabaseConfig(env)
  if (!configured || !saleId || !accessToken) return null

  const response = await fetchImpl(`${url}/rest/v1/rpc/get_sale`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: key,
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify({ p_sale_id: saleId })
  })

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    const error = new Error(`Supabase respondió ${response.status}: ${detail.slice(0, 200)}`)
    error.status = response.status
    throw error
  }

  const payload = await response.json().catch(() => null)
  return normalizeSupabaseSale(payload)
}

module.exports = { fetchSaleFromSupabase, normalizeSupabaseSale, readSupabaseConfig }
