import assert from 'node:assert/strict'
import test from 'node:test'
import { simulateEmailDelivery } from '../src/notifications/simulator.js'
import { simulateFullRefund, simulatePayment } from '../src/payments/simulator.js'

test('a successful payment has a reference that a full refund can link to', () => {
  const payment = simulatePayment('succeeded')
  assert.equal(payment.status, 'succeeded')
  assert.ok(payment.reference)

  const refund = simulateFullRefund(payment.reference)
  assert.equal(refund.status, 'refunded')
  assert.equal(refund.paymentReference, payment.reference)
  assert.ok(refund.reference)
})

test('a declined payment has no successful payment reference', () => {
  assert.deepEqual(simulatePayment('declined'), { status: 'declined' })
})

const message = {
  to: 'customer@example.com',
  subject: 'Order confirmation',
  text: 'Thank you for your order.',
}

test('simulated delivery returns the message for the local inbox', () => {
  assert.deepEqual(simulateEmailDelivery(message), { status: 'delivered', message })
})

test('simulated delivery can report a temporary failure', () => {
  assert.deepEqual(simulateEmailDelivery(message, 'temporary_failure'), {
    status: 'temporary_failure',
  })
})
