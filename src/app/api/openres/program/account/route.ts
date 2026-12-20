import { after } from "next/server";
import { z } from "zod";
import { venue } from "@/config/venue";
import { requestClientKey } from "@/lib/openres/auth";
import { body, handle, json } from "@/lib/openres/http";
import { BookingError, bookingSchema, dateSchema } from "@/lib/openres/model";
import { accountContext, invalidAccount, issueAccountLink, redeemAccountLink, revokeAccountSession, signInWithHost } from "@/lib/openres/program-access";
import { accountProof, accountResponse } from "@/lib/openres/program-access-http";
import { changeAccount, supporterAccount } from "@/lib/openres/program-account";
import { sendAccountLink } from "@/lib/openres/program-mail";
import { address, fingerprint, mobile, requireProgram } from "@/lib/openres/program-rules";
import { claimOnce, consumeAuthLimit, withProgram } from "@/lib/openres/store";

const tag = z.string().min(1).max(120);
const phone = bookingSchema.shape.phone.refine(mobile);
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("request"), email: bookingSchema.shape.email, phone }),
  z.strictObject({ action: z.literal("verify"), code: z.string().regex(/^[\w-]{43}$/), phone }),
  z.strictObject({ action: z.literal("host") }),
  z.strictObject({ action: z.literal("logout") }),
  z.strictObject({ action: z.literal("leave"), tag }),
  z.strictObject({ action: z.literal("preference"), tag, kind: z.enum(["team", "standing"]), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("correction"), tag, date: dateSchema, fixtureId: z.string().min(1).max(300),
    issue: z.enum(["missing", "wrong_team", "duplicate"]) }),
]);

function requireAccounts() {
  requireProgram();
  if (!venue.program.enrollment) throw new BookingError("Supporter accounts are unavailable.", 404);
}

export async function GET(request: Request) {
  return handle(async () => {
    requireAccounts();
    const proof = await accountProof(request);
    if (!proof.token) return accountResponse(null);
    const account = await withProgram(inv => {
      const ctx = accountContext(inv, proof, new Date());
      if (!ctx) return null;
      inv.audit.push({ actor: "Guest", action: "supporter_account_view", scope: "records=" + ctx.members.length });
      return supporterAccount(inv, ctx);
    });
    return accountResponse(account, account ? undefined : "");
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const input = command.parse(await body(request));
    const proof = await accountProof(request, input.action === "host" || input.action === "logout" ? input.action : "session");
    if (input.action === "logout") {
      if (proof.token) await withProgram(inv => revokeAccountSession(inv, proof.token, new Date()), false);
      return accountResponse(null, "");
    }
    requireAccounts();
    const bucket = fingerprint("account-client", requestClientKey(request));
    await consumeAuthLimit("account:" + bucket, 30, Date.now() + 15 * 60_000);
    if (input.action === "request") {
      const key = fingerprint("account-mail", address(input.email));
      const send = await claimOnce("account-mail:" + key, Date.now() + 90_000);
      const link = send ? await withProgram(inv => issueAccountLink(inv, input, new Date())) : undefined;
      // No identifier, delivery status, membership or eligibility in this response.
      after(async () => { await sendAccountLink(link); });
      return json({ ok: true });
    }
    if (input.action === "host" || input.action === "verify") {
      const result = await withProgram(inv => {
        const now = new Date();
        const login = input.action === "host"
          ? signInWithHost(inv, proof.host ?? null, now, proof.token)
          : redeemAccountLink(inv, input.code, input.phone, now, proof.token);
        if (login) return { account: supporterAccount(inv, login.context), token: login.token };
      });
      if (!result) throw invalidAccount();
      return accountResponse(result.account, result.token);
    }
    const account = await withProgram(inv => changeAccount(inv, proof, input, new Date()));
    return accountResponse(account, account ? undefined : "");
  });
}
