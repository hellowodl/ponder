import { createConfig } from "ponder";

import { EventStormAbi } from "./abis/EventStormAbi";

export default createConfig({
  chains: {
    anvil: {
      id: 31_337,
      rpc: process.env.PONDER_RPC_URL_31337!,
    },
  },
  contracts: {
    EventStorm: {
      chain: "anvil",
      abi: EventStormAbi,
      address: process.env.PONDER_CONTRACT_ADDRESS as `0x${string}`,
      startBlock: 1,
      endBlock: Number(process.env.PONDER_END_BLOCK),
    },
  },
});
