import test from 'node:test';
import assert from 'node:assert/strict';
import { createInvoice, getInvoice, listInvoices, resetStore } from '../src/store.mjs';
import { AppError } from '../src/errors.mjs';

test('creates and reads an invoice', () => {
  resetStore();
  const invoice = createInvoice({ customerId: 'cus_1', amountCents: 1050 });
  assert.match(invoice.id, /^inv_/);
  assert.equal(invoice.amountCents, 1050);
  assert.equal(getInvoice(invoice.id).id, invoice.id);
  assert.equal(listInvoices().length, 1);
});

test('missing invoice raises an application error', () => {
  resetStore();
  assert.throws(() => getInvoice('inv_missing'), (error) => error instanceof AppError && error.code === 'invoice_not_found');
});
