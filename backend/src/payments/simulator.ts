import { randomUUID } from 'node:crypto'

export type PaymentOutcome = 'succeeded' | 'declined'

export function simulatePayment(outcome: PaymentOutcome) {
  if (outcome === 'declined') {
    return { status: 'declined' } as const
  }

  return { status: 'succeeded', reference: randomUUID() } as const
}

export function simulateFullRefund(paymentReference: string) {
  return {
    status: 'refunded',
    reference: randomUUID(),
    paymentReference,
  } as const
}
