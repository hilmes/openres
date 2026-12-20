import "server-only";

/**
 * An embedding application can resolve its authenticated server session here.
 * Verify both contacts and revocation on every call. An invitation, imported
 * account flag or unverified request header is not proof of either contact.
 */
export type VerifiedSupporterHost = {
  sessionId: string;
  subject: string;
  verifiedEmail: string;
  verifiedMobile: string;
};
export const supporterHost: {
  resolve: ((request: Request) => Promise<VerifiedSupporterHost | null>) | null;
} = { resolve: null };
