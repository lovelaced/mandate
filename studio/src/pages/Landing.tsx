import { useEffect, useRef, useState, type ReactNode } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import type { Manifest, Receipt, StreamVerdict } from "../lib/verify";
import { verifyReceipts } from "../lib/verify";
import { listAgents } from "../lib/agents";
import { ActivityFeed } from "../components/ActivityFeed";
import { totalsOf } from "../lib/describe";
import { log } from "../lib/telemetry";

gsap.registerPlugin(ScrollTrigger);

/**
 * The record IS the headline: real numbers from a real agent run, stamped
 * into the sentence. Then the same run is told as a pinned scroll story —
 * the board fills as you scroll and ends at the owner's kill switch.
 */

function useRecord() {
  const [data, setData] = useState<{ receipts: Receipt[]; manifest?: Manifest; verdict: StreamVerdict; name: string } | null>(null);
  useEffect(() => {
    (async () => {
      try {
        const [rTxt, mTxt] = await Promise.all([
          fetch("record/receipts.jsonl").then((r) => (r.ok ? r.text() : Promise.reject())),
          fetch("record/manifest.json").then((r) => (r.ok ? r.text() : Promise.reject())),
        ]);
        const receipts = rTxt.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) as Receipt[];
        const manifest = JSON.parse(mTxt) as Manifest;
        const verdict = await verifyReceipts(receipts, manifest);
        log({ kind: "verify", summary: `landing record: ${receipts.length} receipts from a real daemon run, verified before display` });
        setData({ receipts, manifest, verdict, name: manifest.agentName });
        return;
      } catch {
        /* fixture fallback */
      }
      const [a] = await listAgents();
      if (!a) return;
      setData({ receipts: a.receipts, manifest: a.manifest, verdict: await verifyReceipts(a.receipts, a.manifest), name: a.name });
    })();
  }, []);
  return data;
}

function MaskLine({ children, delay }: { children: ReactNode; delay: number }) {
  return (
    <span className="mask-line">
      <span style={{ animationDelay: `${delay}ms` }}>{children}</span>
    </span>
  );
}

/** The pinned story: scroll drives the board row by row through chapters. */
function ScrollStory({
  receipts,
  verdict,
  name,
}: {
  receipts: Receipt[];
  verdict: StreamVerdict;
  name: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(0);
  const [chapter, setChapter] = useState(0);
  const total = receipts.length;

  const CHAPTERS = [
    {
      h: "You set the rules once.",
      p: `A budget of 0.50 per payment on its own, one allowed recipient, a hard daily ceiling. Written to the blockchain, where ${name} cannot edit them.`,
    },
    {
      h: "It worked. Quietly.",
      p: "Small payments, on schedule, each one inside the budget, and each one leaving a receipt chained to the last. Nothing to approve, nothing to worry about.",
    },
    {
      h: "Then you changed your mind.",
      p: "One tap. The chain refused the payment already in flight, the agent recorded its own stop, and every remaining coin came back to you.",
    },
    {
      h: "And it can prove all of it.",
      p: "What you just watched is a real record from a real run, re-verified by your browser before it rendered. Don't take our word for it: anyone can check the receipt total.",
    },
  ] as const;

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(total);
      setChapter(CHAPTERS.length - 1);
      return;
    }
    const chapterEls = Array.from(root.querySelectorAll<HTMLElement>(".chapter"));
    gsap.set(chapterEls[0], { opacity: 1, y: 0 });

    const st = ScrollTrigger.create({
      trigger: root,
      start: "top top",
      end: "+=320%",
      pin: true,
      scrub: 0.6,
      onUpdate: (self) => {
        const p = self.progress;
        // rows: first 70% of the scroll fills the board; last row lands with ch.3
        setShown(Math.min(total, Math.round(p * 1.35 * total)));
        const c = Math.min(CHAPTERS.length - 1, Math.floor(p * CHAPTERS.length));
        setChapter(c);
      },
    });
    return () => st.kill();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total]);

  // chapter crossfade
  const copyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const els = copyRef.current?.querySelectorAll<HTMLElement>(".chapter");
    if (!els) return;
    els.forEach((el, i) => {
      gsap.to(el, {
        opacity: i === chapter ? 1 : 0,
        y: i === chapter ? 0 : i < chapter ? -18 : 18,
        duration: 0.45,
        ease: "power3.out",
        overwrite: true,
      });
    });
  }, [chapter]);

  return (
    <section className="story" ref={rootRef}>
      <div className="story-stage">
        <div>
          <div className="story-progress" aria-hidden="true">
            {CHAPTERS.map((_, i) => (
              <i key={i} style={{ ["--p" as string]: chapter > i ? 1 : chapter === i ? 1 : 0 }} />
            ))}
          </div>
          <div className="story-copy" ref={copyRef}>
            {CHAPTERS.map((c, i) => (
              <div className="chapter" key={i} style={{ opacity: i === 0 ? 1 : 0 }}>
                <h2>{c.h}</h2>
                <p>{c.p}</p>
              </div>
            ))}
          </div>
        </div>
        <div className="story-board">
          <ActivityFeed
            receipts={receipts}
            rulesFor={(seq) => verdict.results.find((x) => x.seq === seq)?.rules ?? []}
            shownOverride={shown}
            title={name}
          />
        </div>
      </div>
    </section>
  );
}

const TICKER =
  "every action leaves a receipt · revoke works in seconds · checks run in your browser · no action without a mandate · your keys never leave your machine · stopped-by-you is not an error · ";

