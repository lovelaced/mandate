import type { HostEnvironment } from "../lib/host/detect";

/**
 * Owner console shell (§9.3). Requires a connected owner; inside a host
 * (Polkadot Desktop or dotli) accounts come from the container bridge —
 * no QR flow needed in the studio, the host handles pairing.
 */
export function ConsolePage({ env }: { env: HostEnvironment }) {
  return (
    <>
      <h1>Owner console</h1>
      {env === "standalone" ? (
        <div className="empty">
          Connect with Polkadot to manage your agents. Inside Polkadot Desktop or dotli this happens
          automatically through the host; standalone browser signing (extension tier) is week-1 open
          decision §13.7.
        </div>
      ) : (
        <div className="empty">
          Host session detected ({env}). The live console — pending-approvals inbox, band editor,
          pause/revoke with their real consequences spelled out — lands with the Hub contract
          client. Controls will say exactly what happens: “Pause — next block, reversible” /
          “Revoke — permanent, sweeps funds back to you.”
        </div>
      )}
    </>
  );
}
