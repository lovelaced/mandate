// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MandateHub} from "../src/MandateHub.sol";

contract Sink {
    uint256 public pokes;

    function poke() external payable {
        pokes++;
    }

    receive() external payable {}
}

contract MandateHubTest is Test {
    MandateHub hub;
    Sink sink;

    uint256 constant OWNER_PK = 0xA11CE;
    address owner;
    address guardian = address(0xBEEF);
    address sessionKey = address(0x5E55);
    address stranger = address(0xDEAD);

    uint64 constant EPOCH_LEN = 1 days;
    uint128 constant CAP_EPOCH = 25 ether;
    uint128 constant CAP_AUTO = 0.5 ether;
    uint128 constant CAP_APPROVAL = 20 ether;

    uint64 id;

    function setUp() public {
        owner = vm.addr(OWNER_PK);
        vm.deal(owner, 1000 ether);
        vm.deal(sessionKey, 1 ether); // gas dust only
        vm.deal(stranger, 100 ether);

        hub = new MandateHub();
        sink = new Sink();

        vm.prank(owner);
        id = hub.createMandate{value: 100 ether}(
            guardian,
            sessionKey,
            keccak256("manifest"),
            "bafy-manifest",
            uint64(block.timestamp + 30 days),
            7 days, // heartbeatEvery
            EPOCH_LEN,
            CAP_EPOCH,
            CAP_AUTO,
            CAP_APPROVAL,
            true // approveUnknownTargets
        );
        vm.prank(owner);
        hub.setAllowlist(id, address(sink), true);
    }

    // ------------------------------------------------------------ helpers

    function _signApproval(
        uint64 mandateId,
        address target,
        uint128 value,
        bytes memory data,
        uint64 nonce,
        uint64 deadline
    ) internal view returns (bytes memory sig, bytes32 intentHash) {
        intentHash = keccak256(
            abi.encode(mandateId, target, value, keccak256(data), nonce, deadline, address(hub), block.chainid)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", intentHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_PK, digest);
        sig = abi.encodePacked(r, s, v);
    }

    function _approve(address target, uint128 value, bytes memory data, uint64 nonce) internal returns (bytes memory) {
        (bytes memory sig,) = _signApproval(id, target, value, data, nonce, uint64(block.timestamp + 10 minutes));
        vm.prank(sessionKey);
        return hub.executeWithApproval(id, target, value, data, nonce, uint64(block.timestamp + 10 minutes), sig);
    }

    // ------------------------------------------------------- band routing

    function test_autoBand_executes() public {
        vm.prank(sessionKey);
        hub.execute(id, address(sink), 0.4 ether, abi.encodeCall(Sink.poke, ()));
        assertEq(sink.pokes(), 1);
        assertEq(address(sink).balance, 0.4 ether);
    }

    function test_autoBand_rejectsAboveAutoCap() public {
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.ForbiddenBand.selector);
        hub.execute(id, address(sink), 0.6 ether, "");
    }

    function test_autoBand_rejectsOffAllowlist() public {
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.NotAllowlisted.selector);
        hub.execute(id, stranger, 0.1 ether, "");
    }

    function test_onlySessionKeyExecutes() public {
        vm.prank(stranger);
        vm.expectRevert(MandateHub.NotSessionKey.selector);
        hub.execute(id, address(sink), 0.1 ether, "");
    }

    function test_approvalBand_happyPath() public {
        _approve(address(sink), 12 ether, "", 1);
        assertEq(address(sink).balance, 12 ether);
        (,, uint8 band) = _band(address(sink), 12 ether);
        band; // silence
    }

    function test_approvalBand_reachesUnknownTargetWhenAllowed() public {
        _approve(stranger, 5 ether, "", 1);
    }

    function test_approvalBand_rejectsUnknownTargetWhenDisallowed() public {
        vm.prank(owner);
        hub.setCaps(id, CAP_EPOCH, CAP_AUTO, CAP_APPROVAL, false, EPOCH_LEN);
        (bytes memory sig,) = _signApproval(id, stranger, 5 ether, "", 1, uint64(block.timestamp + 600));
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.NotAllowlisted.selector);
        hub.executeWithApproval(id, stranger, 5 ether, "", 1, uint64(block.timestamp + 600), sig);
    }

    function test_approvalBand_rejectsBadSignature() public {
        (bytes memory sig,) = _signApproval(id, address(sink), 5 ether, "", 1, uint64(block.timestamp + 600));
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.BadOwnerSignature.selector);
        // tampered value: sig no longer matches intent
        hub.executeWithApproval(id, address(sink), 6 ether, "", 1, uint64(block.timestamp + 600), sig);
    }

    function test_approvalBand_nonceReplayRejected() public {
        uint64 deadline = uint64(block.timestamp + 600);
        (bytes memory sig,) = _signApproval(id, address(sink), 1 ether, "", 7, deadline);
        vm.prank(sessionKey);
        hub.executeWithApproval(id, address(sink), 1 ether, "", 7, deadline, sig);
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.NonceUsed.selector);
        hub.executeWithApproval(id, address(sink), 1 ether, "", 7, deadline, sig);
    }

    function test_approvalBand_deadlineExpired() public {
        uint64 deadline = uint64(block.timestamp + 600);
        (bytes memory sig,) = _signApproval(id, address(sink), 1 ether, "", 1, deadline);
        vm.warp(deadline + 1);
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.ApprovalExpired.selector);
        hub.executeWithApproval(id, address(sink), 1 ether, "", 1, deadline, sig);
    }

    function test_forbiddenBand_noPathEvenWithSignature() public {
        uint128 tooMuch = CAP_APPROVAL + 1;
        uint64 deadline = uint64(block.timestamp + 600);
        (bytes memory sig,) = _signApproval(id, address(sink), tooMuch, "", 1, deadline);
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.ForbiddenBand.selector);
        hub.executeWithApproval(id, address(sink), tooMuch, "", 1, deadline, sig);
    }

    function _band(address target, uint128 value) internal view returns (string memory reason, uint128, uint8 band) {
        (band, reason) = hub.canExecute(id, target, value);
        return (reason, 0, band);
    }

    function test_canExecute_mirrorsBands() public {
        (uint8 band,) = hub.canExecute(id, address(sink), 0.4 ether);
        assertEq(band, hub.BAND_AUTONOMOUS());
        (band,) = hub.canExecute(id, address(sink), 5 ether);
        assertEq(band, hub.BAND_APPROVAL());
        (band,) = hub.canExecute(id, address(sink), 21 ether);
        assertEq(band, hub.BAND_FORBIDDEN());
        (band,) = hub.canExecute(id, stranger, 0.1 ether); // unknown target, approveUnknownTargets=true
        assertEq(band, hub.BAND_APPROVAL());
    }

    // ----------------------------------------------------- caps and epochs

    function test_epochCapExhaustion() public {
        // 20 (approval) + 4.6 spends = 24.6; next 0.5 would exceed 25
        _approve(address(sink), 20 ether, "", 1);
        for (uint256 i = 0; i < 9; i++) {
            vm.prank(sessionKey);
            hub.execute(id, address(sink), 0.5 ether, "");
        }
        // spent 24.5; 0.5 exactly reaches cap
        vm.prank(sessionKey);
        hub.execute(id, address(sink), 0.5 ether, "");
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.EpochCapExceeded.selector);
        hub.execute(id, address(sink), 0.5 ether, "");
    }

    function test_epochRollover_resetsSpend() public {
        _approve(address(sink), 20 ether, "", 1);
        vm.warp(block.timestamp + EPOCH_LEN); // boundary: new epoch
        vm.prank(sessionKey);
        hub.execute(id, address(sink), 0.5 ether, "");
        (,,,,,,,,,,,,, uint128 spent,,,,) = hub.mandates(id);
        assertEq(spent, 0.5 ether);
    }

    function test_epochRollover_boundaryExclusive() public {
        _approve(address(sink), 20 ether, "", 1);
        _approve(address(sink), 4.8 ether, "", 2); // spent 24.8 of 25; 0.2 remains
        vm.warp(block.timestamp + EPOCH_LEN - 1); // one second before boundary
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.EpochCapExceeded.selector);
        hub.execute(id, address(sink), 0.5 ether, ""); // in-band, but exceeds remaining epoch cap
        vm.warp(block.timestamp + 1); // cross the boundary: epoch rolls, spend resets
        vm.prank(sessionKey);
        hub.execute(id, address(sink), 0.5 ether, "");
    }

    function test_setCaps_invariantEnforced() public {
        vm.prank(owner);
        vm.expectRevert(MandateHub.CapInvariant.selector);
        hub.setCaps(id, 10 ether, 5 ether, 4 ether, false, EPOCH_LEN); // auto > approval

        vm.prank(owner);
        vm.expectRevert(MandateHub.CapInvariant.selector);
        hub.setCaps(id, 10 ether, 1 ether, 11 ether, false, EPOCH_LEN); // approval > epoch
    }

    function test_approvalSigner_rotation() public {
        // A dedicated approval key (the sr25519-owner case: the app registers
        // a secp256k1 key because the owner's mapped H160 has no ECDSA key).
        uint256 appKeyPk = 0xB0B0B0;
        address appKey = vm.addr(appKeyPk);
        vm.prank(owner);
        hub.setApprovalSigner(id, appKey);

        // old owner-key signature no longer recovers to the approval signer
        (bytes memory staleSig,) = _signApproval(id, address(sink), 5 ether, "", 7, uint64(block.timestamp + 10 minutes));
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.BadOwnerSignature.selector);
        hub.executeWithApproval(id, address(sink), 5 ether, "", 7, uint64(block.timestamp + 10 minutes), staleSig);

        // signature from the registered approval key succeeds
        bytes32 intentHash = keccak256(
            abi.encode(id, address(sink), uint128(5 ether), keccak256(bytes("")), uint64(7), uint64(block.timestamp + 10 minutes), address(hub), block.chainid)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", intentHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(appKeyPk, digest);
        vm.prank(sessionKey);
        hub.executeWithApproval(id, address(sink), 5 ether, "", 7, uint64(block.timestamp + 10 minutes), abi.encodePacked(r, s, v));
    }

    function test_setCaps_ownerOnly() public {
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.NotOwner.selector);
        hub.setCaps(id, 1 ether, 0.1 ether, 0.5 ether, false, EPOCH_LEN);
    }

    function test_createMandate_invariantEnforced() public {
        vm.prank(owner);
        vm.expectRevert(MandateHub.CapInvariant.selector);
        hub.createMandate(
            address(0), sessionKey, bytes32(0), "", uint64(block.timestamp + 1 days), 0, 1 days, 1 ether, 2 ether, 1 ether, false
        );
    }

    // -------------------------------------------------------- kill paths

    function test_killPath1_revoke_terminalAndSweeps() public {
        uint256 ownerBefore = owner.balance;
        vm.prank(owner);
        hub.revoke(id);
        assertEq(owner.balance, ownerBefore + 100 ether);
        assertEq(hub.balanceOf(id), 0);

        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.MandateRevoked.selector);
        hub.execute(id, address(sink), 0.1 ether, "");

        // terminal: no unpause, no second revoke, no deposits
        vm.prank(owner);
        vm.expectRevert(MandateHub.MandateRevoked.selector);
        hub.unpause(id);
        vm.prank(owner);
        vm.expectRevert(MandateHub.MandateRevoked.selector);
        hub.revoke(id);
        vm.prank(owner);
        vm.expectRevert(MandateHub.MandateRevoked.selector);
        hub.deposit{value: 1 ether}(id);
    }

    function test_killPath2_pause_byOwnerAndGuardian() public {
        vm.prank(guardian);
        hub.pause(id);
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.MandatePaused.selector);
        hub.execute(id, address(sink), 0.1 ether, "");

        // guardian cannot unpause
        vm.prank(guardian);
        vm.expectRevert(MandateHub.NotOwner.selector);
        hub.unpause(id);

        vm.prank(owner);
        hub.unpause(id);
        vm.prank(sessionKey);
        hub.execute(id, address(sink), 0.1 ether, "");

        // stranger cannot pause
        vm.prank(stranger);
        vm.expectRevert(MandateHub.NotGuardianOrOwner.selector);
        hub.pause(id);
    }

    function test_killPath3_heartbeatLapse_autoPauses() public {
        vm.warp(block.timestamp + 7 days); // exactly at lapse
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.HeartbeatLapsed.selector);
        hub.execute(id, address(sink), 0.1 ether, "");

        // owner heartbeat revives
        vm.prank(owner);
        hub.heartbeat(id);
        vm.prank(sessionKey);
        hub.execute(id, address(sink), 0.1 ether, "");
    }

    function test_killPath4_expiry() public {
        vm.warp(block.timestamp + 30 days);
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.MandateExpired.selector);
        hub.execute(id, address(sink), 0.1 ether, "");
        (uint8 band, string memory reason) = hub.canExecute(id, address(sink), 0.1 ether);
        assertEq(band, hub.BAND_FORBIDDEN());
        assertEq(reason, "expired");
    }

    // ------------------------------------------------------- key rotation

    function test_rotateSessionKey() public {
        address newKey = address(0x1234);
        vm.prank(owner);
        hub.rotateSessionKey(id, newKey);

        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.NotSessionKey.selector);
        hub.execute(id, address(sink), 0.1 ether, "");

        vm.deal(newKey, 1 ether);
        vm.prank(newKey);
        hub.execute(id, address(sink), 0.1 ether, "");
    }

    // -------------------------------------------------------- checkpoints

    function test_checkpoint_monotonicity() public {
        vm.prank(sessionKey);
        hub.checkpoint(id, keccak256("root1"), 1, 32);

        // gap rejected
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.CheckpointNotMonotonic.selector);
        hub.checkpoint(id, keccak256("root2"), 34, 64);

        // overlap rejected
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.CheckpointNotMonotonic.selector);
        hub.checkpoint(id, keccak256("root2"), 32, 64);

        // contiguous accepted, owner may also post
        vm.prank(owner);
        hub.checkpoint(id, keccak256("root2"), 33, 64);
        assertEq(hub.checkpointCount(id), 2);

        // stranger rejected
        vm.prank(stranger);
        vm.expectRevert(MandateHub.NotSessionKey.selector);
        hub.checkpoint(id, keccak256("root3"), 65, 66);
    }

    function test_checkpoint_firstMustStartAtOne() public {
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.CheckpointNotMonotonic.selector);
        hub.checkpoint(id, keccak256("root"), 2, 10);
    }

    function test_checkpoint_allowedWhenPausedAndRevoked() public {
        vm.prank(owner);
        hub.pause(id);
        vm.prank(sessionKey);
        hub.checkpoint(id, keccak256("r1"), 1, 10);
        vm.prank(owner);
        hub.revoke(id);
        vm.prank(sessionKey);
        hub.checkpoint(id, keccak256("r2"), 11, 12); // final forced checkpoint lands
    }

    // ----------------------------------------------------------- disputes

    function test_dispute_operatorAtFault_slashesBond() public {
        vm.prank(owner);
        hub.bond{value: 5 ether}(id);

        vm.prank(stranger);
        uint64 cid = hub.challenge{value: 1 ether}(id, 41, keccak256("receipt41"));

        vm.prank(owner);
        hub.respond(cid, "bafy-evidence", keccak256("evidence"));

        uint256 before = stranger.balance;
        vm.prank(owner); // arbiter defaults to owner
        hub.resolve(cid, true);
        assertEq(stranger.balance, before + 5 ether + 1 ether); // slash + bond back
        (,,,,,,,,,,,,,,,,, uint128 opBond) = hub.mandates(id);
        assertEq(opBond, 0);
    }

    function test_dispute_challengerAtFault_forfeitsBond() public {
        vm.prank(owner);
        hub.bond{value: 5 ether}(id);
        vm.prank(stranger);
        uint64 cid = hub.challenge{value: 1 ether}(id, 41, keccak256("receipt41"));

        uint256 before = owner.balance;
        vm.prank(owner);
        hub.resolve(cid, false);
        assertEq(owner.balance, before + 1 ether);

        // resolved is terminal
        vm.prank(owner);
        vm.expectRevert(MandateHub.DisputeState.selector);
        hub.resolve(cid, false);
    }

    function test_dispute_onlyArbiterResolves() public {
        vm.prank(stranger);
        uint64 cid = hub.challenge{value: 1 ether}(id, 1, keccak256("r"));
        vm.prank(stranger);
        vm.expectRevert(MandateHub.NotArbiter.selector);
        hub.resolve(cid, true);
    }

    // An at-fault operator must NOT rescue their slashable bond by revoking
    // mid-dispute. revoke() leaves the bond behind while a dispute is open.
    function test_dispute_bondNotRescuableByRevoke() public {
        vm.prank(owner);
        hub.bond{value: 5 ether}(id);
        vm.prank(stranger);
        uint64 cid = hub.challenge{value: 1 ether}(id, 41, keccak256("r"));

        // owner tries to escape: revoke to sweep the bond home
        uint256 ownerBefore = owner.balance;
        vm.prank(owner);
        hub.revoke(id);
        // only the mandate balance came home; the 5 ETH bond stayed locked
        assertEq(owner.balance, ownerBefore + 100 ether, "bond must not be swept during a dispute");
        (,,,,,,,,,,,,,,,,, uint128 opBond) = hub.mandates(id);
        assertEq(opBond, 5 ether, "bond still slashable");

        // arbiter resolves against the operator — the challenger is made whole
        uint256 chalBefore = stranger.balance;
        vm.prank(owner);
        hub.resolve(cid, true);
        assertEq(stranger.balance, chalBefore + 5 ether + 1 ether, "slash + bond back");
    }

    // Unencumbered bond (no open disputes) is still swept on revoke.
    function test_revoke_sweepsBondWhenNoDispute() public {
        vm.prank(owner);
        hub.bond{value: 5 ether}(id);
        uint256 before = owner.balance;
        vm.prank(owner);
        hub.revoke(id);
        assertEq(owner.balance, before + 100 ether + 5 ether);
    }

    function test_checkpoint_spanBounded() public {
        uint64 maxSpan = hub.MAX_CHECKPOINT_SPAN();
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.CheckpointNotMonotonic.selector);
        hub.checkpoint(id, keccak256("root"), 1, 1 + maxSpan); // span == cap → reverts
        // a span one under the cap is fine
        vm.prank(sessionKey);
        hub.checkpoint(id, keccak256("root"), 1, maxSpan);
    }

    function test_setExpiry_ownerOnly_andEnforced() public {
        vm.prank(stranger);
        vm.expectRevert(MandateHub.NotOwner.selector);
        hub.setExpiry(id, uint64(block.timestamp + 1 days));

        vm.prank(owner);
        vm.expectRevert(MandateHub.BadParams.selector);
        hub.setExpiry(id, uint64(block.timestamp)); // must be future

        vm.prank(owner);
        hub.setExpiry(id, uint64(block.timestamp + 1));
        vm.warp(block.timestamp + 2); // now past expiry
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.MandateExpired.selector);
        hub.execute(id, address(sink), 0.1 ether, "");
    }

    function test_setHeartbeatEvery_ownerOnly_andEnforced() public {
        // push expiry well out so it isn't what stops execution here
        vm.prank(owner);
        hub.setExpiry(id, uint64(block.timestamp + 3650 days));

        vm.prank(stranger);
        vm.expectRevert(MandateHub.NotOwner.selector);
        hub.setHeartbeatEvery(id, 1 days);

        vm.prank(owner);
        hub.setHeartbeatEvery(id, 1 days); // resets lastHeartbeat to now
        vm.prank(sessionKey);
        hub.execute(id, address(sink), 0.1 ether, ""); // within window: ok

        vm.warp(block.timestamp + 1 days + 1); // lapse
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.HeartbeatLapsed.selector);
        hub.execute(id, address(sink), 0.1 ether, "");

        // disabling (0) removes the dead-man's switch
        vm.prank(owner);
        hub.setHeartbeatEvery(id, 0);
        vm.warp(block.timestamp + 100 days);
        vm.prank(sessionKey);
        hub.execute(id, address(sink), 0.1 ether, "");
    }

    // -------------------------------------------------- fuzz: cap invariant

    /// spentThisEpoch never exceeds capPerEpoch, whatever sequence of auto-band
    /// executes lands (reverts allowed, overspend never).
    function testFuzz_spendNeverExceedsEpochCap(uint128[8] memory values, uint32[8] memory jumps) public {
        for (uint256 i = 0; i < 8; i++) {
            uint128 v = uint128(bound(values[i], 0, 1 ether));
            vm.warp(block.timestamp + bound(jumps[i], 0, 12 hours));
            vm.prank(sessionKey);
            try hub.execute(id, address(sink), v, "") {} catch {}
            (,,,,,,,,,,,,, uint128 spent,,,,) = hub.mandates(id);
            assertLe(spent, CAP_EPOCH);
        }
    }
}
