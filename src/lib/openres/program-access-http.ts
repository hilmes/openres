import "server-only";
import { cookies } from "next/headers";
import { supporterHost } from "@/config/supporter-host";
import { ACCOUNT_COOKIE, ACCOUNT_SECONDS, type AccountProof } from "./program-access";
import { json } from "./http";
import { localMode } from "./store";
import type { SupporterAccount } from "./program-account-types";

export async function accountProof(request: Request, mode: "host" | "session" | "logout" = "session"): Promise<AccountProof> {
  const token = (await cookies()).get(ACCOUNT_COOKIE)?.value ?? "";
  const host = mode === "host" || (mode === "session" && token.startsWith("h."))
    ? await supporterHost.resolve?.(request) : undefined;
  return { token, host };
}

export function accountResponse(account: SupporterAccount | null, token?: string) {
  const result = json({ account });
  if (token !== undefined) result.cookies.set(ACCOUNT_COOKIE, token, {
    httpOnly: true, secure: !localMode(), sameSite: "strict", path: "/", maxAge: token ? ACCOUNT_SECONDS : 0,
  });
  return result;
}
