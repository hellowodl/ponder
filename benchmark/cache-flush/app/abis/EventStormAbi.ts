export const EventStormAbi = [
  {
    type: "event",
    name: "DemoEvent",
    inputs: [
      { name: "id", type: "uint256", indexed: true },
      { name: "sender", type: "address", indexed: true },
      { name: "payload", type: "bytes32", indexed: false },
      { name: "value", type: "uint256", indexed: false },
    ],
    anonymous: false,
  },
] as const;
