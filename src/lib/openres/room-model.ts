import 'server-only';
import { stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

export async function staffRoomModelPath(): Promise<string | null> {
  const override = process.env.OPENRES_STAFF_ROOM_MODEL;
  if (override && !isAbsolute(override)) return null;
  const file = override || resolve(process.cwd(), '.openres/staff-room.glb');
  try {
    return (await stat(/* turbopackIgnore: true */ file)).isFile() ? file : null;
  } catch {
    return null;
  }
}
