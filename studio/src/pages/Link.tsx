import { useEffect, useState } from "react";
import type { Hex } from "viem";
import type { HostEnvironment } from "../lib/host/detect";
import { ownerSession, rememberLinked, devKeyAllowed, type OwnerSession } from "../lib/owner/session";

/**
 * Opened from the QR code `mandated phone invite` prints:
 *   #/link?hub=<contract>&code=<mandate>.<invite secret>
 * The phone proves it holds the invite by signing its own address with it,
 * so the contract links exactly this phone's Mandate account.
 */
export function LinkPage({ env, query }: { env: HostEnvironment; query: URLSearchParams }) {
  const hub = (query.get("hub") ?? "") as Hex;
  const [idStr, secretHex] = (query.get("code") ?? "").split(".");
  const valid = /^0x[0-9a-fA-F]{40}$/.test(hub) && /^\d+$/.test(idStr ?? "") && /^[0-9a-f]{64}$/.test(secretHex ?? "");
  const [session, setSession] = useState<OwnerSession | null>(null);
  const [state, setState] = useState<"ready" | "linking" | "done" | "failed">("ready");
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!valid || (env !== "app" && !devKeyAllowed)) return;
    ownerSession().then(setSession).catch((e) => setProblem(String(e?.message ?? e)));
  }, [env, valid]);

  if (!valid) {
    return (
      <div className="container page owner">
        <h1>This link isn't complete</h1>
        <p className="lede">Scan the QR code that <code>mandated phone invite</code> printed again. It holds a one-time code this page needs.</p>
      </div>
    );
  }
  if (env !== "app" && !devKeyAllowed) {
    return (
      <div className="container page owner">
        <h1>Open this in the Polkadot app</h1>
        <p className="lede">Linking happens inside the Polkadot app on your phone. Scan the QR code with your phone's camera instead of opening it here.</p>
      </div>
    );
  }

  async function link() {
    if (!session) return;
    setState("linking");
    setProblem(null);
    try {
      await session.acceptInvite(hub, BigInt(idStr), `0x${secretHex}`);
      await rememberLinked({ hub, id: idStr });
      setState("done");
    } catch (e) {
      setProblem(String((e as Error)?.message ?? e));
      setState("failed");
    }
  }

  return (
    <div className="container page owner">
      <h1>Link this phone to mandate #{idStr}</h1>
      <p className="lede">Once linked, this phone can:</p>
      <ul className="owner-list">
        <li>approve or decline a payment your agent asks for</li>
        <li>pause the agent</li>
        <li>revoke it for good, which sends the money left in it back to the account that funded it</li>
      </ul>
      <p>It can't change the rules, restart a paused agent, or link another phone. Those stay with the computer that holds your owner key.</p>
      {state === "done" ? (
        <p className="owner-note" role="status">
          Linked. <a href="#/console">Go to your agents</a>
        </p>
      ) : (
        <div className="cta-row">
          <button className="btn primary" disabled={!session || state === "linking"} onClick={link}>
            {state === "linking" ? "Linking…" : session ? "Link this phone" : "Connecting…"}
          </button>
        </div>
      )}
      {problem && <p className="callout">{problem}</p>}
      <p className="owner-quiet">This link works once and expires within a day. If it's already been used, make a new one with <code>mandated phone invite</code>.</p>
    </div>
  );
}
