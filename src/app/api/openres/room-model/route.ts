import { readFile } from 'node:fs/promises';
import { publicDemoMode } from '@/lib/openres/demo-mode';
import { handle, json, staffAccess } from '@/lib/openres/http';
import { staffRoomModelPath } from '@/lib/openres/room-model';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handle(async () => {
    const unavailable = () => json({ error: 'Room model unavailable.' }, 404);
    if (publicDemoMode()) return unavailable();

    const access = await staffAccess(request);
    if (access instanceof Response) return access;

    const file = await staffRoomModelPath();
    if (!file) return unavailable();
    const model = await readFile(/* turbopackIgnore: true */ file).catch(() => null);
    if (!model) return unavailable();

    return new Response(new Uint8Array(model), {
      headers: {
        'Content-Type': 'model/gltf-binary',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
}
