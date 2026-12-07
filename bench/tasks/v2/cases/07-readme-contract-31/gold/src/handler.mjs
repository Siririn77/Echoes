export function handle(payload) {
  return {
    ok: true,
    order_id: payload.order_id,
    total_cents: payload.total_cents,
  };
}
