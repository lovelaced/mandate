/**
 * Docs (#/docs): get started in minutes, the CLI reference, and an
 * agent-first section — the same instructions, written to be read by an
 * AI assistant driving the tools. /llms.txt ships in the site root.
 */

function Cmd({ children }: { children: string }) {
  return (
    <pre className="cmdblock"><code>{children}</code></pre>
  );
}

export function DocsPage() {
  return (
    <div className="container page" style={{ maxWidth: "52rem" }}>
      <h1>Get started</h1>
      <p className="lede">
        Three paths, shortest first: check up on an agent (one minute, nothing to trust),
        run the daemon, or build against the protocol. Every claim here comes with the command
        that proves it.
      </p>

      <section className="docsec">
        <h2>1 · Audit an agent — one minute, zero trust</h2>
        <p>
          The watcher re-runs every check on your own computer. It has no network access, no
          telemetry, and no configuration. If this website lied to you, the watcher would say so.
        </p>
        <Cmd>{`# self-test: prove this build implements the protocol correctly
npx @mandate/watcher vectors

# verify a downloaded record end to end
npx @mandate/watcher verify --file receipts.jsonl --manifest manifest.json`}</Cmd>
        <p>
          Exit code <code>0</code> means everything verifies; <code>1</code> means a check failed
          and the first failure is named. That's the whole contract.
        </p>
      </section>

      <section className="docsec">
        <h2>2 · Set the leash in one word</h2>
        <p>
          The hardest part — deciding the rules — is a single command. Each preset prints the
          exact sentence it just made true, and the chain enforces exactly that.
        </p>
        <Cmd>{`mandated rules list                      # see every preset in plain words
mandated rules preset bill-pay --mandate 1 --allow <recipient>
mandated rules set --mandate 1 --auto 0.5 --ask-under 20 --daily 25`}</Cmd>
        <p>
          Presets cover the common cases: <code>pocket-money</code>, <code>dca</code>,{" "}
          <code>bill-pay</code>, <code>task-worker</code>, <code>sentinel</code>. Then run it:
        </p>
        <Cmd>{`mandated up --mandate 1 --target <recipient> --value 4000000000`}</Cmd>
        <p>
          Your Claude or OpenAI key goes in an environment variable on the machine that runs the
          agent — never on any chain, in any receipt, or in any log:
        </p>
        <Cmd>{`export MANDATE_ANTHROPIC_KEY=sk-ant-...   # or
export MANDATE_OPENAI_KEY=sk-...
export MANDATE_OPENAI_BASE_URL=https://api.openai.com/v1  # or your own server`}</Cmd>
      </section>

      <section className="docsec">
        <h2>3 · What people actually do with it</h2>
        <p>
          <code>mandated playbook</code> lists ready recipes with the commands to run them — both
          crypto (scheduled buys, allowances, earning from escrowed tasks) and everyday (notarize a
          document, run a dead-man's-switch status page, watch a shared wallet). General chain work
          — balances, staking, transfers, governance, cross-chain — is the job of{" "}
          <a href="https://github.com/paritytech/polkadot-sdk" rel="noreferrer"><code>polkadot-cli</code></a>{" "}
          (<code>dot</code>); Mandate does the leash, not the chain.
        </p>
        <Cmd>{`mandated playbook           # all recipes
mandated playbook dca       # one recipe, with its commands`}</Cmd>
      </section>

      <section className="docsec">
        <h2>4 · CLI reference</h2>
        <table className="cli-ref">
          <thead>
            <tr><th>Command</th><th>What it does</th></tr>
          </thead>
          <tbody>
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
              <td>Is it alive, and what may it do right now?</td>
            </tr>
            <tr>
              <td><code>mandated pause / unpause / heartbeat / revoke</code></td>
              <td>The kill switches (owner). <code>revoke</code> needs <code>--yes</code>; it's permanent and sweeps funds home.</td>
            </tr>
            <tr>
              <td><code>mandated playbook [recipe]</code></td>
              <td>Common things people run agents for, with the exact commands.</td>
            </tr>
            <tr>
              <td><code>watcher verify --file r.jsonl [--manifest m.json]</code></td>
              <td>Verify a receipt stream: well-formed, signed, unbroken chain — plus rulebook match with the manifest.</td>
            </tr>
            <tr>
              <td><code>watcher verify-ann --anns a.jsonl [--bodies r.jsonl]</code></td>
              <td>Verify the live announcement chain; with bodies, prove nothing was withheld (<code>DATA WITHHELD</code>).</td>
            </tr>
            <tr>
              <td><code>watcher vectors</code></td>
              <td>Run the protocol's golden test vectors (self-test).</td>
            </tr>
            <tr>
              <td><code>--json</code> (any command)</td>
              <td>One machine-readable JSON object on stdout; exit codes unchanged. Built for scripts and AI agents.</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="docsec">
        <h2>5 · For AI agents</h2>
        <p>
          If you're an AI assistant working on a user's behalf: fetch{" "}
          <a href="./llms.txt"><code>/llms.txt</code></a> — the same instructions in a form built
          for you, including the JSON output contract and exit-code semantics. The short version:
        </p>
        <Cmd>{`npx @mandate/watcher verify --file receipts.jsonl --json
# stdout: {"ok":true,"command":"verify","receipts":5,...}
# exit 0 = verified · exit 1 = check failed (firstFailure names it) · exit 2 = bad usage`}</Cmd>
        <p>
          Everything is offline and deterministic: same input, same verdict, no keys or accounts
          required to verify.
        </p>
      </section>

      <section className="docsec">
        <h2>Deeper</h2>
        <p>
          The protocol's source of truth is <code>spec/PROTOCOL.md</code> in the repository —
          schemas, verification rules, and the design decisions with their reasoning. When this
          site and the spec disagree, the spec wins.
        </p>
      </section>
    </div>
  );
}
