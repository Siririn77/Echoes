import { AppError, toErrorPayload } from './errors.mjs';
import { logger } from './logger.mjs';
import * as store from './store.mjs';

const log = logger('handlers');

export function handle(action, payload = {}) {
  try {
    switch (action) {
      case 'invoice.create':
        return { data: store.createInvoice(payload) };
      case 'invoice.get':
        return { data: store.getInvoice(payload.invoiceId) };
      case 'invoice.list':
        if (process.env.NODE_ENV === 'test') log.info('listing invoices');
        return { data: { items: store.listInvoices() } };
      default:
        throw new AppError('unknown_action', `unknown action: ${action}`);
    }
  } catch (error) {
    return { error: toErrorPayload(error) };
  }
}
