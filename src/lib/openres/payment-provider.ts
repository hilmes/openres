import 'server-only';
import { paymentAdapter } from '@/config/payments';
import { suppressOutboundIntegrations } from './demo-mode';

export function depositProvider() {
  return suppressOutboundIntegrations() ? null : paymentAdapter;
}
