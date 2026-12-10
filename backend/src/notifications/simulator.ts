type EmailMessage = {
  to: string
  subject: string
  text: string
}

type DeliveryOutcome = 'delivered' | 'temporary_failure'

export function simulateEmailDelivery(
  message: EmailMessage,
  outcome: DeliveryOutcome = 'delivered',
) {
  if (outcome === 'temporary_failure') {
    return { status: 'temporary_failure' } as const
  }

  return { status: 'delivered', message } as const
}
