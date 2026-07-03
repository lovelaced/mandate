// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MandateHub} from "../src/MandateHub.sol";
import {TaskEscrow} from "../src/TaskEscrow.sol";

contract TaskEscrowTest is Test {
    MandateHub hub;
    TaskEscrow escrow;

    address ownerB = makeAddr("ownerB"); // worker agent's owner
    address sessionB = makeAddr("sessionB"); // worker agent's session key
    address poster = makeAddr("posterA"); // agent A's side, posts the task
    address arbiter = makeAddr("arbiter");

    uint64 mandateId;
    bytes32 constant SPEC_HASH = keccak256("task spec");

    function setUp() public {
        hub = new MandateHub();
        escrow = new TaskEscrow(hub, arbiter);
        vm.deal(poster, 100 ether);
        vm.deal(ownerB, 100 ether);
        vm.deal(sessionB, 10 ether);

        vm.prank(ownerB);
        mandateId = hub.createMandate{value: 5 ether}(
            address(0),
            sessionB,
            bytes32(uint256(1)),
            "cid",
            uint64(block.timestamp + 30 days),
            0,
            1 days,
            25 ether,
            0.5 ether,
            20 ether,
            false
        );
    }

    function _post(uint64 window) internal returns (uint64 taskId) {
        vm.prank(poster);
        taskId = escrow.createTask{value: 3 ether}(SPEC_HASH, "specCid", uint64(block.timestamp + 7 days), window);
    }

    function test_fullFlow_postClaimSubmitRelease() public {
        uint64 taskId = _post(1 days);

        vm.prank(sessionB);
        escrow.claim(taskId, mandateId);

        vm.prank(sessionB);
        escrow.submit(taskId, 41, keccak256("receipt41"), "evidenceCid");

        vm.warp(block.timestamp + 1 days + 1);
        uint256 before = hub.balanceOf(mandateId);
        escrow.release(taskId); // anyone may trigger
        assertEq(hub.balanceOf(mandateId), before + 3 ether, "reward paid into mandate");
    }

    function test_claim_requiresLiveMandate() public {
        uint64 taskId = _post(1 days);
        vm.prank(ownerB);
        hub.pause(mandateId);
        vm.prank(sessionB);
        vm.expectRevert(TaskEscrow.MandateNotLive.selector);
        escrow.claim(taskId, mandateId);
    }

    function test_claim_strangerRejected() public {
        uint64 taskId = _post(1 days);
        vm.prank(poster);
        vm.expectRevert(TaskEscrow.NotClaimant.selector);
        escrow.claim(taskId, mandateId);
    }

    function test_claim_viaMandateHubExecute() public {
        uint64 taskId = _post(1 days);
        vm.prank(ownerB);
        hub.setAllowlist(mandateId, address(escrow), true);
        vm.prank(sessionB);
        hub.execute(mandateId, address(escrow), 0, abi.encodeCall(TaskEscrow.claim, (taskId, mandateId)));
        (,,,,,, uint64 boundMandate,,,,,,) = escrow.tasks(taskId);
        assertEq(boundMandate, mandateId);
    }

    function test_release_blockedWhileWindowOpen() public {
        uint64 taskId = _post(1 days);
        vm.prank(sessionB);
        escrow.claim(taskId, mandateId);
        vm.prank(sessionB);
        escrow.submit(taskId, 1, keccak256("r"), "");
        vm.expectRevert(TaskEscrow.WindowOpen.selector);
        escrow.release(taskId);
    }

    function test_submit_afterDeadlineRejected() public {
        uint64 taskId = _post(1 days);
        vm.prank(sessionB);
        escrow.claim(taskId, mandateId);
        vm.warp(block.timestamp + 8 days);
        vm.prank(sessionB);
        vm.expectRevert(TaskEscrow.DeadlinePassed.selector);
        escrow.submit(taskId, 1, keccak256("r"), "");
    }

    function _submitted() internal returns (uint64 taskId) {
        taskId = _post(1 days);
        vm.prank(sessionB);
        escrow.claim(taskId, mandateId);
        vm.prank(sessionB);
        escrow.submit(taskId, 41, keccak256("receipt41"), "ev");
    }

    function test_dispute_resolveForPoster() public {
        uint64 taskId = _submitted();
        vm.prank(poster);
        escrow.dispute{value: 1 ether}(taskId);
        uint256 posterBefore = poster.balance;
        vm.prank(arbiter);
        escrow.resolve(taskId, true); // worker at fault
        assertEq(poster.balance, posterBefore + 4 ether, "reward + bond back to poster");
    }

    function test_dispute_resolveForWorker() public {
        uint64 taskId = _submitted();
        vm.prank(poster);
        escrow.dispute{value: 1 ether}(taskId);
        uint256 before = hub.balanceOf(mandateId);
        vm.prank(arbiter);
        escrow.resolve(taskId, false);
        assertEq(hub.balanceOf(mandateId), before + 4 ether, "reward + forfeited bond into mandate");
    }

    function test_dispute_onlyPosterWithinWindow() public {
        uint64 taskId = _submitted();
        vm.prank(sessionB);
        vm.expectRevert(TaskEscrow.NotPoster.selector);
        escrow.dispute{value: 1 ether}(taskId);

        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(poster);
        vm.expectRevert(TaskEscrow.WindowClosed.selector);
        escrow.dispute{value: 1 ether}(taskId);
    }

    function test_resolve_onlyArbiter() public {
        uint64 taskId = _submitted();
        vm.prank(poster);
        escrow.dispute{value: 1 ether}(taskId);
        vm.prank(poster);
        vm.expectRevert(TaskEscrow.NotArbiter.selector);
        escrow.resolve(taskId, true);
    }
}
