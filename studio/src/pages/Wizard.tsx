/**
 * Onboarding wizard shell (§9.2) — set like a passport application:
 * numbered sections of one official form. Copy is written from the
 * owner's side of the screen; the final step teaches distrust.
 */
const STEPS: { title: string; body: string; fact?: string }[] = [
  {
    title: "Connect",
    body: "Your Polkadot identity, your funds, nothing else — no email, no account, no password. Browsing never needs this; you connect at the first signature, not at the door.",
  },
  {
    title: "Pick what it does",
    body: "Start from a template — a DCA buyer, a treasury sentinel, a task worker — then make it yours. The full instructions your agent runs on are printed here and stay public forever. Nothing is summarized away.",
    fact: "the system prompt is part of the public constitution",
  },
  {
    title: "Choose the brain",
    body: "Paste an Anthropic or OpenAI key, point at your own endpoint, or pick a local model. Your key is written into one file you download and nowhere else — this page keeps no copy, and the audit tape proves the absence.",
    fact: "keys never appear on any chain, in any receipt, or in any log",
  },
  {
    title: "Set the leash",
    body: "One slider, one sentence: “Your agent can spend up to 0.5 on its own. From 0.5 to 20 it asks your phone first. It can never spend more than 25 a day, no matter what.” The sentence is the contract.",
    fact: "enforced by MandateHub on-chain, not by settings the agent can edit",
  },
  {
    title: "Sign the constitution",
    body: "Review the full document — the model, the rules, the instructions — and sign twice: once to publish it permanently, once to create the mandate that binds your agent to it. Change one letter later and the binding visibly breaks.",
  },
  {
    title: "Bring it to life",
    body: "One command on any machine you trust. The agent pairs with your phone, takes its first heartbeat, and its public page — this site, no login — flips to alive.",
    fact: "npx mandated up --mandate <id>",
  },
  {
    title: "Learn to distrust us",
    body: "The last screen hands you the commands that verify everything you just created — the mandate on-chain, the constitution's fingerprint, the live receipt stream — with no help from this app.",
    fact: "npx @mandate/watcher verify",
  },
];

export function WizardPage() {
  return (
    <div className="container page formsheet">
      <span className="eyebrow">Application · Form M-1</span>
      <h1>Issue a mandate</h1>
      <p className="lede">
        Fifteen minutes from a fresh browser to a live agent anyone can audit. Seven sections,
        two signatures, nothing hidden deeper than one click.
      </p>
      {STEPS.map((s, i) => (
        <section className="wizard-step" key={s.title}>
          <span className="n">section {i + 1} of 7</span>
          <h2>{s.title}</h2>
          <p>{s.body}</p>
          {s.fact && <p className="mono" style={{ marginTop: "0.6rem", fontSize: "0.66rem", color: "var(--ink)" }}>{s.fact}</p>}
        </section>
      ))}
      <button className="btn primary" disabled title="Opens when the Hub contract client lands (M5)">
        Begin — opens with the Hub client
      </button>
    </div>
  );
}
