export function handle(payload) {
  return {
    ok: true,
    orderId: payload.order_id,
    totalCents: payload.total_cents,
  };
}
