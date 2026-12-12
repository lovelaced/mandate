import { useCallback, useEffect, useRef, useState } from "react";
import type { HostEnvironment } from "../lib/host/detect";
import {
  ownerSession, loadLinked, forgetLinked, devKeyAllowed,
  type MandateView, type OwnerSession, type LinkedMandate,
} from "../lib/owner/session";

// "1.00 PAS", "0.004 PAS", "12,500.00 PAS": an approval must never round an amount away
const pas = (planck: bigint) => {
  const frac = (planck % 10_000_000_000n).toString().padStart(10, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${(planck / 10_000_000_000n).toLocaleString("en-US")}.${frac} PAS`;
};
// contract addresses read better in lower case; account addresses (SS58) are case-sensitive
const short = (a: string) => {
  const s = `${a.slice(0, 6)}…${a.slice(-4)}`;
  return a.startsWith("0x") ? s.toLowerCase() : s;
};
/** What went wrong, in words an owner can act on. */
const friendly = (e: unknown) => {
  const m = String((e as Error)?.message ?? e);
  if (/refused/.test(m)) return "The request may have expired, or someone already answered it.";
  if (/rejected/.test(m)) return "The network turned it down. Try again in a moment.";
  if (/cancel|reject|denied/i.test(m)) return "It was cancelled in the Polkadot app.";
  return m;
};
const clock = (unixSec: bigint) => new Date(Number(unixSec) * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * The owner's desk, on the phone. Inside the Polkadot app it shows each
 * mandate this phone is linked to: the agent's open request with Approve and
 * Decline, and the two stop buttons. Outside the app it explains how to get here.
 */
export function ConsolePage({ env }: { env: HostEnvironment }) {
  const [session, setSession] = useState<OwnerSession | null>(null);
  const [linked, setLinked] = useState<LinkedMandate[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (env !== "app" && !devKeyAllowed) return;
    ownerSession()
      .then(async (s) => {
        setSession(s);
        setLinked(await loadLinked());
      })
      .catch((e) => setProblem(String(e?.message ?? e)));
  }, [env]);

  if (env !== "app" && !devKeyAllowed) {
    return (
      <div className="container page owner">
        <h1>Your agents, from your phone</h1>
        <p className="lede">
          Open Mandate inside the Polkadot app to approve your agent's requests, pause it, or revoke it.
          Link your phone from your computer first:
        </p>
        <pre className="cmdblock">mandated phone invite --mandate &lt;number&gt; --hub &lt;address&gt;</pre>
        <p>
          That prints a QR code. Scan it with your phone's camera and Mandate opens in the Polkadot app,
          ready to link. For now this needs a nightly build of the Polkadot app for Android.
        </p>
      </div>
    );
  }

  return (
    <div className="container page owner">
      <h1>Your agents</h1>
      {session && (
        <p className="owner-who">
          {session.source === "test key" ? "Test key standing in for a phone" : "This phone's Mandate account"}:{" "}
          <code>{short(session.account.address)}</code>
        </p>
      )}
      {problem && <p className="callout">{problem}</p>}
      {!session && !problem && <p className="owner-quiet">Connecting…</p>}
      {session && linked && linked.length === 0 && (
        <div className="empty">
          This phone isn't linked to a mandate yet. On the computer that holds your owner key, run{" "}
          <code>mandated phone invite</code>, then scan the QR code it prints with your phone's camera.
        </div>
      )}
      {session && linked?.map((m) => (
        <MandateCard key={`${m.hub}-${m.id}`} session={session} m={m} onForget={async () => {
          await forgetLinked(m);
          setLinked(await loadLinked());
        }} />
      ))}
    </div>
  );
}

function MandateCard({ session, m, onForget }: { session: OwnerSession; m: LinkedMandate; onForget: () => void }) {
  const [view, setView] = useState<MandateView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [payee, setPayee] = useState<string | null>(null);
  const alive = useRef(true);
  const id = BigInt(m.id);

  const refresh = useCallback(async () => {
    try {
      const v = await session.view(m.hub, id);
      if (alive.current) setView(v);
    } catch (e) {
      if (alive.current) setNote(`Could not read mandate #${m.id}: ${String((e as Error)?.message ?? e)}`);
    }
  }, [session, m.hub, m.id]);

  useEffect(() => {
    alive.current = true;
    refresh();
    // The app has no notifications for requests yet, so this screen checks
    // every few seconds while it is open.
    const t = setInterval(() => document.visibilityState === "visible" && refresh(), 4000);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [refresh]);

  // A result line is about the tap that caused it; it clears so it never
  // contradicts what the owner's computer did afterwards.
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => alive.current && setNote(null), 12_000);
    return () => clearTimeout(t);
  }, [note]);

  async function act(label: string, fn: string, args: unknown[], done: string) {
    setBusy(label);
    setNote(null);
    try {
      await session.send(m.hub, fn, args);
      setNote(done);
      await refresh();
    } catch (e) {
      setNote(`${label} didn't go through. ${friendly(e)}`);
    } finally {
      setBusy(null);
    }
  }

  const target = view?.request.target;
  useEffect(() => {
    if (!target || /^0x0+$/.test(target)) return;
    let live = true;
    session.nameOf(target).then((n) => live && setPayee(n)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [session, target]);

  if (!view) return <section className="ucard owner-card"><h2>Mandate #{m.id}</h2><p className="owner-quiet">Reading…</p></section>;

  const r = view.request;
  const status = view.revoked
    ? "Revoked. It can't pay anyone again."
    : view.live
      ? "Running"
      : view.paused
        ? "Paused. It can't pay anyone until it's restarted from your computer."
        : Number(view.expiry) * 1000 < Date.now()
          ? "Past its end date, so it can't pay anyone."
          : "Stopped because nobody checked in on time.";

  return (
    <section className="ucard owner-card">
      <h2>Mandate #{m.id}</h2>
      <p className="owner-status">{status}</p>
      {!view.linked && !view.revoked && (
        <p className="callout">This phone is no longer linked to mandate #{m.id}, so it can't answer for it. <button className="linkish" onClick={onForget}>Remove it from this list</button></p>
      )}

      {r.state === "open" && view.live && (
        <div className="owner-request">
          <p className="owner-ask">
            Your agent wants to pay <b>{pas(r.value)}</b> to {payee ? <b>{payee}</b> : <code>{short(r.target)}</code>}
            {r.plainPayment ? "." : ", with a contract call."}
          </p>
          <p className="owner-meta">Request Nº {String(r.number)} · answer by {clock(r.deadline)}</p>
          <div className="cta-row">
            <button className="btn primary" disabled={!!busy || !view.linked} onClick={() => act("Approve", "approveRequest", [id, r.number], "Approved. Your agent will send it in a moment.")}>
              {busy === "Approve" ? "Approving…" : "Approve"}
            </button>
            <button className="btn ghost" disabled={!!busy || !view.linked} onClick={() => act("Decline", "declineRequest", [id, r.number], "Declined. Nothing was paid.")}>
              {busy === "Decline" ? "Declining…" : "Decline"}
            </button>
          </div>
        </div>
      )}
      {r.state === "approved" && view.live && (
        <p className="owner-meta">You approved request Nº {String(r.number)}: {pas(r.value)} to {payee ? payee : <code>{short(r.target)}</code>}. Your agent pays it by {clock(r.payBy)}.</p>
      )}
      {r.state !== "open" && r.state !== "approved" && view.live && (
        <p className="owner-quiet">
          Nothing needs your answer right now. New requests show up here while Mandate is open. The Polkadot app doesn't notify you about them yet, so check back while your agent is working.
        </p>
      )}

      {!view.revoked && (
        <div className="owner-stops">
          <button className="btn ghost" disabled={!!busy || !view.live || !view.linked} onClick={() => act("Pause", "pause", [id], "Done. Your agent stops before its next payment.")}>
            {busy === "Pause" ? "Pausing…" : "Pause the agent"}
          </button>
          {!confirmRevoke ? (
            <button className="btn ghost" disabled={!!busy || !view.linked} onClick={() => setConfirmRevoke(true)}>Revoke for good</button>
          ) : (
            <span className="owner-confirm">
              Revoking ends this mandate for good. The money left in it goes back to the account that funded it.{" "}
              <button className="btn primary" disabled={!!busy} onClick={() => act("Revoke", "revoke", [id], "Revoked. The money left in it went back to the account that funded it.").then(() => setConfirmRevoke(false))}>
                {busy === "Revoke" ? "Revoking…" : "Revoke"}
              </button>{" "}
              <button className="btn ghost" disabled={!!busy} onClick={() => setConfirmRevoke(false)}>Keep it</button>
            </span>
          )}
        </div>
      )}
      {busy && <p className="owner-quiet" role="status">Sending your answer to the network. This usually takes under a minute.</p>}
      {note && <p className="owner-note" role="status">{note}</p>}
    </section>
  );
}
