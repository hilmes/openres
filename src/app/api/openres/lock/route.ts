import { signOut } from '@/lib/openres/auth';
import { body, handle, json } from "@/lib/openres/http";
import { suppressOutboundIntegrations } from "@/lib/openres/demo-mode";
export async function POST(request: Request) {
  return handle(async () => {
    await body(request);
    if (!suppressOutboundIntegrations()) await signOut();
    return json({ locked: true });
  });
}
