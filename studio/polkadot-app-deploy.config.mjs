// What `polkadot-app-deploy` publishes for Mandate besides the page itself:
// the product's name, line and icon on mandateapp.paseo, and the chat worker
// on worker.mandateapp.paseo, which gives Mandate's page "Proceed in chat"
// and its room in the app's Chats. See ops/PUBLISH.md.
export default {
  domain: "mandateapp.paseo",
  displayName: "Mandate",
  description: "Approve, decline or stop your AI agent's payments from your phone.",
  icon: { path: "./public/icon.png", format: "png" },
  executables: [
    { kind: "app", path: "./dist", appVersion: [1, 1, 0] },
    {
      kind: "worker",
      path: "./dist-worker",
      appVersion: [1, 1, 0],
      entrypoint: "worker.js",
      includes: { chat: true, pocket: false },
    },
  ],
};
