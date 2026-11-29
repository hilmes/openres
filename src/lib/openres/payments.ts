/**
 * What OpenRes needs from a payment provider to take a deposit. No provider is bundled:
 * an installation supplies one in src/config/payments.ts. Card details never reach OpenRes;
 * the provider's own form collects them in the browser using the client secret.
 * Amounts are integer minor units (cents).
 */
export type PaymentAdapter = {
  /** ISO 4217 code, lower case, e.g. "usd". */
  currency: string;
  /** Start a payment. Must be idempotent for a reservation: a retry returns the same payment. */
  create(input: { reservationId: string; amount: number; description: string }): Promise<{ id: string; clientSecret: string }>;
  /** Whether the payment succeeded, and for how much. Report final cancellation and refund when available. */
  status(id: string): Promise<{ paid: boolean; amount: number; cancelled?: boolean; refunded?: boolean }>;
  /** Return the full payment once. Map the stable key to provider idempotency and resolve only after a full refund. */
  refund(id: string, idempotencyKey: string): Promise<void>;
  /** Resolve only when the payment is cancelled and cannot be completed, including on a retry. */
  cancel(id: string): Promise<void>;
  /**
   * Optional. The client secret of a payment that has not succeeded yet, so a guest who left the
   * card form can finish it from their private link while the table is still held. Leave it out
   * and a guest who abandons the form has to book again.
   */
  resume?(id: string): Promise<{ clientSecret: string }>;
};

export type PointOfSaleAdapter = {
  /**
   * Verify the check belongs to the reservation and credit it once for the supplied key.
   * Return not_recorded only if the key has written no credit and cannot write one later.
   * Throw if the outcome is uncertain.
   */
  recordDeposit(input: {
    reservationId: string;
    checkId: string;
    amount: number;
    currency: string;
    idempotencyKey: string;
  }): Promise<"recorded" | "not_recorded">;
};
