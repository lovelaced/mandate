/**
 * The playbook: what people actually do with a mandated agent. Each recipe
 * names the rules preset that fits, the exact commands, and its status.
 * General chain work (balances, staking, governance, XCM) is polkadot-cli's
 * job — `dot` does chains, `mandated` does leashes. We never duplicate it.
 *
 * Every recipe is end-to-end: the one-time chain prep (with `dot`) is the
 * same for all of them (PREAMBLE), then each recipe's own `create` + run.
 */

export interface Recipe {
  id: string;
  title: string;
  kind: "money" | "everyday";
  what: string;
  preset: string;
  /** the recipe-specific create + run, assuming PREAMBLE already done */
  commands: string[];
  status: "runnable" | "needs-approvals" | "planned";
}

/** The chain-side setup every recipe shares. `dot` (polkadot-cli) does all of
 *  it; `mandated create` is the only mandate-specific step. Run once. */
export const PREAMBLE: string[] = [
  "# 0. one-time: teach `dot` about Paseo Next v2 (skip if already added)",
  "dot chain add paseo-asset-hub-next --rpc wss://paseo-asset-hub-next-rpc.polkadot.io",
  "",
  "# 1. two keys: owner (cold, holds authority) + session (hot, lives on the daemon box)",
  "dot account create owner       # writes a mnemonic — back it up",
  "dot account create session",
  "SESSION_H160=$(dot account inspect session --json | jq -r .h160)   # the mandate binds THIS",
  "",
  "# 2. fund from the faucet (https://faucet.polkadot.io, pick Paseo → Asset Hub Next),",
  "#    then give the session key a little gas and map it into pallet-revive:",
  "dot paseo-asset-hub-next.tx.Balances.transfer_keep_alive session 20000000000 --from owner",
  "dot paseo-asset-hub-next.tx.Revive.map_account --from session",
  "",
  "# 3. bring a brain (env only — never in a file, chain, or receipt), and tell",
  "#    `mandated` who owns the mandate (owner mnemonic from step 1, or //Alice on local)",
  "export MANDATE_ANTHROPIC_KEY=sk-ant-...          # or MANDATE_OPENAI_KEY (+ _BASE_URL), or local",
  "export MANDATE_OWNER_SURI=\"<owner mnemonic from step 1>\"",
  "export MANDATE_SESSION_SURI=\"<session mnemonic from step 1>\"   # the daemon signs execute with this",
];

export const RECIPES: Recipe[] = [
  {
    id: "dca",
    title: "Buy a little crypto on a schedule",
    kind: "money",
    what: "A fixed small purchase on an interval. The agent physically cannot buy more than the weekly ceiling, and cannot pay anyone but the venue you allowlisted.",
    preset: "dca",
    commands: [
      "mandated create --hub <HUB> --session $SESSION_H160 --preset dca --allow <venue> --fund 500000000000",
      "mandated up     --hub <HUB> --mandate <id> --target <venue> --value 10000000000 --interval 86400000",
    ],
    status: "runnable",
  },
  {
    id: "allowance",
    title: "Send a weekly allowance / payroll",
    kind: "money",
    what: "Same payment, same person, every week — with a receipt for each one that both sides can keep forever.",
    preset: "bill-pay",
    commands: [
      "mandated create --hub <HUB> --session $SESSION_H160 --preset bill-pay --allow <recipient> --fund 1000000000000",
      "mandated up     --hub <HUB> --mandate <id> --target <recipient> --value 200000000000 --interval 604800000",
    ],
    status: "runnable",
  },
  {
    id: "bills",
    title: "Pay the bills, ask about the big ones",
    kind: "money",
    what: "Small recurring charges go through on their own; anything over your threshold waits until you approve it, on your phone (link it with `mandated phone invite`) or with `mandated approve`. An approval covers one numbered request, so it can't be reused for a different amount.",
    preset: "bill-pay",
    commands: [
      "mandated create --hub <HUB> --session $SESSION_H160 --preset bill-pay --allow <biller1> --allow <biller2> --fund 1000000000000",
      "mandated up     --hub <HUB> --mandate <id> --target <biller1> --value <planck>",
    ],
    status: "runnable",
  },
  {
    id: "task-worker",
    title: "Earn money doing tasks for strangers",
    kind: "money",
    what: "The agent claims escrowed jobs, does the work, and gets paid against a specific receipt in its record — the payment is checkable against the work forever.",
    preset: "task-worker",
    commands: [
      "mandated create --hub <HUB> --session $SESSION_H160 --preset task-worker --fund 100000000000",
      "# escrow claim/submit lands with the commerce milestone (TaskEscrow already deployed)",
    ],
    status: "planned",
  },
  {
    id: "notary",
    title: "Notarize anything (no crypto knowledge needed)",
    kind: "everyday",
    what: "The agent files a fingerprint of any document into its receipt chain: proof the file existed, unchanged, at that moment — checkable by anyone you send it to.",
    preset: "pocket-money",
    commands: [
      "mandated create --hub <HUB> --session $SESSION_H160 --preset pocket-money",
      "mandated note   --mandate <id> --file ./contract.pdf",
      "# verify later: npx @mandate/watcher verify --file record/receipts.jsonl",
    ],
    status: "planned",
  },
  {
    id: "status-page",
    title: "Run a public heartbeat / status page",
    kind: "everyday",
    what: "The agent checks in on a schedule; its public page shows alive/quiet at a glance. If the machine dies, the silence is visible — a dead-man's status page with no server.",
    preset: "sentinel",
    commands: [
      "mandated create --hub <HUB> --session $SESSION_H160 --preset sentinel",
      "mandated up     --hub <HUB> --mandate <id> --max-actions 0",
    ],
    status: "runnable",
  },
  {
    id: "sentinel",
    title: "Watch a shared wallet and report",
    kind: "everyday",
    what: "Read-mostly: the agent watches balances and posts signed observations to its record. It can act on what it sees only inside the leash — and pauses itself if you stop checking in.",
    preset: "sentinel",
    commands: [
      "mandated create --hub <HUB> --session $SESSION_H160 --preset sentinel",
      "# read balances with `dot`:  dot paseo-asset-hub-next.query.System.Account <addr>",
    ],
    status: "planned",
  },
];

export function renderRecipe(r: Recipe): string {
  const badge = r.status === "runnable" ? "" : r.status === "needs-approvals" ? "  [needs the approvals flow — M3]" : "  [planned]";
  return [
    `${r.id} — ${r.title}${badge}`,
    `  ${r.what}`,
    `  rules: ${r.preset}`,
    ...r.commands.map((c) => (c.startsWith("#") ? `  ${c}` : `  $ ${c}`)),
  ].join("\n");
}

export function renderPreamble(): string {
  return ["Set up once (chain-side — `dot` does this), then any recipe below:", "", ...PREAMBLE.map((c) => (c === "" || c.startsWith("#") ? `  ${c}` : `  $ ${c}`))].join("\n");
}
