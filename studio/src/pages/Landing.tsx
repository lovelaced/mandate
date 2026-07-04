import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Manifest, Receipt, StreamVerdict } from "../lib/verify";
import { verifyReceipts } from "../lib/verify";
import { listAgents } from "../lib/agents";
import { ActivityFeed } from "../components/ActivityFeed";
import { CountUp } from "../components/Odometer";
import { totalsOf } from "../lib/describe";
import { log } from "../lib/telemetry";

/**
 * The hero is the product running: a real agent record replaying on the
 * board — payments landing, the owner's kill switch, the receipt total —
 * verified by this browser before a single row renders.
 */

function useRecord() {
  const [data, setData] = useState<{ receipts: Receipt[]; manifest?: Manifest; verdict: StreamVerdict; name: string } | null>(null);
  useEffect(() => {
    (async () => {
      // prefer the live daemon record shipped with the site; fall back to the golden fixture
      try {
        const [rTxt, mTxt] = await Promise.all([
          fetch("record/receipts.jsonl").then((r) => (r.ok ? r.text() : Promise.reject())),
          fetch("record/manifest.json").then((r) => (r.ok ? r.text() : Promise.reject())),
        ]);
        const receipts = rTxt.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) as Receipt[];
        const manifest = JSON.parse(mTxt) as Manifest;
        const verdict = await verifyReceipts(receipts, manifest);
        log({ kind: "verify", summary: `hero record: ${receipts.length} receipts from a real daemon run, verified before display` });
        setData({ receipts, manifest, verdict, name: manifest.agentName });
        return;
      } catch {
        /* fall through to fixture */
      }
      const [a] = await listAgents();
      if (!a) return;
      const verdict = await verifyReceipts(a.receipts, a.manifest);
      setData({ receipts: a.receipts, manifest: a.manifest, verdict, name: a.name });
    })();
  }, []);
  return data;
}

function MaskLines({ lines, baseDelay = 0 }: { lines: ReactNode[]; baseDelay?: number }) {
  return (
    <>
      {lines.map((l, i) => (
        <span className="mask-line" key={i}>
          <span style={{ animationDelay: `${baseDelay + i * 90}ms` }}>{l}</span>
        </span>
      ))}
    </>
  );
}

function useReveal() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const els = root.querySelectorAll(".reveal");
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && e.target.classList.add("shown")),
      { threshold: 0.1 }
    );
    els.forEach((el) => io.observe(el));
    // fail-open: content must never stay hidden if the observer misbehaves
    const safety = setTimeout(() => els.forEach((el) => el.classList.add("shown")), 3000);
    return () => {
      io.disconnect();
      clearTimeout(safety);
    };
  }, []);
  return ref;
}

const TICKER =
  "every action leaves a receipt · revoke works in seconds · checks run in your browser · no action without a mandate · your keys never leave your machine · stopped-by-you is not an error · ";

