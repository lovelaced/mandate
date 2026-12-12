// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MandateHub} from "../src/MandateHub.sol";
import {Sink} from "./MandateHub.t.sol";

/// Linked phones and approval requests: the owner's phone approves, declines,
/// pauses and revokes; it never unpauses or changes the rules.
contract MandateHubPhoneTest is Test {
    MandateHub hub;
    Sink sink;

    address owner = address(0xA11CE);
    address guardian = address(0xBEEF);
    address sessionKey = address(0x5E55);
    address phone = address(0xF0E);
    address stranger = address(0xDEAD);
    uint256 constant INVITE_PK = 0x1A7E;

    uint128 constant CAP_EPOCH = 25 ether;
    uint128 constant CAP_AUTO = 0.5 ether;
    uint128 constant CAP_APPROVAL = 20 ether;
    uint64 constant WINDOW = 10 minutes;

    uint64 id;

    function setUp() public {
        vm.deal(owner, 1000 ether);
        vm.deal(sessionKey, 1 ether);
        hub = new MandateHub();
        sink = new Sink();
        vm.prank(owner);
        id = hub.createMandate{value: 100 ether}(
            guardian, sessionKey, keccak256("manifest"), "bafy", uint64(block.timestamp + 30 days),
            0, 1 days, CAP_EPOCH, CAP_AUTO, CAP_APPROVAL, false
        );
        vm.prank(owner);
        hub.setAllowlist(id, address(sink), true);
    }

    // ------------------------------------------------------------ helpers

    function _invite() internal {
        vm.prank(owner);
        hub.invitePhone(id, vm.addr(INVITE_PK), uint64(block.timestamp + 1 hours));
    }

    function _inviteSig(address who) internal view returns (bytes memory) {
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", hub.phoneInviteDigest(id, who)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(INVITE_PK, digest);
        return abi.encodePacked(r, s, v);
    }

    function _link() internal {
        _invite();
        bytes memory sig = _inviteSig(phone); // before the prank: it calls the hub
        vm.prank(phone);
        hub.acceptPhone(id, sig);
    }

    function _ask(uint128 value) internal returns (uint64) {
        vm.prank(sessionKey);
        return hub.requestApproval(id, address(sink), value, "", WINDOW);
    }

    function _state() internal view returns (uint8 state) {
        (,,,,, state,,) = hub.approvalRequestOf(id);
    }

    // -------------------------------------------------------------- linking

    function test_invite_linksThePhone() public {
        _link();
        assertTrue(hub.isPhone(id, phone));
        assertEq(hub.phoneCount(id), 1);
        assertEq(hub.phoneInviteKey(id), address(0), "invite is single-use");
    }

    function test_invite_copiedSignatureIsUseless() public {
        _invite();
        bytes memory sig = _inviteSig(phone);
        vm.prank(stranger); // front-runner replays the phone's transaction from its own account
        vm.expectRevert(MandateHub.BadInvite.selector);
        hub.acceptPhone(id, sig);
    }

    function test_invite_cannotBeUsedTwice() public {
        _link();
        bytes memory sig = _inviteSig(stranger);
        vm.prank(stranger);
        vm.expectRevert(MandateHub.BadInvite.selector);
        hub.acceptPhone(id, sig);
    }

    function test_invite_expires() public {
        _invite();
        bytes memory sig = _inviteSig(phone);
        vm.warp(block.timestamp + 1 hours + 1);
        vm.prank(phone);
        vm.expectRevert(MandateHub.BadInvite.selector);
        hub.acceptPhone(id, sig);
    }

    function test_invite_onlyOwner() public {
        vm.prank(stranger);
        vm.expectRevert(MandateHub.NotOwner.selector);
        hub.invitePhone(id, vm.addr(INVITE_PK), uint64(block.timestamp + 1 hours));
    }

    function test_invite_windowIsBounded() public {
        vm.startPrank(owner);
        vm.expectRevert(MandateHub.BadParams.selector);
        hub.invitePhone(id, vm.addr(INVITE_PK), uint64(block.timestamp + 2 days));
        vm.expectRevert(MandateHub.BadParams.selector);
        hub.invitePhone(id, address(0), uint64(block.timestamp + 1 hours));
        vm.stopPrank();
    }

    function test_link_atMostFour() public {
        vm.startPrank(owner);
        for (uint160 i = 1; i <= 4; i++) hub.linkPhone(id, address(0x1000 + i));
        vm.expectRevert(MandateHub.TooManyPhones.selector);
        hub.linkPhone(id, address(0x2000));
        vm.stopPrank();
    }

    function test_link_sessionKeyCannotBeAPhone() public {
        vm.prank(owner);
        vm.expectRevert(MandateHub.BadParams.selector);
        hub.linkPhone(id, sessionKey);
    }

    function test_unlink_removesPowers() public {
        _link();
        vm.prank(owner);
        hub.unlinkPhone(id, phone);
        assertFalse(hub.isPhone(id, phone));
        vm.prank(phone);
        vm.expectRevert(MandateHub.NotGuardianOrOwner.selector);
        hub.pause(id);
    }

    // ------------------------------------------------------------- requests

    function test_request_approvedByPhone_paysExactly() public {
        _link();
        uint64 n = _ask(5 ether);
        assertEq(n, 1);
        assertEq(_state(), hub.REQ_OPEN());
        vm.prank(phone);
        hub.approveRequest(id, n);
        uint256 before = address(sink).balance;
        vm.prank(sessionKey);
        hub.executeApproved(id, "");
        assertEq(address(sink).balance - before, 5 ether);
        assertEq(_state(), hub.REQ_PAID());
    }

    function test_request_ownerCanApproveToo() public {
        uint64 n = _ask(5 ether);
        vm.prank(owner);
        hub.approveRequest(id, n);
        vm.prank(sessionKey);
        hub.executeApproved(id, "");
        assertEq(address(sink).balance, 5 ether);
    }

    function test_request_strangerCannotAnswer() public {
        uint64 n = _ask(5 ether);
        vm.startPrank(stranger);
        vm.expectRevert(MandateHub.NotPhoneOrOwner.selector);
        hub.approveRequest(id, n);
        vm.expectRevert(MandateHub.NotPhoneOrOwner.selector);
        hub.declineRequest(id, n);
        vm.stopPrank();
    }

    function test_request_agentCannotApproveItself() public {
        uint64 n = _ask(5 ether);
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.NotPhoneOrOwner.selector);
        hub.approveRequest(id, n);
    }

    function test_request_notPaidWithoutApproval() public {
        _ask(5 ether);
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.NoSuchRequest.selector);
        hub.executeApproved(id, "");
    }

    function test_request_declined() public {
        _link();
        uint64 n = _ask(5 ether);
        vm.prank(phone);
        hub.declineRequest(id, n);
        assertEq(_state(), hub.REQ_DECLINED());
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.NoSuchRequest.selector);
        hub.executeApproved(id, "");
    }

    function test_request_declineAfterApprovalStopsIt() public {
        _link();
        uint64 n = _ask(5 ether);
        vm.startPrank(phone);
        hub.approveRequest(id, n);
        hub.declineRequest(id, n);
        vm.stopPrank();
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.NoSuchRequest.selector);
        hub.executeApproved(id, "");
    }

    function test_request_wrongNumberRefused() public {
        _link();
        uint64 n = _ask(5 ether);
        vm.prank(phone);
        vm.expectRevert(MandateHub.NoSuchRequest.selector);
        hub.approveRequest(id, n + 1);
    }

    function test_request_expires() public {
        _link();
        uint64 n = _ask(5 ether);
        vm.warp(block.timestamp + WINDOW + 1);
        assertEq(_state(), hub.REQ_EXPIRED());
        vm.prank(phone);
        vm.expectRevert(MandateHub.ApprovalExpired.selector);
        hub.approveRequest(id, n);
    }

    function test_request_lateApprovalCanStillBePaid() public {
        _link();
        uint64 n = _ask(5 ether);
        vm.warp(block.timestamp + WINDOW - 1); // approved a second before the answer deadline
        vm.prank(phone);
        hub.approveRequest(id, n);
        vm.warp(block.timestamp + 5 minutes); // well past the answer deadline, inside the pay window
        assertEq(_state(), hub.REQ_APPROVED());
        vm.prank(sessionKey);
        hub.executeApproved(id, "");
        assertEq(address(sink).balance, 5 ether);
    }

    function test_request_approvalLapsesAfterPayWindow() public {
        _link();
        uint64 n = _ask(5 ether);
        vm.prank(phone);
        hub.approveRequest(id, n);
        vm.warp(block.timestamp + 10 minutes + 1);
        assertEq(_state(), hub.REQ_EXPIRED());
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.ApprovalExpired.selector);
        hub.executeApproved(id, "");
    }

    function test_request_oneAtATime() public {
        _ask(5 ether);
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.RequestStillOpen.selector);
        hub.requestApproval(id, address(sink), 6 ether, "", WINDOW);
        vm.warp(block.timestamp + WINDOW + 1); // once it expires, the next may be asked
        assertEq(_ask(6 ether), 2);
    }

    function test_request_onlySessionKeyAsks() public {
        vm.prank(stranger);
        vm.expectRevert(MandateHub.NotSessionKey.selector);
        hub.requestApproval(id, address(sink), 5 ether, "", WINDOW);
    }

    function test_request_boundsAreChecked() public {
        vm.startPrank(sessionKey);
        vm.expectRevert(MandateHub.ForbiddenBand.selector);
        hub.requestApproval(id, address(sink), 21 ether, "", WINDOW);
        vm.expectRevert(MandateHub.NotAllowlisted.selector);
        hub.requestApproval(id, stranger, 5 ether, "", WINDOW);
        vm.expectRevert(MandateHub.BadParams.selector);
        hub.requestApproval(id, address(sink), 5 ether, "", 2 hours);
        vm.expectRevert(MandateHub.BadParams.selector);
        hub.requestApproval(id, address(sink), 5 ether, "", 0);
        vm.stopPrank();
    }

    function test_request_dataMustMatch() public {
        vm.prank(sessionKey);
        uint64 n = hub.requestApproval(id, address(sink), 1 ether, abi.encodeCall(Sink.poke, ()), WINDOW);
        vm.prank(owner);
        hub.approveRequest(id, n);
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.DataMismatch.selector);
        hub.executeApproved(id, "");
        vm.prank(sessionKey);
        hub.executeApproved(id, abi.encodeCall(Sink.poke, ()));
        assertEq(sink.pokes(), 1);
    }

    function test_request_rulesReadAgainAtPayment() public {
        uint64 n = _ask(5 ether);
        vm.prank(owner);
        hub.approveRequest(id, n);
        vm.prank(owner); // owner lowers the approval cap after approving
        hub.setCaps(id, CAP_EPOCH, CAP_AUTO, 4 ether, false, 1 days);
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.ForbiddenBand.selector);
        hub.executeApproved(id, "");
    }

    function test_request_periodCapStillBinds() public {
        vm.prank(owner);
        hub.setCaps(id, 6 ether, CAP_AUTO, 5 ether, false, 1 days);
        for (uint256 i = 0; i < 2; i++) {
            uint64 n = _ask(i == 0 ? 5 ether : 2 ether);
            vm.prank(owner);
            hub.approveRequest(id, n);
            vm.prank(sessionKey);
            if (i == 1) vm.expectRevert(MandateHub.EpochCapExceeded.selector);
            hub.executeApproved(id, "");
        }
    }

    function test_request_cannotBePaidTwice() public {
        uint64 n = _ask(5 ether);
        vm.prank(owner);
        hub.approveRequest(id, n);
        vm.startPrank(sessionKey);
        hub.executeApproved(id, "");
        vm.expectRevert(MandateHub.NoSuchRequest.selector);
        hub.executeApproved(id, "");
        vm.stopPrank();
    }

    function test_request_pausedMeansNoPayment() public {
        _link();
        uint64 n = _ask(5 ether);
        vm.startPrank(phone);
        hub.approveRequest(id, n);
        hub.pause(id);
        vm.stopPrank();
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.MandatePaused.selector);
        hub.executeApproved(id, "");
    }

    function test_request_agentCanWithdrawItsOwn() public {
        uint64 n = _ask(5 ether);
        vm.prank(owner);
        hub.approveRequest(id, n);
        vm.prank(stranger);
        vm.expectRevert(MandateHub.NotSessionKey.selector);
        hub.withdrawRequest(id);
        vm.prank(sessionKey);
        hub.withdrawRequest(id);
        assertEq(_state(), hub.REQ_CANCELLED());
        vm.prank(sessionKey);
        vm.expectRevert(MandateHub.NoSuchRequest.selector);
        hub.executeApproved(id, "");
        assertEq(_ask(5 ether), 2, "a new request can be opened right away");
    }

    function test_request_rotationCancels() public {
        uint64 n = _ask(5 ether);
        vm.prank(owner);
        hub.approveRequest(id, n);
        vm.prank(owner);
        hub.rotateSessionKey(id, address(0x5E56));
        assertEq(_state(), hub.REQ_CANCELLED());
        vm.prank(address(0x5E56));
        vm.expectRevert(MandateHub.NoSuchRequest.selector);
        hub.executeApproved(id, "");
    }

    function test_request_unlinkCancels() public {
        _link();
        uint64 n = _ask(5 ether);
        vm.prank(phone);
        hub.approveRequest(id, n);
        vm.prank(owner);
        hub.unlinkPhone(id, phone);
        assertEq(_state(), hub.REQ_CANCELLED());
    }

    function test_request_hashBindsTheTerms() public {
        _ask(5 ether);
        (uint64 n, address target, uint128 value, bytes32 dataHash, uint64 deadline,, bytes32 h,) = hub.approvalRequestOf(id);
        assertEq(h, keccak256(abi.encode(address(hub), block.chainid, id, n, target, value, dataHash, deadline)));
        assertEq(dataHash, keccak256(""));
    }

    // ----------------------------------------------------------- kill paths

    function test_phone_canPause() public {
        _link();
        vm.prank(phone);
        hub.pause(id);
        assertFalse(hub.isLive(id));
    }

    function test_phone_cannotUnpause() public {
        _link();
        vm.prank(phone);
        hub.pause(id);
        vm.prank(phone);
        vm.expectRevert(MandateHub.NotOwner.selector);
        hub.unpause(id);
    }

    function test_phone_revokeSweepsToOwner() public {
        _link();
        uint256 ownerBefore = owner.balance;
        uint256 phoneBefore = phone.balance;
        vm.prank(phone);
        hub.revoke(id);
        assertTrue(hub.isRevoked(id));
        assertEq(owner.balance - ownerBefore, 100 ether);
        assertEq(phone.balance, phoneBefore);
    }

    function test_phone_cannotChangeRules() public {
        _link();
        vm.startPrank(phone);
        vm.expectRevert(MandateHub.NotOwner.selector);
        hub.setCaps(id, CAP_EPOCH, CAP_AUTO, CAP_APPROVAL, true, 1 days);
        vm.expectRevert(MandateHub.NotOwner.selector);
        hub.setAllowlist(id, stranger, true);
        vm.expectRevert(MandateHub.NotOwner.selector);
        hub.linkPhone(id, stranger);
        vm.stopPrank();
    }

    function test_stranger_cannotRevoke() public {
        vm.prank(stranger);
        vm.expectRevert(MandateHub.NotPhoneOrOwner.selector);
        hub.revoke(id);
    }
}
