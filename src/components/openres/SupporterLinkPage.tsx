"use client";

import { useState, useSyncExternalStore } from "react";
import { Button } from "@ui-sdk/react/button";
import { ArrowLeft } from "lucide-react";
import { venue } from "@/config/venue";
import { api, Brand, ErrorMessage } from "./shared";
import { usePaths } from "./paths";
import styles from "./openres.module.css";
import programStyles from "./program-booking.module.css";

const actions = {
  confirm: {
    heading: "Verify your supporter link",
    prompt: "Confirm to finish joining the supporter program or to verify an early-access request you made.",
    button: "Verify supporter link",
    confirmation: "Verifies the supporter program action in this private link",
  },
  team: {
    heading: "Stop team emails",
    prompt: "This stops announcements for the team in this email. Membership and standing emails stay as you set them.",
    button: "Stop team emails",
    confirmation: "Stops team announcements",
  },
  stop: {
    heading: "Stop standing emails",
    prompt: "We’ll stop sending updates about your supporter standing. You can still take part in the program.",
    button: "Stop standing emails",
    confirmation: "Turns off email updates about your supporter standing",
  },
  leave: {
    heading: "Leave the supporter program",
    prompt: "Leaving ends your membership and standing emails for this team. Any separate team email choices stay as you set them.",
    button: "Leave the supporter program",
    confirmation: "Ends your supporter program membership for this team",
  },
};
type Action = keyof typeof actions;
type PrivateLink = { action: Action; token: string };
type SupporterResponse = { ok: true; kind?: "join" | "request"; leave?: string };

function parseLink(hash: string): PrivateLink | null {
  const parts = /^#(confirm|stop|leave|team)\.([\w-]+\.[\w-]+)$/.exec(hash);
  if (!parts) return null;
  const action = parts[1];
  if (action === "team" || action === "confirm" || action === "stop" || action === "leave") return { action, token: parts[2] };
  return null;
}

function subscribeHash(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

function SupporterAction({ original }: { original: PrivateLink }) {
  const paths = usePaths();
  const [link, setLink] = useState(original);
  const [response, setResponse] = useState<SupporterResponse | null>(null);
  const [error, setError] = useState("");
  const copy = actions[link.action];
  async function submit() {
    setError("");
    try {
      const result = await api<SupporterResponse>(`${paths.api}/program`, {
        method: "POST",
        body: JSON.stringify(link),
      });
      if (!result.ok) throw new Error("We couldn’t update your supporter program. Try again.");
      setResponse(result);
    } catch (error) {
      setError((error as Error).message);
    }
  }
  if (response) {
    const done = link.action === "team" ? "Your team email preference has been updated."
      : link.action === "stop" ? "You’ve stopped standing emails."
      : link.action === "leave" ? "You’ve left the supporter program for this team."
      : response.kind === "request" ? "Your request is verified. The venue will contact you about your table. No table is reserved yet."
      : "Your supporter membership is verified.";
    return (
      <div className={programStyles.privateAction}>
        <p role="status">{done}</p>
        {response.leave && (
          <Button className={styles.secondaryButton} onClick={() => {
            if (!response.leave) return;
            setLink({ action: "leave", token: response.leave });
            setResponse(null);
          }}>
            Review how to leave
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className={programStyles.privateAction}>
      <h2>{copy.heading}</h2>
      <p>{copy.prompt}</p>
      <ErrorMessage error={error} />
      <Button
        className={styles.primaryButton}
        data-agent-confirm={copy.confirmation}
        pendingAnnouncement="Updating your supporter program"
        onClick={submit}
      >
        {copy.button}
      </Button>
    </div>
  );
}

export function SupporterLinkPage() {
  const paths = usePaths();
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash, () => null);
  const link = hash ? parseLink(hash) : null;
  return (
    <div className={styles.guest} data-openres-private>
      <header className={styles.guestHeader}>
        <Brand />
        <a href={paths.book}><ArrowLeft size={16} aria-hidden="true" /> Back to {venue.name}</a>
      </header>
      <main className={styles.manage}>
        <h1>Your supporter program</h1>
        {hash === null ? <p role="status">Reading your link…</p>
          : link ? <SupporterAction key={hash} original={link} />
          : <ErrorMessage error="Open the complete private link from your supporter email." />}
        {venue.program.enabled && venue.program.enrollment && <p className={styles.bookingFoot}><a href="/supporters/account">Open your supporter account</a></p>}
      </main>
    </div>
  );
}
