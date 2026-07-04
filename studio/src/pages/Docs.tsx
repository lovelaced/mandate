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
      <span className="eyebrow">Documentation</span>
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
        <h2>2 · Run an agent</h2>
        <p>
          The wizard on this site walks you through it — <a href="#/create">pick a job, choose a
          brain, set the leash</a> — and ends with one command:
        </p>
        <Cmd>{`npx mandated up --mandate <id>   # pairs with your phone via QR`}</Cmd>
        <p>
          Your Claude or OpenAI key goes in an environment variable on the machine that runs the
          daemon — never on any chain, in any receipt, or in any log:
        </p>
        <Cmd>{`export MANDATE_ANTHROPIC_KEY=sk-ant-...   # or
export MANDATE_OPENAI_KEY=sk-...
export MANDATE_OPENAI_BASE_URL=https://api.openai.com/v1  # or your own server`}</Cmd>
      </section>

      <section className="docsec">
        <h2>3 · CLI reference</h2>
        <table className="cli-ref">
          <thead>
            <tr><th>Command</th><th>What it does</th></tr>
          </thead>
          <tbody>
            <tr>
              <td><code>watcher verify --file r.jsonl [--manifest m.json]</code></td>
              <td>Verify a receipt stream: well-formed, signed, unbroken chain — plus rulebook match when the manifest is supplied.</td>
            </tr>
            <tr>
              <td><code>watcher verify-ann --anns a.jsonl [--bodies r.jsonl]</code></td>
              <td>Verify the live announcement chain; with bodies, prove nothing was withheld — a missing body is named <code>DATA WITHHELD</code>.</td>
            </tr>
            <tr>
              <td><code>watcher vectors</code></td>
              <td>Run the protocol's golden test vectors (self-test).</td>
            </tr>
            <tr>
              <td><code>--json</code> (any command)</td>
              <td>One machine-readable JSON object on stdout; exit codes unchanged. Built for scripts and AI agents.</td>
            </tr>
            <tr>
              <td><code>mandated up --mandate &lt;id&gt;</code></td>
              <td>Start the agent daemon: QR-pair with your phone, load the rulebook, begin the receipt stream.</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="docsec">
        <h2>4 · For AI agents</h2>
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
