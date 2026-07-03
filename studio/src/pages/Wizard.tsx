/**
 * Onboarding wizard shell (§9.2) — the seven steps, scaffolded. Steps 1–7
 * become live as the Hub contract client and Bulletin upload land; the
 * structure, copy doctrine, and progressive disclosure are set here.
 */
const STEPS: { title: string; body: string }[] = [
  { title: "Connect", body: "Host account, funds status, and whether a personhood alias is available. Read-only browsing never needs this — you connect at the first signing moment, not at the door." },
  { title: "Pick what it does", body: "Templates: DCA buyer, treasury sentinel, task worker. The full system prompt is always visible and never summarized away." },
  { title: "Choose the brain", body: "Anthropic key, OpenAI-compatible, or a local model. Each card shows the honesty badge it will earn. Your key is written only into the env file you download — never persisted, never sent anywhere; the transparency console shows the absence." },
  { title: "Set the leash", body: "One slider, one sentence: “Your agent can spend up to 0.5 DOT per action on its own. From 0.5 to 20 DOT it asks your phone first. It can never spend more than 25 DOT per day, no matter what.”" },
  { title: "Review the constitution", body: "The full manifest JSON, hash computed in view. Two real actions, two signatures: publish to Bulletin, create the mandate on Hub." },
  { title: "Bring it to life", body: "npx mandated up --mandate <id> — the daemon pairs, and this page flips to “alive” on the first heartbeat receipt." },
  { title: "The receipts", body: "Verification one-liners for everything just created. The wizard's last act is teaching you how to distrust it." },
];

export function WizardPage() {
  return (
    <>
      <h1>Create a verifiable agent</h1>
      <p className="lede">
        Fifteen minutes from a fresh browser to a live agent anyone can audit. Nothing here is
        hidden deeper than one click; every action appears in the transparency console with a
        command to reproduce it.
      </p>
      {STEPS.map((s, i) => (
        <section className="wizard-step" key={s.title}>
          <div className="n">step {i + 1} of 7</div>
          <h2 style={{ margin: "0.2rem 0 0.3rem" }}>{s.title}</h2>
          <p style={{ margin: 0, color: "var(--ink-soft)" }}>{s.body}</p>
        </section>
      ))}
      <button className="primary" disabled title="Lands with the Hub contract client (M5)">
        Start — pending Hub wiring
      </button>
    </>
  );
}
