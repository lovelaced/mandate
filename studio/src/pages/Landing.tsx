import { useEffect, useState } from "react";
import { listAgents, type AgentRecord } from "../lib/agents";
import { verifyReceipts, type StreamVerdict } from "../lib/verify";
import { GuillocheBand, Seal } from "../components/Engraving";
import { ReceiptCard } from "../components/ReceiptCard";

/**
 * The front door is a certificate. Everything on it is real: the serial
 * number is the fixture stream's genesis hash, and the receipt on the
 * right is being verified — signature, chain link, constitution — in
 * this browser, as you watch.
 */
export function LandingPage() {
  const [agent, setAgent] = useState<AgentRecord | null>(null);
  const [verdict, setVerdict] = useState<StreamVerdict | null>(null);

  useEffect(() => {
    (async () => {
      const [a] = await listAgents();
      if (!a) return;
      setAgent(a);
      setVerdict(await verifyReceipts(a.receipts, a.manifest));
    })();
  }, []);

  const demoReceipt = agent?.receipts.find((r) => r.approval.band === "approved") ?? agent?.receipts[0];
  const demoRules = verdict?.results.find((x) => x.seq === demoReceipt?.seq)?.rules ?? [];
  const serial = agent ? agent.receipts[0].agent.slice(2, 10).toUpperCase() : "········";

  return (
    <>
      <section className="hero">
        <div className="guilloche-band" style={{ color: "var(--rule-strong)" }}>
          <GuillocheBand seed={41} />
        </div>
        <div className="hero-inner">
          <div>
            <div className="hero-serial">
              <span>Series 1 · Paseo</span>
              <span>Nº {serial}</span>
            </div>
            <h1>
              Your AI agent, on a leash you can <em>prove</em> — and cut.
            </h1>
            <p className="lede">
              A Mandate is permission with edges: how much your agent may spend, who it may pay,
              when it must ask you first, and when it dies. The rules live on Polkadot where the
              agent can't rewrite them — and every action leaves a receipt anyone can check.
            </p>
            <div className="cta-row">
              <a className="btn primary" href="#/create">Create an agent</a>
              <a className="btn ghost" href="#/agents">Audit a live one</a>
            </div>
          </div>

          <div aria-label="A receipt being verified live in your browser">
            {demoReceipt && (
              <>
                <ReceiptCard receipt={demoReceipt} rules={demoRules} settleDelayMs={200} stampStaggerMs={420} />
                {verdict && (
                  <div className="seal-wrap" style={{ animationDelay: "2s" }}>
                    <span style={{ animationDelay: `${200 + demoRules.length * 420 + 200}ms`, display: "inline-block" }}>
                      <Seal text={verdict.ok ? " verified in your browser · sr25519 · " : " verification failed · "} failed={!verdict.ok} />
                    </span>
                  </div>
                )}
                <p className="eyebrow" style={{ textAlign: "right", marginTop: "0.2rem" }}>
                  live verification — not a picture of one
                </p>
              </>
            )}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <span className="eyebrow">The instrument</span>
          <h2>No agent holds authority. It borrows yours.</h2>
          <p className="section-lede">
            The AI runs wherever you choose — your laptop, your server, a hosted model. What lives
            on the chain is the leash. Three clauses, enforced by contract, not by promise:
          </p>
          <div className="clauses">
            <div className="clause">
              <span className="cno">§1</span>
              <h3>The mandate</h3>
              <p>
                Spending caps, a list of allowed recipients, and an expiry date. Below your
                threshold it acts alone; above it, your phone buzzes and your signature — for that
                exact action, once — is required. Beyond the ceiling there is no path at all.
              </p>
              <p className="clause-fact">enforced in MandateHub · verified on the live runtime</p>
            </div>
            <div className="clause">
              <span className="cno">§2</span>
              <h3>The receipts</h3>
              <p>
                Every action — including the ones it declined to take — becomes a signed receipt,
                chained to the last by its fingerprint. Remove one and the chain shows a gap.
                Change one letter and the signature breaks. Forever.
              </p>
              <p className="clause-fact">hash-chained · anchored on-chain every 32 receipts</p>
            </div>
            <div className="clause">
              <span className="cno">§3</span>
              <h3>The kill switch</h3>
              <p>
                Four independent ways to stop it: pause it, revoke it (permanent — funds sweep back
                to you), let it expire, or simply go quiet and let the dead-man's switch pause it
                for you. Any one of them works from your phone.
              </p>
              <p className="clause-fact">revoke halts the agent within one block</p>
            </div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <span className="eyebrow">Bring any brain</span>
          <h2>Your Claude account, your OpenAI key, or your own hardware.</h2>
          <p className="section-lede">
            The leash doesn't care which model thinks. Plug in an Anthropic or OpenAI key — it
            never leaves your machine, never appears in any public record — or run open weights
            locally for full sovereignty. The only difference is the label, and the label never
            lies:
          </p>
          <p>
            <span className="badge hosted">hosted model — actions verified, outputs not re-executable</span>
            &nbsp;&nbsp;
            <span className="badge pinned">pinned open weights — challengeable</span>
          </p>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="fineprint">
            <h3>What this does not do — read before trusting it</h3>
            <p>
              <strong>We can't grade the agent's judgment.</strong> Receipts prove what it did and
              that it stayed inside the rules — not that its decisions were wise.
            </p>
            <p>
              <strong>Hosted models aren't replayable.</strong> If the brain is an API, no one can
              re-run it to check the output word-for-word. The badge says so instead of pretending.
            </p>
            <p>
              <strong>If someone steals the machine it runs on,</strong> the damage is capped at
              what's left of this epoch's allowance — then you revoke.
            </p>
            <p style={{ marginTop: "1rem" }}>
              Don't take this page's word for any of it:&nbsp;
              <code>npx @mandate/watcher verify</code> runs every check yourself, offline.
            </p>
          </div>
        </div>
      </section>

      <div className="microprint" aria-hidden="true">
        {"mandate·receipt·seal·no authority without a mandate·no action without a receipt·no receipt without a signature·".repeat(6)}
      </div>
      <footer className="sitefooter">
        <div className="container links">
          <span>Mandate — built on Polkadot, Paseo testnet</span>
          <a href="#/agents">Public registry</a>
          <span>spec/PROTOCOL.md is the truth</span>
          <span>press ` for the audit tape</span>
        </div>
      </footer>
    </>
  );
}
