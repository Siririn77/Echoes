import { AppError } from './errors.mjs';
import { newId } from './ids.mjs';
import { config } from './config.mjs';

const invoices = new Map();
const refunds = new Map();
const audit = [];

export function createInvoice({
  customerId,
  amountCents,
  currency = config().currency,
  createdAt = new Date().toISOString(),
} = {}) {
  if (!customerId) throw new AppError('invalid_customer', 'customerId is required');
  const invoice = {
    id: newId('inv'),
    customerId,
    amountCents,
    currency,
    status: 'open',
    createdAt,
  };
  invoices.set(invoice.id, invoice);
  return invoice;
}

export function getInvoice(invoiceId) {
  const invoice = invoices.get(invoiceId);
  if (!invoice) throw new AppError('invoice_not_found', `invoice ${invoiceId} does not exist`);
  return invoice;
}

export function listInvoices() {
  return [...invoices.values()];
}

export function allRefunds() {
  return [...refunds.values()];
}

export function auditTrail() {
  return [...audit];
}

export function resetStore() {
  invoices.clear();
  refunds.clear();
  audit.length = 0;
}
