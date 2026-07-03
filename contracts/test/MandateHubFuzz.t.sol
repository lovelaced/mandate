// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MandateHub} from "../src/MandateHub.sol";

/// Invariant-style fuzz: across arbitrary execute() sequences and time skips,
/// per-epoch spend never exceeds capPerEpoch and mandate balance never goes
/// negative (i.e. the leash physically bounds outflow).
contract MandateHubFuzzTest is Test {
    MandateHub hub;
    address owner = makeAddr("owner");
    address sessionKey = makeAddr("sessionKey");
    address sink = makeAddr("sink");

    uint128 constant CAP_EPOCH = 10 ether;
    uint128 constant CAP_AUTO = 1 ether;
    uint64 constant EPOCH_LEN = 1 days;
    uint64 id;

    function setUp() public {
        hub = new MandateHub();
        vm.deal(owner, 1000 ether);
        vm.prank(owner);
        id = hub.createMandate{value: 500 ether}(
            address(0), sessionKey, bytes32(0), "", uint64(block.timestamp + 3650 days),
            0, EPOCH_LEN, CAP_EPOCH, CAP_AUTO, CAP_EPOCH, false
        );
        vm.prank(owner);
        hub.setAllowlist(id, sink, true);
    }

    function testFuzz_epochSpendNeverExceedsCap(uint128[16] calldata values, uint32[16] calldata skips) public {
        uint256 epochStartAt = block.timestamp;
        uint256 spentThisWindow = 0;

        for (uint256 i = 0; i < 16; i++) {
            uint128 value = uint128(bound(values[i], 0, 2 ether));
            vm.warp(block.timestamp + bound(skips[i], 0, 12 hours));

            // mirror the contract's rollover bookkeeping for the assertion
            if (block.timestamp >= epochStartAt + EPOCH_LEN) {
                uint256 elapsed = (block.timestamp - epochStartAt) / EPOCH_LEN;
                epochStartAt += elapsed * EPOCH_LEN;
                spentThisWindow = 0;
            }

            vm.prank(sessionKey);
            try hub.execute(id, sink, value, "") {
                spentThisWindow += value;
            } catch {
                // any revert is fine — the invariant is about what succeeds
            }
            assertLe(spentThisWindow, CAP_EPOCH, "epoch spend exceeded cap");
        }
    }
}