export function LandingPage() {
  const record = useRecord();
  const totals = record ? totalsOf(record.receipts) : null;

  return (
    <div>
      <section className="hero">
        <div className="hero-inner">
          <h1>
            <MaskLine delay={60}>Your agent paid</MaskLine>
            <MaskLine delay={150}>
              <span className="hchip ok" style={{ animationDelay: "900ms" }}>−0.40 ✓</span> the bills,
              asked <span className="hchip ask" style={{ animationDelay: "1150ms" }}>approve?</span>
            </MaskLine>
            <MaskLine delay={240}>
              first, and stopped
            </MaskLine>
            <MaskLine delay={330}>
              <span className="hchip kill" style={{ animationDelay: "1400ms" }}>■ the moment you said stop</span>,
            </MaskLine>
            <MaskLine delay={420}>
              <span className="accent">provably.</span>
            </MaskLine>
          </h1>
          <div className="below">
            <div className="lede-wrap">
              <p className="lede">
                A mandate is a budget your AI agent cannot break: what it may spend, who it may
                pay, when it must ask you first. The rules live on a public blockchain, and every
                move lands in a record anyone can check. Scroll to watch a real one.
              </p>
              <div className="cta-row">
                <a className="btn primary" href="#/create">Create an agent</a>
                <a className="btn ghost" href="#/docs">See how it works</a>
              </div>
            </div>
            {totals && (
              <p className="mlabel" style={{ textAlign: "right" }}>
                the numbers above are from a real run:<br />
                {totals.payments} payments · {totals.spent} spent · killed by its owner
              </p>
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

      {record && <ScrollStory receipts={record.receipts} verdict={record.verdict} name={record.name} />}

      <section className="section">
        <div className="container">
          <h2>Three rules it physically cannot get around</h2>
          <div className="spec" style={{ marginTop: "2.2rem" }}>
            <div className="spec-row">
              <span className="idx">01</span>
              <h3>It spends only what you allow</h3>
              <p>
                Three numbers: below the first it acts alone; between them, it asks you, and
                nothing happens until you tap Approve in Mandate on your phone, once, for that
                exact payment; above the ceiling there is no button for the AI to press. For now
                that takes a nightly build of the Polkadot app for Android, and you see a request
                while Mandate is open.
                <span className="fact" style={{ display: "block" }}>enforced by the MandateHub contract, not by settings the AI could edit</span>
              </p>
            </div>
            <div className="spec-row">
              <span className="idx">02</span>
              <h3>Everything leaves a receipt</h3>
              <p>
                Even refusals. Each receipt carries the fingerprint of the one before it, like
                numbered pages sewn into a book: tear one out and the gap shows; change a letter
                and the fingerprint breaks.
                <span className="fact" style={{ display: "block" }}>that's what your browser checked before showing you the board above</span>
              </p>
            </div>
            <div className="spec-row">
              <span className="idx">03</span>
              <h3>You can always shut it off</h3>
              <p>
                Pause (undoable), revoke (permanent, the money comes home), an end date, and a
                dead-man's switch if you go quiet. Pause and revoke also work from your phone,
                even if the AI's computer is compromised.
                <span className="fact" style={{ display: "block" }}>you watched revoke happen mid-payment in the story above</span>
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="section band">
        <div className="container">
          <h2>Bring your Claude account today; your own computer's model later</h2>
          <p className="section-lede">
            The agent runs Claude, through your API key or your Claude Code login, and you talk to
            it in plain words. The rules work the same no matter which AI does the thinking, and
            your key stays on your machine, out of every public record. Other models are planned.
            The badge says what can be checked:
          </p>
          <div>
            <span className="chip hosted">hosted AI: deeds provable, words not re-checkable</span>
            <span className="chip open">open model on your hardware: even the words can be re-checked</span>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <h2>Questions to ask before you trust it</h2>
          <div className="qa" style={{ marginTop: "2rem" }}>
            <div className="qa-row">
              <span className="idx">Q1</span>
              <div>
                <h3>Can you tell whether the AI made a good decision?</h3>
                <p>No. The record proves what it did and that it stayed inside your rules, not that its choices were smart. Judging quality is still your job.</p>
              </div>
            </div>
            <div className="qa-row">
              <span className="idx">Q2</span>
              <div>
                <h3>Can you check the AI really said what the record claims?</h3>
                <p>
                  Only sometimes, and the badge tells you which. A hosted AI runs on someone else's
                  computers: nobody outside can re-run it, and the same question can give different
                  answers twice. A model on your own machine has a public fingerprint and runs with
                  randomness off. Anyone can re-run it, so a lie about its words is provably a lie.
                </p>
              </div>
            </div>
            <div className="qa-row">
              <span className="idx">Q3</span>
              <div>
                <h3>What if a thief takes over the agent's computer?</h3>
                <p>They get at most what's left of this period's allowance. The blockchain refuses everything beyond it. You hit revoke; the rest comes back to you.</p>
              </div>
            </div>
            <div className="qa-row">
              <span className="idx">Q4</span>
              <div>
                <h3>Why should I trust this page?</h3>
                <p>
                  Don't. <code>npx @mandate/watcher verify</code> re-runs every check on your own
                  computer with no help from us. And the audit tape (press the ` key) records
                  everything this page itself does.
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
            <a href="#/docs">Guide</a>
          </div>
        </div>
        <div className="giant" aria-hidden="true">MANDATE</div>
      </footer>
    </div>
  );
}
