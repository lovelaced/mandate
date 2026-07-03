import type { HostEnvironment } from "../lib/host/detect";

/**
 * Owner console shell (§9.3). Requires a connected owner; inside a host
 * (Polkadot Desktop or dotli) accounts come from the container bridge —
 * the host handles pairing, no QR here.
 */
export function ConsolePage({ env }: { env: HostEnvironment }) {
  return (
    <div className="container page">
      <span className="eyebrow">Owner's desk</span>
      <h1>Your agents, your rules</h1>
      <p className="lede">
        Pending approvals, the band editor, and the two buttons that matter — labeled with their
        real consequences: “Pause — next block, reversible.” “Revoke — permanent, funds sweep back
        to you.”
      </p>
      {env === "standalone" ? (
        <div className="empty">
          Connect with Polkadot to open your desk. Inside Polkadot Desktop or the dotli browser
          this happens automatically — nothing to install, no account to create.
        </div>
      ) : (
        <div className="empty">
          Host session detected ({env}). The live desk — approvals inbox, spend meters, band
          editor, kill switches — opens when the Hub contract client lands.
        </div>
      )}
    </div>
  );
}
