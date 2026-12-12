/**
 * Onboarding wizard shell (§9.2) — set like a passport application:
 * numbered sections of one official form. Copy is written from the
 * owner's side of the screen; the final step teaches distrust.
 */
const STEPS: { title: string; body: string; fact?: string }[] = [
  {
    title: "Connect",
    body: "Scan once with the Polkadot app on your phone. No email, no account, no password. You only connect when something needs your signature, never just to look around.",
  },
  {
    title: "Pick what it does",
    body: "Start from a ready-made job (buy a little crypto every week, keep watch over a shared wallet, take on paid tasks), then make it yours. The exact instructions your agent will follow are printed in full, and they stay public.",
    fact: "its instructions are part of its public rulebook, so nothing is hidden",
  },
  {
    title: "Choose the brain",
    body: "Paste the Claude or OpenAI key you already have, point at your own server, or pick a free model to run at home. Your key is written into one file that you download. This page keeps no copy, and its audit tape (the log of everything the page does) shows it sent nothing anywhere.",
    fact: "your key never appears in any public record, ever",
  },
  {
    title: "Set the leash",
    body: "One slider, one sentence: “Your agent can spend up to 0.5 on its own. From 0.5 to 20 it asks your phone first. It can never spend more than 25 a day, no matter what.” That sentence becomes the rule, word for word.",
    fact: "the blockchain enforces these numbers; the AI cannot change them",
  },
  {
    title: "Sign the rulebook",
    body: "Read the whole thing (which brain, which rules, which instructions), then sign twice: once to publish it permanently, once to bind your agent to it. If anyone changes a single letter later, the seal visibly breaks.",
  },
  {
    title: "Bring it to life",
    body: "Copy one command onto any computer you trust and run it. The agent takes its first heartbeat and its public page on this site flips to alive. Link your phone once, and it can approve the agent's bigger payments, pause it, and revoke it.",
    fact: "npx mandated up --mandate <id>",
  },
  {
    title: "Learn to distrust us",
    body: "The last screen hands you the commands that double-check everything you just made (the rules, the rulebook's fingerprint, the live record) using only your own computer, with no help from this website.",
    fact: "npx @mandate/watcher verify",
  },
];

export function WizardPage() {
  return (
    <div className="container page formsheet">
      <h1>Set up your agent</h1>
      <p className="lede">
        The steps this page will walk you through, once it opens. Today the same steps run from the command line, and the agent repeats one fixed payment until an AI model is connected.
        Seven short sections, two signatures, nothing hidden deeper than one click.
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
        Begin (not open yet)
      </button>
    </div>
  );
}
