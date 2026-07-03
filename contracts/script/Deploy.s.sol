// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {MandateHub} from "../src/MandateHub.sol";
import {TaskEscrow} from "../src/TaskEscrow.sol";

/// Deploys MandateHub then TaskEscrow against the Paseo Hub ETH-RPC endpoint.
///
///   forge script script/Deploy.s.sol --rpc-url $PASEO_HUB_ETH_RPC \
///     --private-key $MANDATE_DEPLOYER_KEY --broadcast
///
/// ARBITER defaults to the deployer (v1 owner-set arbiter; documented
/// centralization — see docs/THREAT_MODEL and spec/PROTOCOL.md §5).
contract Deploy is Script {
    function run() external {
        address arbiter = vm.envOr("MANDATE_ARBITER", msg.sender);
        vm.startBroadcast();
        MandateHub hub = new MandateHub();
        TaskEscrow escrow = new TaskEscrow(hub, arbiter);
        vm.stopBroadcast();
        console.log("MandateHub:", address(hub));
        console.log("TaskEscrow:", address(escrow));
        console.log("Arbiter:", arbiter);
    }
}
