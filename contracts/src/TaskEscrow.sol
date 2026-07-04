// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MandateHub} from "./MandateHub.sol";

/// @title TaskEscrow — pay-for-receipt escrow between agents.
/// @notice The escrow trusts nothing about the work itself; it binds payment to
///         a specific receipt in a checkpointed stream. "You were paid for
///         receipt #N" stays checkable forever. Claims are made through a live
///         mandate: either the mandate's session key calls directly, or the call
///         routes through MandateHub.execute() (msg.sender == hub).
contract TaskEscrow {
    enum Status {
        Open,
        Claimed,
        Submitted,
        Released,
        Disputed,
        ResolvedForPoster,
        ResolvedForWorker
    }

    struct Task {
        address poster;
        bytes32 specHash;      // blake2b-256 of canonical task spec JSON
        string  specCid;       // Bulletin CID of the spec
        uint128 reward;
        uint64  deadline;      // unix seconds: claim/submit must happen before
        uint64  disputeWindow; // seconds after submit during which poster may dispute
        uint64  mandateId;     // claiming mandate
        uint64  submittedAt;
        uint64  receiptSeq;    // the receipt this payment binds to
        bytes32 receiptHash;
        string  evidenceCid;
        uint128 posterBond;    // dispute bond
        Status  status;
    }

    MandateHub public immutable hub;
    address public arbiter; // owner-set for v1 (documented centralization)

    uint64 public nextTaskId = 1;
    mapping(uint64 => Task) public tasks;

    event TaskCreated(uint64 indexed taskId, address indexed poster, bytes32 specHash, string specCid, uint128 reward, uint64 deadline, uint64 disputeWindow);
    event TaskClaimed(uint64 indexed taskId, uint64 indexed mandateId);
    event TaskSubmitted(uint64 indexed taskId, uint64 receiptSeq, bytes32 receiptHash, string evidenceCid);
    event TaskReleased(uint64 indexed taskId, uint64 indexed mandateId, uint128 reward);
    event TaskDisputed(uint64 indexed taskId, uint128 posterBond);
    event TaskResolved(uint64 indexed taskId, bool workerAtFault);
    event ArbiterSet(address indexed arbiter);

    error NotArbiter();
    error NotPoster();
    error NotClaimant();
    error BadStatus();
    error BadParams();
    error MandateNotLive();
    error DeadlinePassed();
    error WindowOpen();
    error WindowClosed();
    error CallFailed();

    constructor(MandateHub hub_, address arbiter_) {
        if (address(hub_) == address(0) || arbiter_ == address(0)) revert BadParams();
        hub = hub_;
        arbiter = arbiter_;
    }

    function setArbiter(address arbiter_) external {
        if (msg.sender != arbiter) revert NotArbiter();
        if (arbiter_ == address(0)) revert BadParams();
        arbiter = arbiter_;
        emit ArbiterSet(arbiter_);
    }

    function createTask(bytes32 specHash, string calldata specCid, uint64 deadline, uint64 disputeWindow)
        external
        payable
        returns (uint64 taskId)
    {
        if (msg.value == 0 || msg.value > type(uint128).max || deadline <= block.timestamp) revert BadParams();
        taskId = nextTaskId++;
        Task storage t = tasks[taskId];
        t.poster = msg.sender;
        t.specHash = specHash;
        t.specCid = specCid;
        t.reward = uint128(msg.value);
        t.deadline = deadline;
        t.disputeWindow = disputeWindow;
        t.status = Status.Open;
        emit TaskCreated(taskId, msg.sender, specHash, specCid, uint128(msg.value), deadline, disputeWindow);
    }

    /// @notice Bind the task to a mandate. The mandate's session key must call
    ///         DIRECTLY — the earlier `msg.sender == address(hub)` relay path was
    ///         removed because a hub-routed call cannot attest which mandate
    ///         authorized it, letting one session key bind a task to an unrelated
    ///         mandate (audit finding). The mandate must be live.
    function claim(uint64 taskId, uint64 mandateId) external {
        Task storage t = tasks[taskId];
        if (t.status != Status.Open) revert BadStatus();
        if (block.timestamp > t.deadline) revert DeadlinePassed();
        if (msg.sender != hub.sessionKeyOf(mandateId)) revert NotClaimant();
        if (!hub.isLive(mandateId)) revert MandateNotLive();
        t.mandateId = mandateId;
        t.status = Status.Claimed;
        emit TaskClaimed(taskId, mandateId);
    }

    function submit(uint64 taskId, uint64 receiptSeq, bytes32 receiptHash, string calldata evidenceCid) external {
        Task storage t = tasks[taskId];
        if (t.status != Status.Claimed) revert BadStatus();
        if (block.timestamp > t.deadline) revert DeadlinePassed();
        if (msg.sender != hub.sessionKeyOf(t.mandateId)) revert NotClaimant();
        t.receiptSeq = receiptSeq;
        t.receiptHash = receiptHash;
        t.evidenceCid = evidenceCid;
        t.submittedAt = uint64(block.timestamp);
        t.status = Status.Submitted;
        emit TaskSubmitted(taskId, receiptSeq, receiptHash, evidenceCid);
    }

    /// @notice After the dispute window passes undisputed, the reward is paid
    ///         into the worker's mandate on the hub (anyone may trigger).
    function release(uint64 taskId) external {
        Task storage t = tasks[taskId];
        if (t.status != Status.Submitted) revert BadStatus();
        if (block.timestamp <= uint256(t.submittedAt) + t.disputeWindow) revert WindowOpen();
        t.status = Status.Released;
        emit TaskReleased(taskId, t.mandateId, t.reward);
        _payWorker(t.mandateId, t.reward);
    }

    /// @notice Pay the worker's mandate. A revoked mandate cannot receive a
    ///         deposit (it would revert and strand the reward forever), so the
    ///         funds go to that mandate's owner instead — the person who wound
    ///         the agent down. Never lets earned work go unpaid.
    function _payWorker(uint64 mandateId, uint128 amount) internal {
        if (amount == 0) return;
        if (hub.isRevoked(mandateId)) {
            address owner = hub.ownerOf(mandateId);
            (bool ok,) = owner.call{value: amount}("");
            if (!ok) revert CallFailed();
        } else {
            hub.deposit{value: amount}(mandateId);
        }
    }

    function dispute(uint64 taskId) external payable {
        Task storage t = tasks[taskId];
        if (t.status != Status.Submitted) revert BadStatus();
        if (msg.sender != t.poster) revert NotPoster();
        if (block.timestamp > uint256(t.submittedAt) + t.disputeWindow) revert WindowClosed();
        if (msg.value == 0 || msg.value > type(uint128).max) revert BadParams();
        t.posterBond = uint128(msg.value);
        t.status = Status.Disputed;
        emit TaskDisputed(taskId, uint128(msg.value));
    }

    /// @notice v1 arbiter decision. workerAtFault: reward + bond return to the
    ///         poster. Otherwise reward and the forfeited bond both pay into the
    ///         worker's mandate.
    function resolve(uint64 taskId, bool workerAtFault) external {
        if (msg.sender != arbiter) revert NotArbiter();
        Task storage t = tasks[taskId];
        if (t.status != Status.Disputed) revert BadStatus();
        uint256 pot = uint256(t.reward) + t.posterBond;
        if (workerAtFault) {
            t.status = Status.ResolvedForPoster;
            emit TaskResolved(taskId, true);
            (bool ok,) = t.poster.call{value: pot}("");
            if (!ok) revert CallFailed();
        } else {
            t.status = Status.ResolvedForWorker;
            emit TaskResolved(taskId, false);
            _payWorker(t.mandateId, uint128(pot));
        }
    }
}
