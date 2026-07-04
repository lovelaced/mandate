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
              A mandate is a short list of rules your AI helper cannot break: how much it can
              spend, who it can pay, when it must ask you first, and when it switches off. The
              rules live on a public blockchain — a computer the AI can't edit — and everything it
              does is written into a public record that anyone can check, no account needed.
            </p>
            <div className="cta-row">
              <a className="btn primary" href="#/create">Create an agent</a>
              <a className="btn ghost" href="#/agents">Audit a live one</a>
            </div>
          </div>

          <div aria-label="A receipt being verified live in your browser">
            {demoReceipt && (
              <>
                <ReceiptCard receipt={demoReceipt} rules={demoRules} settleDelayMs={200} stampStaggerMs={420} defaultOpen />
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
          <span className="eyebrow">How it works</span>
          <h2>The AI has no money and no power of its own. It borrows yours — on your terms.</h2>
          <p className="section-lede">
            The AI itself runs anywhere you like: your laptop, a server, a chat service. What
            lives on the blockchain are three rules it physically cannot get around:
          </p>
          <div className="clauses">
            <div className="clause">
              <span className="cno">§1</span>
              <h3>It spends only what you allow</h3>
              <p>
                You set three numbers. Small amounts: it acts on its own. Medium amounts: your
                phone buzzes and nothing happens until you tap Approve — that approval works once,
                for that exact payment. Big amounts: impossible. There is no button for the AI to
                press.
              </p>
              <p className="clause-fact">the limits are checked by the blockchain, not by settings the AI could edit</p>
            </div>
            <div className="clause">
              <span className="cno">§2</span>
              <h3>Everything it does leaves a receipt</h3>
              <p>
                Every action — even the ones it refused to do — becomes a receipt, and each receipt
                carries the fingerprint of the one before it, like numbered pages sewn into a book.
                Tear a page out and the gap shows. Change one letter and the fingerprint no longer
                matches. Anyone can check this, forever.
              </p>
              <p className="clause-fact">that's what the green checkmarks on this page are doing right now</p>
            </div>
            <div className="clause">
              <span className="cno">§3</span>
              <h3>You can always shut it off</h3>
              <p>
                Four separate off-switches: pause it (undoable), revoke it (permanent — your money
                comes straight back), let its end date arrive, or just stop checking in and it
                pauses itself. Any one of them works from your phone, even if the AI's computer has
                been taken over.
              </p>
              <p className="clause-fact">revoking stops the agent within seconds</p>
            </div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <span className="eyebrow">Bring any brain</span>
          <h2>Use your Claude account, your OpenAI key, or a model on your own computer.</h2>
          <p className="section-lede">
            The rules work the same no matter which AI does the thinking. Paste in the key you
            already have — it stays on your machine and never appears in any public record — or
            run a free open model on your own hardware. Each agent wears a badge saying which kind
            of brain it has, and what that means for checking up on it:
          </p>
          <p>
            <span className="badge hosted">hosted AI — every action provable, its words not re-checkable</span>
            &nbsp;&nbsp;
            <span className="badge pinned">runs on open weights — even its words can be re-checked</span>
          </p>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="fineprint">
            <h3>Honest answers to fair questions</h3>
            <p>
              <strong>Can you tell whether the AI made a good decision?</strong> No. The record
              proves what it did and that it stayed inside your rules — not that its choices were
              smart. Judging quality is still your job.
            </p>
            <p>
              <strong>Can you check the AI really said what the record claims?</strong> Only
              sometimes — and we say which, right on the badge. A hosted AI (like Claude or
              ChatGPT) runs on someone else's computers: nobody outside can run that model to
              double-check it, and even asking it the same question twice can give different
              answers. So for hosted brains, the deeds are provable but the words are not. A model
              running on your own machine is different: its file has a public fingerprint and its
              randomness is switched off, so the same question always gives the same answer —
              anyone can re-run it, and a false claim about its output can be proven false.
            </p>
            <p>
              <strong>What if a thief takes over the computer the agent runs on?</strong> They get
              at most what was left of this period's spending allowance — the blockchain refuses
              everything beyond it. Then you hit revoke and the rest of the money comes back to
              you.
            </p>
            <p style={{ marginTop: "1rem" }}>
              And don't take this page's word for any of it:&nbsp;
              <code>npx @mandate/watcher verify</code> re-runs every check on your own computer,
              with no help from us.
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
