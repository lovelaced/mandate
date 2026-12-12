/**
 * Guide (#/docs, alias #/guide): the on-site version of docs/GUIDE.md — how to
 * set one up in minutes, what an AI agent can do wielding `dot` + `mandated`
 * together, the recipes, how to operate and verify, and the CLI reference.
 * The agent-first section mirrors /llms.txt, which ships in the site root.
 */

import type { ReactNode } from "react";

function Cmd({ children }: { children: string }) {
  return <pre className="cmdblock"><code>{children}</code></pre>;
}

/** One "in the hands of an agent" scene: a plain-English ask, the commands the
 *  assistant actually runs, and what lands on-chain. */
function Cast({ ask, cmd, out }: { ask: string; cmd: string; out: ReactNode }) {
  return (
    <div className="cast">
      <span className="cast-who">You tell your AI assistant</span>
      <p className="cast-ask">“{ask}”</p>
      <p className="cast-run">It reaches for the two CLIs and runs:</p>
      <Cmd>{cmd}</Cmd>
      <p className="cast-out">{out}</p>
    </div>
  );
}

export function DocsPage() {
  return (
    <div className="guide">
      {/* ---------------------------------------------------------------- hero */}
      <section className="guide-hero">
        <div className="container" style={{ maxWidth: "72rem" }}>
          <h1>
            Two tools. One on-chain leash. An agent you can actually{" "}
            <span className="accent">let loose.</span>
          </h1>
          <p className="lede">
            Setting up an agent that makes payments on its own takes two command-line tools working
            together, and about five minutes start to finish. <code>dot</code> moves the funds;{" "}
            <code>mandated</code> bounds them; the blockchain enforces the limits so you don't have
            to trust the agent, the vendor, or us.
          </p>
          <div className="twotools">
            <div className="tool">
              <div className="toolname"><b>dot</b> · <a href="https://paritytech.github.io/polkadot-cli/" rel="noreferrer">polkadot-cli</a></div>
              <div className="toolrole">The chain</div>
              <p>Keys, funding, mapping, balances, transfers, storage, events, XCM (messages between chains), governance: everything on-chain that isn't the leash.</p>
              <p className="toolinstall">A separate tool you install: <code>npm install -g polkadot-cli@latest</code></p>
            </div>
            <div className="tool">
              <div className="toolname">mandated</div>
              <div className="toolrole">The leash</div>
              <p>Issue a mandate, set the spending bands, run the agent, hit the kill switch, and produce a receipt for every move it makes.</p>
              <p className="toolinstall">Ships with this repo: <code>npm run build</code></p>
            </div>
          </div>
          <div className="cta-row" style={{ marginTop: "1.6rem" }}>
            <a className="btn primary" href="#/create">Create an agent</a>
            <a className="btn ghost" href="#/agents">Browse live agents</a>
          </div>
        </div>
      </section>

      {/* ------------------------------------------- in the hands of an agent */}
      <section className="section band">
        <div className="container" style={{ maxWidth: "72rem" }}>
          <h2>Put it in the hands of an agent</h2>
          <p className="section-lede">
            Both CLIs speak fluent JSON and are built to be driven by an AI assistant. Hand them to
            one and a single sentence becomes a live agent with hard spending caps and a record
            anyone can audit. The AI can do no <b>more</b> than before, but now you can safely let
            it act, because the leash lives on the chain, not in a prompt.
          </p>
          <Cast
            ask="Set up an agent that buys 1 PAS of DOT every day, never more than 10 a week, and stop it if I go quiet for two days."
            cmd={`dot account create session
SESSION_H160=$(dot account inspect session --json | jq -r .h160)
dot paseo-asset-hub-next.tx.Balances.transfer_keep_alive session 20000000000 --from owner   # 2 PAS (dot counts in planck, 10^10 per PAS)
dot paseo-asset-hub-next.tx.Revive.map_account --from session

mandated create --hub $HUB --session $SESSION_H160 --preset dca \\
  --allow <dot-venue> --fund 50 --json
mandated up --hub $HUB --mandate 7 --target <dot-venue> --value 1 --interval 1d`}
            out={<>→ <b>mandate #7 is live.</b> The 10-a-week ceiling and the two-day dead-man's switch are enforced by the contract. The agent physically cannot exceed them, and every daily buy leaves a receipt anyone can verify.</>}
          />
          <Cast
            ask="Is agent #7 behaving? Show me what it's spent, and pause it while I look."
            cmd={`mandated status --hub $HUB --mandate 7 --json
dot paseo-asset-hub-next.query.System.Account session          # raw on-chain balance
node watcher-cli/dist/index.js verify --file record/receipts.jsonl --json
mandated pause --hub $HUB --mandate 7`}
            out={<>→ The assistant reads the mandate's standing, cross-checks the balance on-chain, re-verifies the whole receipt chain locally, and freezes the agent in one block, all without a key that could do anything <b>beyond</b> what you allowed.</>}
          />
        </div>
      </section>

      {/* ---------------------------------------------------- set one up */}
      <section className="section">
        <div className="container" style={{ maxWidth: "60rem" }}>
          <h2>Set one up in five minutes</h2>
          <p className="section-lede">
            The chain-side prep is <code>dot</code>'s job; the last step is the only mandate-specific
            command. Do it once, then reuse it for every agent.
          </p>
          <p>
            You need <b>both</b> command-line tools: <a href="https://paritytech.github.io/polkadot-cli/" rel="noreferrer">polkadot-cli</a>{" "}
            (the <code>dot</code> command) is a separate install, and <code>mandated</code> ships with this repo.
          </p>
          <Cmd>{`npm install -g polkadot-cli@latest         # installs the dot command globally
# mandated: from this repo, run  npm run build,  then alias
#   node daemon/dist/src/index.js   as   mandated`}</Cmd>
          <div className="steps">
            <div className="step">
              <div className="step-head"><span className="step-num" /><h3>Teach <code>dot</code> about the chain</h3></div>
              <p>Mandate runs on Paseo Next v2, a different endpoint from the built-in v1 Asset Hub. Add it once.</p>
              <Cmd>{`dot chain add paseo-asset-hub-next --rpc wss://paseo-asset-hub-next-rpc.polkadot.io`}</Cmd>
            </div>
            <div className="step">
              <div className="step-head"><span className="step-num" /><h3>Two keys: cold owner, hot session</h3></div>
              <p>
                The <b>owner</b> key holds all authority (issue, change the rules, pause, revoke).
                Keep it off the agent's computer; a linked phone can approve, pause and revoke
                without it. The <b>session</b> key lives on the daemon box and has <b>no</b> power of
                its own. The mandate binds the session key by its pallet-revive H160:
              </p>
              <Cmd>{`dot account create owner && dot account create session
SESSION_H160=$(dot account inspect session --json | jq -r .h160)`}</Cmd>
            </div>
            <div className="step">
              <div className="step-head"><span className="step-num" /><h3>Fund and map</h3></div>
              <p>
                Get PAS from the <a href="https://faucet.polkadot.io" rel="noreferrer">faucet</a> (Paseo → Asset Hub Next),
                give the session key a little gas, and map both keys into pallet-revive:
              </p>
              <Cmd>{`dot paseo-asset-hub-next.tx.Balances.transfer_keep_alive session 20000000000 --from owner   # 2 PAS (dot counts in planck, 10^10 per PAS)
dot paseo-asset-hub-next.tx.Revive.map_account --from owner
dot paseo-asset-hub-next.tx.Revive.map_account --from session`}</Cmd>
            </div>
            <div className="step">
              <div className="step-head"><span className="step-num" /><h3>Bring a brain</h3></div>
              <p>
                <code>mandated chat</code> runs Claude: with an Anthropic API key in the environment
                it uses the API, and without one it runs Claude Code under your own login. The key
                comes in through an environment variable and never appears in any manifest, chain,
                receipt, or log. Only Claude runs today; other models are planned.
              </p>
              <Cmd>{`export MANDATE_ANTHROPIC_KEY=sk-ant-...       # or leave unset to use your Claude Code login
export MANDATE_OWNER_SURI="<owner mnemonic>"  # tells mandated who owns the mandate`}</Cmd>
            </div>
            <div className="step">
              <div className="step-head"><span className="step-num" /><h3>Issue the mandate in one command</h3></div>
              <p>
                Builds the rulebook, signs it with your owner key, binds its hash on-chain, funds the
                mandate. The leash comes from a named preset, and <code>mandated rules list</code> shows
                the exact sentence each one enforces.
              </p>
              <Cmd>{`mandated create --hub <HUB> --session $SESSION_H160 --preset dca \\
  --brain anthropic --model-id claude-opus-5-5 --allow <venue> --fund 50
# → mandate #7 created. "…up to 1.00 per payment on its own… expires in 90 days." Enforced by the chain.`}</Cmd>
            </div>
            <div className="step">
              <div className="step-head"><span className="step-num" /><h3>Run it</h3></div>
              <p>The daemon loops: check it's live → ask the contract if this exact move is allowed → execute → write a signed, chained receipt. <code>--max-actions N</code> for a test run.</p>
              <Cmd>{`mandated up --hub <HUB> --mandate 7 --target <venue> --value 1 --interval 1d`}</Cmd>
            </div>
          </div>
          <p style={{ color: "var(--ink-3)", fontSize: "0.85rem" }}>
            Want to rehearse with zero risk? <code>npm run local</code> stands up a private fork of
            the real runtime. The commands are exactly the same, plus <code>--dev-seal</code>, and you
            don't need the faucet.
          </p>
        </div>
      </section>

      {/* ---------------------------------------------------- use cases */}
      <section className="section band">
        <div className="container" style={{ maxWidth: "72rem" }}>
          <h2>What people run agents for</h2>
          <p className="section-lede">
            Each one works the same way: pick the preset, then run <code>create</code> and <code>up</code>.{" "}
            <code>mandated playbook</code> prints them with live command strings.
          </p>
          <div className="ucards">
            <div className="ucard">
              <h3>Dollar-cost-average buyer</h3>
              <p>A fixed small buy on a schedule. Can't buy more than the ceiling, can't pay anyone but the venue.</p>
              <code>--preset dca</code>
            </div>
            <div className="ucard">
              <h3>Allowance / payroll</h3>
              <p>Same person, same amount, every week, with a receipt both sides keep.</p>
              <code>--preset bill-pay</code>
            </div>
            <div className="ucard">
              <h3>Bill-pay with approvals</h3>
              <p>Small charges clear on their own; bigger ones wait until you approve them on your phone.</p>
              <code>--preset bill-pay</code>
            </div>
            <div className="ucard">
              <h3>Task worker (earns)</h3>
              <p>Claims escrowed jobs, does the work, gets paid against a specific receipt. <span className="soon">escrow · soon</span></p>
              <code>--preset task-worker</code>
            </div>
            <div className="ucard">
              <h3>Notary</h3>
              <p>Files a fingerprint of any document into its receipt chain: proof it existed, unchanged, at that moment.</p>
              <code>--preset pocket-money</code>
            </div>
            <div className="ucard">
              <h3>Status page / dead-man's switch</h3>
              <p>Checks in on a schedule; its public page reads alive/quiet. If the machine dies, the silence shows.</p>
              <code>--preset sentinel</code>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------- operate + verify */}
      <section className="section">
        <div className="container" style={{ maxWidth: "60rem" }}>
          <h2>Operate it, prove it</h2>
          <p className="section-lede">
            Two lenses on the same agent: <code>mandated</code> for the leash, <code>dot</code> for
            the raw chain underneath. The second is how you check the first without trusting it.
          </p>
          <Cmd>{`# the kill switches (owner-signed); status needs no key, so anyone can check standing
mandated status  --hub $HUB --mandate 7      # live? what it holds, its limits, spent so far
mandated pause   --hub $HUB --mandate 7      # reversible, next block
mandated revoke  --hub $HUB --mandate 7 --yes   # permanent; unspent funds sweep home

# the raw chain, no trust required
dot paseo-asset-hub-next.query.System.Account session   # balances moving in real time
dot paseo-asset-hub-next.events.Revive                  # what pallet-revive recorded

# verify the record yourself: offline, deterministic, no keys
node watcher-cli/dist/index.js verify --file record/receipts.jsonl --manifest record/manifest.json`}</Cmd>
          <p style={{ color: "var(--ink-2)", fontSize: "0.9rem" }}>
            A tampered byte fails the signature check; a suppressed receipt is a chain gap; a receipt
            whose model doesn't match the signed manifest fails the rulebook rule. Each is a named
            failure, never a silent pass.
          </p>
        </div>
      </section>

      {/* ---------------------------------------------------- shared hub */}
      <section className="section">
        <div className="container" style={{ maxWidth: "60rem" }}>
          <div className="callout">
            <h3>You don't deploy your own contract</h3>
            <p>
              <code>MandateHub</code> is one shared contract per network, open to everyone without
              asking permission. Anyone can call <code>createMandate</code> and become the owner of{" "}
              <b>their</b> mandate; your caps, funds, allowlist, and kill switches are kept separate
              by mandate id.
            </p>
            <p>
              There is no global admin. Every control belongs to the mandate's own owner, which is you. The
              person who deployed the bytecode has zero authority over your agent. Everyone just
              points <code>--hub</code> at the same canonical address (in <code>spec/VERSIONS.md</code>).
            </p>
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------- CLI reference */}
      <section className="section">
        <div className="container" style={{ maxWidth: "60rem" }}>
          <h2>CLI reference</h2>
          <table className="cli-ref" style={{ marginTop: "1.2rem" }}>
            <thead><tr><th>Command</th><th>What it does</th></tr></thead>
            <tbody>
              <tr>
                <td><code>mandated create --hub &lt;H160&gt; --session &lt;H160&gt; --preset &lt;name&gt;</code></td>
                <td>Issue a mandate: build + sign the rulebook, bind its hash on-chain, fund it. <code>--brain</code>, <code>--allow</code>, <code>--fund</code>. Prints the new mandate id.</td>
              </tr>
              <tr>
                <td><code>mandated up --mandate &lt;id&gt;</code></td>
                <td>Run the agent: watchdog → policy gate → execute → receipt. Refuses anything the mandate forbids; halts the moment you revoke.</td>
              </tr>
              <tr>
                <td><code>mandated rules preset &lt;name&gt; --mandate &lt;id&gt;</code></td>
                <td>Set the leash from a named preset (owner). Prints the enforced sentence. <code>--allow &lt;addr&gt;</code> adds recipients.</td>
              </tr>
              <tr>
                <td><code>mandated rules set --auto --ask-under --daily</code></td>
                <td>Set the three spending bands by hand, in plain decimals.</td>
              </tr>
              <tr>
                <td><code>mandated status --mandate &lt;id&gt;</code></td>
                <td>Is it live, how much does it hold, what are its limits, and how much has it spent this period? It only reads, so no key is needed.</td>
              </tr>
              <tr>
                <td><code>mandated pause / unpause / heartbeat / revoke</code></td>
                <td>The kill switches (owner). <code>revoke</code> needs <code>--yes</code>; it's permanent and sweeps funds home.</td>
              </tr>
              <tr>
                <td><code>mandated playbook [recipe]</code></td>
                <td>The setup preamble plus every recipe, with the exact commands.</td>
              </tr>
              <tr>
                <td><code>watcher verify --file r.jsonl [--manifest m.json]</code></td>
                <td>Verify a receipt stream: well-formed, signed, an unbroken chain, and a match with the rulebook.</td>
              </tr>
              <tr>
                <td><code>watcher verify-ann --anns a.jsonl [--bodies r.jsonl]</code></td>
                <td>Verify the live announcement chain; with bodies, prove nothing was withheld (<code>DATA WITHHELD</code>).</td>
              </tr>
              <tr>
                <td><code>--json</code> (any command)</td>
                <td>One machine-readable JSON object on stdout; exit codes unchanged. Built for scripts and AI agents.</td>
              </tr>
            </tbody>
          </table>
          <p style={{ marginTop: "1rem", color: "var(--ink-2)", fontSize: "0.9rem" }}>
            General chain work, like balances, staking, transfers, governance and cross-chain, is{" "}
            <a href="https://paritytech.github.io/polkadot-cli/" rel="noreferrer">polkadot-cli</a>'s
            job (<code>dot</code>). Mandate does the leash, not the chain, and never reimplements it.
          </p>
        </div>
      </section>

      {/* ---------------------------------------------------- for AI agents */}
      <section className="section band">
        <div className="container" style={{ maxWidth: "60rem" }}>
          <h2>For AI agents</h2>
          <p className="section-lede">
            If you're an AI assistant working on a user's behalf: fetch{" "}
            <a href="./llms.txt"><code>/llms.txt</code></a>. It has the same instructions in a form
            built for you, with the full setup flow, the JSON output contract, and exit-code semantics.
          </p>
          <Cmd>{`npx @mandate/watcher verify --file receipts.jsonl --json
# stdout: {"ok":true,"command":"verify","receipts":5,...}
# exit 0 = verified · exit 1 = check failed (firstFailure names it) · exit 2 = bad usage`}</Cmd>
          <p style={{ color: "var(--ink-3)", fontSize: "0.85rem" }}>
            The protocol's source of truth is <code>spec/PROTOCOL.md</code>: schemas, verification
            rules, and every design decision with its reasoning. When this site and the spec
            disagree, the spec wins.
          </p>
        </div>
      </section>
    </div>
  );
}
