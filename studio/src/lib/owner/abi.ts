/** The part of MandateHub the owner's phone uses (viem entry format). */
export const OWNER_ABI = [
  { type: "function", name: "isLive", inputs: [{ name: "id", type: "uint64" }], outputs: [{ type: "bool" }], stateMutability: "view" },
  {
    type: "function",
    name: "mandates",
    inputs: [{ name: "id", type: "uint64" }],
    outputs: [
      { name: "owner", type: "address" }, { name: "guardian", type: "address" }, { name: "sessionKey", type: "address" },
      { name: "manifestHash", type: "bytes32" }, { name: "manifestCid", type: "string" }, { name: "expiry", type: "uint64" },
      { name: "heartbeatEvery", type: "uint64" }, { name: "lastHeartbeat", type: "uint64" }, { name: "epochLen", type: "uint64" },
      { name: "capPerEpoch", type: "uint128" }, { name: "autoCapPerAction", type: "uint128" }, { name: "approvalCapPerAction", type: "uint128" },
      { name: "approveUnknownTargets", type: "bool" }, { name: "spentThisEpoch", type: "uint128" }, { name: "epochStart", type: "uint64" },
      { name: "paused", type: "bool" }, { name: "revoked", type: "bool" }, { name: "operatorBond", type: "uint128" },
    ],
    stateMutability: "view",
  },
  { type: "function", name: "isRevoked", inputs: [{ name: "id", type: "uint64" }], outputs: [{ type: "bool" }], stateMutability: "view" },
  { type: "function", name: "isPhone", inputs: [{ name: "id", type: "uint64" }, { name: "phone", type: "address" }], outputs: [{ type: "bool" }], stateMutability: "view" },
  {
    type: "function",
    name: "approvalRequestOf",
    inputs: [{ name: "id", type: "uint64" }],
    outputs: [
      { name: "number", type: "uint64" }, { name: "target", type: "address" }, { name: "value", type: "uint128" },
      { name: "dataHash", type: "bytes32" }, { name: "deadline", type: "uint64" }, { name: "state", type: "uint8" },
      { name: "hash", type: "bytes32" }, { name: "payBy", type: "uint64" },
    ],
    stateMutability: "view",
  },
  { type: "function", name: "phoneInviteDigest", inputs: [{ name: "id", type: "uint64" }, { name: "phone", type: "address" }], outputs: [{ type: "bytes32" }], stateMutability: "view" },
  { type: "function", name: "acceptPhone", inputs: [{ name: "id", type: "uint64" }, { name: "sig", type: "bytes" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "approveRequest", inputs: [{ name: "id", type: "uint64" }, { name: "number", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "declineRequest", inputs: [{ name: "id", type: "uint64" }, { name: "number", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "pause", inputs: [{ name: "id", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "revoke", inputs: [{ name: "id", type: "uint64" }], outputs: [], stateMutability: "nonpayable" },
] as const;
