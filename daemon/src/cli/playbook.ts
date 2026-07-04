/**
 * The playbook: what people actually do with a mandated agent. Each recipe
 * names the rules preset that fits, the exact commands, and its status.
 * General chain work (balances, staking, governance, XCM) is polkadot-cli's
 * job — `dot` does chains, `mandated` does leashes. We never duplicate it.
 */

export interface Recipe {
  id: string;
  title: string;
  kind: "money" | "everyday";
  what: string;
  preset: string;
  commands: string[];
  status: "runnable" | "needs-approvals" | "planned";
}

export const RECIPES: Recipe[] = [
  {
    id: "dca",
    title: "Buy a little crypto on a schedule",
    kind: "money",
    what: "A fixed small purchase on an interval. The agent physically cannot buy more than the weekly ceiling, and cannot pay anyone but the venue you allowlisted.",
    preset: "dca",
    commands: [
      "mandated rules preset dca --mandate 1 --allow <venue-address>",
      "mandated up --mandate 1 --target <venue-address> --value 10000000000 --interval 86400000",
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
      "mandated rules preset bill-pay --mandate 1 --allow <recipient>",
      "mandated up --mandate 1 --target <recipient> --value 200000000000 --interval 604800000",
    ],
    status: "runnable",
  },
  {
    id: "bills",
    title: "Pay the bills, ask about the big ones",
    kind: "money",
    what: "Small recurring charges go through silently; anything over your threshold buzzes your phone and waits. A captured approval can't be replayed for a different amount.",
    preset: "bill-pay",
    commands: ["mandated rules preset bill-pay --mandate 1 --allow <biller1> --allow <biller2>", "mandated up --mandate 1 …"],
    status: "needs-approvals",
  },
  {
    id: "task-worker",
    title: "Earn money doing tasks for strangers",
    kind: "money",
    what: "The agent claims escrowed jobs, does the work, and gets paid against a specific receipt in its record — the payment is checkable against the work forever.",
    preset: "task-worker",
    commands: ["mandated rules preset task-worker --mandate 1", "# escrow claim/submit lands with the commerce milestone"],
    status: "planned",
  },
  {
    id: "notary",
    title: "Notarize anything (no crypto knowledge needed)",
    kind: "everyday",
    what: "The agent files a fingerprint of any document into its receipt chain: proof the file existed, unchanged, at that moment — checkable by anyone you send it to.",
    preset: "pocket-money",
    commands: ["mandated note --mandate 1 --file ./contract.pdf", "# verify later: npx @mandate/watcher verify --file record/receipts.jsonl"],
    status: "planned",
  },
  {
    id: "status-page",
    title: "Run a public heartbeat / status page",
    kind: "everyday",
    what: "The agent checks in on a schedule; its public page shows alive/quiet at a glance. If the machine dies, the silence is visible — a dead-man's status page with no server.",
    preset: "sentinel",
    commands: ["mandated rules preset sentinel --mandate 1", "mandated up --mandate 1 --max-actions 0"],
    status: "runnable",
  },
  {
    id: "sentinel",
    title: "Watch a shared wallet and report",
    kind: "everyday",
    what: "Read-mostly: the agent watches balances and posts signed observations to its record. It can act on what it sees only inside the leash — and pauses itself if you stop checking in.",
    preset: "sentinel",
    commands: ["mandated rules preset sentinel --mandate 1", "# watch sources configured in the manifest; general chain queries: use `dot`"],
    status: "planned",
  },
];

export function renderRecipe(r: Recipe): string {
  const badge = r.status === "runnable" ? "" : r.status === "needs-approvals" ? "  [needs the approvals flow — M3]" : "  [planned]";
  return [
    `${r.id} — ${r.title}${badge}`,
    `  ${r.what}`,
    `  rules: ${r.preset}`,
    ...r.commands.map((c) => `  $ ${c}`),
  ].join("\n");
}