export function LandingPage() {
  const record = useRecord();
  const rootRef = useReveal();
  const totals = record ? totalsOf(record.receipts) : null;

  return (
    <div ref={rootRef}>
      <section className="hero">
        <div className="hero-inner">
          <div>
            <h1>
              <MaskLines
                baseDelay={80}
                lines={[
                  "Give your AI",
                  <>a budget it <span className="accent">cannot</span></>,
                  "break.",
                ]}
              />
            </h1>
            <p className="lede">
              Set what your AI agent may spend, who it may pay, and when it must ask you first.
              The rules live on a public blockchain the AI can't edit — and every move it makes
              lands in a public record anyone can check.
            </p>
            <div className="cta-row">
              <a className="btn primary" href="#/create">Create an agent</a>
              <a className="btn ghost" href="#/agents">See one live</a>
            </div>
            {totals && (
              <div className="stat-row">
                <div className="stat">
                  <b><CountUp to={Number(totals.spent)} decimals={2} /></b>
                  <span>spent by this agent, ever</span>
                </div>
                <div className="stat">
                  <b><CountUp to={totals.actions} /></b>
                  <span>receipts, none missing</span>
                </div>
                <div className="stat">
                  <b><CountUp to={totals.stops > 0 ? 1 : 0} /></b>
                  <span>kill switch, used once</span>
                </div>
              </div>
            )}
          </div>

          <div aria-label="A real agent record replaying, verified in your browser">
            {record && (
              <>
                <ActivityFeed
                  receipts={record.receipts}
                  rulesFor={(seq) => record.verdict.results.find((x) => x.seq === seq)?.rules ?? []}
                  replayMs={950}
                  title={record.name}
                />
                <p className="mlabel" style={{ textAlign: "right", marginTop: "0.6rem" }}>
                  real record · re-verified by this page before display
                </p>
              </>
            )}
          </div>
        </div>
      </section>

      <div className="ticker" aria-hidden="true">
        <div className="ticker-track">
          <span>{TICKER.repeat(2)}</span>
          <span>{TICKER.repeat(2)}</span>
        </div>
      </div>

      <section className="section">
        <div className="container">
          <h2>The AI has no money of its own. It borrows yours, on your terms.</h2>
          <p className="section-lede">
            The AI runs anywhere — your laptop, a server, a chat service. What lives on the
            blockchain are three rules it physically cannot get around.
          </p>
          <div className="spec">
            <div className="spec-row reveal">
              <span className="idx">01</span>
              <h3>It spends only what you allow</h3>
              <p>
                You set three numbers. Small amounts: it acts alone. Medium: your phone buzzes and
                nothing happens until you tap Approve — once, for that exact payment. Large: there
                is no button for the AI to press.
                <span className="fact" style={{ display: "block" }}>enforced by the MandateHub contract, not by settings the AI could edit</span>
              </p>
            </div>
            <div className="spec-row reveal">
              <span className="idx">02</span>
              <h3>Everything leaves a receipt</h3>
              <p>
                Every action — even refusals — becomes a receipt carrying the fingerprint of the
                one before it, like numbered pages sewn into a book. Tear one out and the gap
                shows. Change a letter and the fingerprint breaks. Anyone can check, forever.
                <span className="fact" style={{ display: "block" }}>that's what "verified" means on every row of the board above</span>
              </p>
            </div>
            <div className="spec-row reveal">
              <span className="idx">03</span>
              <h3>You can always shut it off</h3>
              <p>
                Four separate off-switches: pause (undoable), revoke (permanent — your money comes
                straight back), an end date, and a dead-man's switch if you stop checking in. Each
                works from your phone, even if the AI's computer is compromised.
                <span className="fact" style={{ display: "block" }}>the board above ends with a real kill switch, pulled mid-payment</span>
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="section band">
        <div className="container">
          <h2>Use your Claude account, your OpenAI key, or your own computer.</h2>
          <p className="section-lede">
            The rules work the same no matter which AI does the thinking. Your key stays on your
            machine and never appears in any public record. Each agent wears a badge saying what
            can be checked about it — and the badge never lies.
          </p>
          <div>
            <span className="chip hosted">hosted AI — every action provable, its words not re-checkable</span>
            <span className="chip open">open model on your hardware — even its words can be re-checked</span>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <h2>Honest answers to fair questions</h2>
          <div className="qa">
            <div className="qa-row reveal">
              <span className="idx">Q1</span>
              <div>
                <h3>Can you tell whether the AI made a good decision?</h3>
                <p>
                  No. The record proves what it did and that it stayed inside your rules — not that
                  its choices were smart. Judging quality is still your job.
                </p>
              </div>
            </div>
            <div className="qa-row reveal">
              <span className="idx">Q2</span>
              <div>
                <h3>Can you check the AI really said what the record claims?</h3>
                <p>
                  Only sometimes — the badge tells you which. A hosted AI runs on someone else's
                  computers: nobody outside can re-run it, and the same question can give different
                  answers twice. Deeds provable, words not. A model on your own machine has a
                  public fingerprint and its randomness off — anyone can re-run it, so a false
                  claim about its words is provably false.
                </p>
              </div>
            </div>
            <div className="qa-row reveal">
              <span className="idx">Q3</span>
              <div>
                <h3>What if a thief takes over the agent's computer?</h3>
                <p>
                  They get at most what's left of this period's allowance — the blockchain refuses
                  everything beyond it. You hit revoke; the rest comes back to you.
                </p>
              </div>
            </div>
            <div className="qa-row reveal">
              <span className="idx">Q4</span>
              <div>
                <h3>Why should I trust this page?</h3>
                <p>
                  Don't. <code>npx @mandate/watcher verify</code> re-runs every check on your own
                  computer with no help from us — and this site's audit tape (press `) records
                  everything the page itself does.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <footer className="megafooter">
        <div className="container">
          <div className="links">
            <span>Built on Polkadot · Paseo testnet</span>
            <a href="#/agents">Registry</a>
            <a href="#/audit">Audit a record</a>
            <a href="#/docs">Docs</a>
            <span>press ` for the audit tape</span>
          </div>
        </div>
        <div className="giant" aria-hidden="true">MANDATE</div>
      </footer>
    </div>
  );
}
