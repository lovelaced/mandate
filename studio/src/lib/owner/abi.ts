/** The part of MandateHub the owner's phone uses (viem entry format). */
export const OWNER_ABI = [
  { type: "function", name: "isLive", inputs: [{ name: "id", type: "uint64" }], outputs: [{ type: "bool" }], stateMutability: "view" },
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
