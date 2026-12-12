# Pointillé Press: an agent that buys prints

This branch adds a print shop the agent can buy from. [Pointillé Press](https://jet.tf/pointille/press/) is a contract on the Paseo test network and a page that prints each order live. You ask your agent for a print in plain words. It designs the print (palette, gradient, shapes, dot grid) and pays for it through your mandate. A card or a print costs no more than the pocket-money limit of 0.50 PAS, so the agent pays on its own. A poster or a mural costs more, so it waits for you to approve on your phone.

Everything runs on your side: your mandate, your test PAS, your phone, and your own Claude Code login or Anthropic API key. Nothing here is shared or hosted.

| Size | Price | With the `pocket-money` preset |
|---|---|---|
| Card, 3.5 × 2 in | 0.25 PAS | paid on its own |
| Print, A4 | 0.50 PAS | paid on its own |
| Poster, A2 | 2.00 PAS | needs your approval |
| Mural, 24 × 36 in | 4.00 PAS | needs your approval |

The shop is at `0xab922944ef79094ae4638f3937dcadf620d71839` on Paseo Asset Hub Next, and Mandate's contract is at `0xd997cf28c337d5fe88cd73c0ad5af3b2632012d3`. Prices are test PAS; nothing real is bought or printed.

## Run it

You need an owner key and a session key with test PAS on Asset Hub Next ([guide 1.2 and 1.3](GUIDE.md#12-two-keys-cold-owner-hot-session) show how), Claude Code logged in or an API key ([guide 1.4](GUIDE.md#14-bring-a-brain)), and, to approve from your phone, the nightly Polkadot app for Android.

```bash
npm ci && npm run build    # then use node daemon/dist/src/index.js as mandated
export MANDATE_OWNER_SURI=<your owner key> MANDATE_SESSION_SURI=<your session key>
NET="--hub 0xd997cf28c337d5fe88cd73c0ad5af3b2632012d3 --ws wss://paseo-asset-hub-next-rpc.polkadot.io"
PRESS=0xab922944ef79094ae4638f3937dcadf620d71839

# a mandate that may pay only the shop, with 5 PAS in it
mandated create $NET --session <session key H160> --preset pocket-money \
  --brain anthropic --model-id claude-opus-5-5 --fund 5 --allow $PRESS --record ./press-record

# link your phone, so posters and murals can ask you (open the link on the phone)
mandated phone invite $NET --mandate <id>

# talk to it in this terminal
mandated chat $NET --mandate <id> --manifest ./press-record/manifest.json \
  --record ./press-record --wal ./press-private --brain claude-code --shop $PRESS
```

Ask for something like "a small print for my desk, something warm, like late afternoon light", then "now a big poster for the hallway, deep blue and green, with big soft dots". Watch your orders print at [jet.tf/pointille/press/?mandate=&lt;id&gt;](https://jet.tf/pointille/press/). With `?mandate=` the page also shows a blank sheet waiting while your phone decides.

To chat from the Polkadot app instead of the terminal, register a [polkadot-chat-agents](https://github.com/shawntabrizi/polkadot-chat-agents) bot and add `--via contact --bot <name> --pca <checkout>` to `mandated chat`, as in the [README](../README.md#talk-to-your-agent). On Paseo the bot needs the fixes in [polkadot-chat-agents#21](https://github.com/shawntabrizi/polkadot-chat-agents/pull/21) until they're merged.

## What the agent can and can't do here

- It has two shop tools: `shop_catalog` (sizes, prices, which ones need you) and `order_print` (the design and the size). The order goes through the mandate like any payment, with the design as its call data, so the receipt commits to exactly what was ordered.
- It can only pay addresses the mandate allows, so with `--allow $PRESS` it can only buy prints.
- The press prints exactly the recipe that was paid for. Anyone can re-render a print from the order stored on the contract.
- A poster or mural waits for your answer on the phone. Decline it, or let it run out, and nothing is paid or printed.

## Where things live

- The agent side: `daemon/src/planner/shop.ts` (the recipe format and the order call), the shop tools in `daemon/src/planner/tools.ts`, and `--shop` in `daemon/src/chat.ts`.
- The shop contract and the press page: [lovelaced/pointille](https://github.com/lovelaced/pointille), under `press/`.
