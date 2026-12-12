// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title MandateHub — the on-chain leash for off-chain AI agents.
/// @notice Singleton registry of mandates. A mandate binds a session key to an
///         owner, a manifest hash, spending caps in three authorization bands,
///         an allowlist, expiry, heartbeat liveness, and four independent kill
///         paths (revoke, pause, heartbeat lapse, expiry). A session key has no
///         authority except through execute()/executeWithApproval(), so every
///         value-bearing action leaves an event trail by construction.
///         The owner may link up to four phone accounts (the Polkadot app's
///         Mandate account) that can approve or decline the agent's requests,
///         pause, and revoke. A phone can never unpause or change the rules.
/// @dev Deployed on Paseo Asset Hub via Revive/REVM. Clarity over gas.
contract MandateHub {
    // ---------------------------------------------------------------- types

    struct Mandate {
        address owner;          // H160 mapped from owner key (pallet-revive mapping)
        address guardian;       // optional pause-only address; address(0) = none
        address sessionKey;     // H160 of the daemon's mapped session account
        bytes32 manifestHash;   // blake2b-256 of canonical manifest JSON
        string  manifestCid;    // Bulletin CID, convenience for humans/indexers
        uint64  expiry;         // unix seconds; execute() reverts after
        uint64  heartbeatEvery; // seconds; 0 = disabled
        uint64  lastHeartbeat;
        uint64  epochLen;       // seconds per spending epoch
        uint128 capPerEpoch;    // hard ceiling: total value spendable per epoch, any band
        uint128 autoCapPerAction;     // <= this AND allowlisted: autonomous band
        uint128 approvalCapPerAction; // <= this: approval band (owner sig required)
        bool    approveUnknownTargets; // approval band may reach non-allowlisted targets
        uint128 spentThisEpoch;
        uint64  epochStart;
        bool    paused;
        bool    revoked;        // terminal
        uint128 operatorBond;   // slashable stake
    }

    struct Checkpoint {
        bytes32 root;
        uint64 fromSeq;
        uint64 toSeq;
        uint64 blockNumber;
    }

    struct Dispute {
        uint64  mandateId;
        address challenger;
        uint128 challengerBond;
        uint64  seq;
        bytes32 receiptHash;
        uint64  openedAt;
        string  evidenceCid;
        bytes32 evidenceHash;
        bool    responded;
        bool    resolved;
    }

    uint8 public constant BAND_FORBIDDEN = 0;
    uint8 public constant BAND_APPROVAL = 1;
    uint8 public constant BAND_AUTONOMOUS = 2;

    // -------------------------------------------------------------- storage

    uint64 public nextMandateId = 1;
    uint64 public nextDisputeId = 1;

    mapping(uint64 => Mandate) public mandates;
    mapping(uint64 => uint256) public balanceOf; // mandate spendable funds
    mapping(uint64 => mapping(address => bool)) public allowlist;
    mapping(uint64 => mapping(uint64 => bool)) public usedApprovalNonce;
    mapping(uint64 => Checkpoint) public lastCheckpoint;
    mapping(uint64 => Checkpoint[]) private _checkpointHistory;
    mapping(uint64 => Dispute) public disputes;
    mapping(uint64 => uint32) public openDisputes; // unresolved disputes per mandate
    mapping(uint64 => address) public arbiterOf; // owner-set arbiter, v1 centralization
    /// @notice ECDSA key that approval-band signatures recover to. Defaults to
    ///         the owner address, which works when the owner is itself an
    ///         ECDSA-capable account — but an sr25519 substrate owner's mapped
    ///         H160 has no recoverable key, so the owner's app generates a
    ///         dedicated secp256k1 approval key and registers it here
    ///         (spec decision 13.6).
    mapping(uint64 => address) public approvalSignerOf;

    // Phones: accounts the owner links (the Polkadot app's Mandate account on
    // the owner's phone). A phone may approve or decline the agent's requests,
    // pause, and revoke. It cannot unpause, change caps or the allowed list, or
    // link other phones.
    uint8 public constant MAX_PHONES = 4;
    uint64 public constant MAX_INVITE_WINDOW = 1 days;
    mapping(uint64 => mapping(address => bool)) public isPhone;
    mapping(uint64 => uint8) public phoneCount;
    /// @notice A one-time invite: the address of a throwaway secp256k1 key the
    ///         owner's computer made. The phone proves it holds the key by
    ///         signing its own address, so a copied transaction is useless.
    mapping(uint64 => address) public phoneInviteKey;
    mapping(uint64 => uint64) public phoneInviteDeadline;

    // Approval requests: one per mandate at a time, opened by the session key
    // for a payment in the approval band, answered by a phone or the owner.
    uint64 public constant MAX_APPROVAL_WINDOW = 1 hours;
    /// @notice Once approved, the agent has this long to pay, however close to
    ///         the answer deadline the approval came.
    uint64 public constant PAY_WINDOW = 10 minutes;
    uint8 public constant REQ_NONE = 0;      // never asked
    uint8 public constant REQ_OPEN = 1;      // waiting for an answer
    uint8 public constant REQ_APPROVED = 2;  // may be paid until the deadline
    uint8 public constant REQ_DECLINED = 3;
    uint8 public constant REQ_PAID = 4;
    uint8 public constant REQ_CANCELLED = 5; // session key rotated or a phone unlinked
    uint8 public constant REQ_EXPIRED = 6;   // reported by the view only: unanswered by the deadline, or approved and unpaid by payBy

    struct ApprovalRequest {
        uint64  number;      // 1, 2, 3… per mandate
        address target;
        uint128 value;
        bytes32 dataHash;    // keccak256 of the call data; keccak256("") for a plain payment
        uint64  deadline;    // unix seconds; the answer must come before it
        uint8   state;
        uint64  payBy;       // set on approval: the agent must pay before it
    }
    mapping(uint64 => ApprovalRequest) private _requests;

    bool private _entered;

    // --------------------------------------------------------------- events

    event MandateCreated(uint64 indexed id, address indexed owner, address indexed sessionKey, bytes32 manifestHash, string manifestCid);
    event Deposited(uint64 indexed id, address indexed from, uint256 amount);
    event Executed(uint64 indexed id, address indexed target, uint128 value, bytes32 dataHash);
    event ApprovedExecution(uint64 indexed id, uint64 indexed nonce, bytes32 intentHash);
    event AllowlistSet(uint64 indexed id, address indexed target, bool ok);
    event CapsSet(uint64 indexed id, uint128 capPerEpoch, uint128 autoCapPerAction, uint128 approvalCapPerAction, bool approveUnknownTargets, uint64 epochLen);
    event SessionKeyRotated(uint64 indexed id, address indexed oldKey, address indexed newKey);
    event Heartbeat(uint64 indexed id, uint64 ts);
    event ExpirySet(uint64 indexed id, uint64 expiry);
    event HeartbeatConfigSet(uint64 indexed id, uint64 heartbeatEvery);
    event Paused(uint64 indexed id, address indexed by);
    event Unpaused(uint64 indexed id);
    event Revoked(uint64 indexed id, uint256 swept);
    event Checkpointed(uint64 indexed id, bytes32 root, uint64 fromSeq, uint64 toSeq, uint64 blockNumber);
    event Bonded(uint64 indexed id, address indexed from, uint128 amount);
    event Challenged(uint64 indexed disputeId, uint64 indexed mandateId, address indexed challenger, uint64 seq, bytes32 receiptHash, uint128 bond);
    event Responded(uint64 indexed disputeId, string evidenceCid, bytes32 evidenceHash);
    event Resolved(uint64 indexed disputeId, bool operatorAtFault, uint128 moved);
    event ArbiterSet(uint64 indexed id, address indexed arbiter);
    event ApprovalSignerSet(uint64 indexed id, address indexed signer);
    event PhoneInvited(uint64 indexed id, address inviteKey, uint64 deadline);
    event PhoneLinked(uint64 indexed id, address indexed phone);
    event PhoneUnlinked(uint64 indexed id, address indexed phone);
    event ApprovalRequested(uint64 indexed id, uint64 indexed number, address target, uint128 value, bytes32 dataHash, uint64 deadline, bytes32 requestHash);
    event RequestApproved(uint64 indexed id, uint64 indexed number, address indexed by);
    event RequestDeclined(uint64 indexed id, uint64 indexed number, address indexed by);
    event RequestCancelled(uint64 indexed id, uint64 indexed number);
    event RequestPaid(uint64 indexed id, uint64 indexed number, bytes32 requestHash);

    // --------------------------------------------------------------- errors

    error NotOwner();
    error NotSessionKey();
    error NotGuardianOrOwner();
    error NotArbiter();
    error MandateRevoked();
    error MandatePaused();
    error MandateExpired();
    error HeartbeatLapsed();
    error CapInvariant();
    error ForbiddenBand();
    error NotAllowlisted();
    error EpochCapExceeded();
    error InsufficientMandateBalance();
    error ApprovalExpired();
    error NonceUsed();
    error BadOwnerSignature();
    error CheckpointNotMonotonic();
    error CallFailed();
    error Reentrancy();
    error BadParams();
    error DisputeState();
    error NotPhoneOrOwner();
    error TooManyPhones();
    error BadInvite();
    error RequestStillOpen();
    error NoSuchRequest();
    error DataMismatch();

    // ------------------------------------------------------------ modifiers

    modifier onlyOwner(uint64 id) {
        if (msg.sender != mandates[id].owner) revert NotOwner();
        _;
    }

    modifier onlySessionKey(uint64 id) {
        if (msg.sender != mandates[id].sessionKey) revert NotSessionKey();
        _;
    }

    modifier nonReentrant() {
        if (_entered) revert Reentrancy();
        _entered = true;
        _;
        _entered = false;
    }

    // ------------------------------------------------------------ lifecycle

    function createMandate(
        address guardian,
        address sessionKey,
        bytes32 manifestHash,
        string calldata manifestCid,
        uint64 expiry,
        uint64 heartbeatEvery,
        uint64 epochLen,
        uint128 capPerEpoch,
        uint128 autoCapPerAction,
        uint128 approvalCapPerAction,
        bool approveUnknownTargets
    ) external payable returns (uint64 id) {
        if (sessionKey == address(0) || epochLen == 0 || expiry <= block.timestamp) revert BadParams();
        if (!(autoCapPerAction <= approvalCapPerAction && approvalCapPerAction <= capPerEpoch)) revert CapInvariant();

        id = nextMandateId++;
        Mandate storage m = mandates[id];
        m.owner = msg.sender;
        m.guardian = guardian;
        m.sessionKey = sessionKey;
        m.manifestHash = manifestHash;
        m.manifestCid = manifestCid;
        m.expiry = expiry;
        m.heartbeatEvery = heartbeatEvery;
        m.lastHeartbeat = uint64(block.timestamp);
        m.epochLen = epochLen;
        m.capPerEpoch = capPerEpoch;
        m.autoCapPerAction = autoCapPerAction;
        m.approvalCapPerAction = approvalCapPerAction;
        m.approveUnknownTargets = approveUnknownTargets;
        m.epochStart = uint64(block.timestamp);

        arbiterOf[id] = msg.sender;
        approvalSignerOf[id] = msg.sender;
        balanceOf[id] = msg.value;

        emit MandateCreated(id, msg.sender, sessionKey, manifestHash, manifestCid);
        if (msg.value > 0) emit Deposited(id, msg.sender, msg.value);
    }

    function deposit(uint64 id) external payable {
        if (mandates[id].owner == address(0)) revert BadParams();
        if (mandates[id].revoked) revert MandateRevoked();
        balanceOf[id] += msg.value;
        emit Deposited(id, msg.sender, msg.value);
    }

    // ------------------------------------------------------------ execution

    /// @notice AUTONOMOUS BAND. Session key spends mandate funds without a human,
    ///         only under autoCapPerAction and only to allowlisted targets.
    function execute(uint64 id, address target, uint128 value, bytes calldata data)
        external
        onlySessionKey(id)
        nonReentrant
        returns (bytes memory)
    {
        Mandate storage m = mandates[id];
        _requireLive(m);
        _rollEpoch(m);
        if (!allowlist[id][target]) revert NotAllowlisted();
        if (value > m.autoCapPerAction) revert ForbiddenBand();
        if (m.spentThisEpoch + value > m.capPerEpoch) revert EpochCapExceeded();
        return _spend(id, m, target, value, data);
    }

    /// @notice APPROVAL BAND. Same liveness guards as execute(), plus a single-use,
    ///         deadline-bounded owner signature bound to the exact intent.
    /// @dev SIGNATURE SCHEME (frozen per spec §13.6): ECDSA from the owner's mapped
    ///      H160 account. The signed digest is the EIP-191 prefix over
    ///      keccak256(abi.encode(id, target, value, keccak256(data), nonce, deadline,
    ///      address(this), block.chainid)); i.e.
    ///      digest = keccak256("\x19Ethereum Signed Message:\n32" || intentHash).
    ///      Any change to target, value, or calldata changes intentHash and voids
    ///      the approval; (id, nonce) is consumed on execution so a captured
    ///      approval cannot be replayed.
    function executeWithApproval(
        uint64 id,
        address target,
        uint128 value,
        bytes calldata data,
        uint64 nonce,
        uint64 deadline,
        bytes calldata ownerSig
    ) external onlySessionKey(id) nonReentrant returns (bytes memory) {
        Mandate storage m = mandates[id];
        _requireLive(m);
        _rollEpoch(m);
        if (value > m.approvalCapPerAction) revert ForbiddenBand();
        if (!(allowlist[id][target] || m.approveUnknownTargets)) revert NotAllowlisted();
        if (block.timestamp > deadline) revert ApprovalExpired();
        if (usedApprovalNonce[id][nonce]) revert NonceUsed();
        if (m.spentThisEpoch + value > m.capPerEpoch) revert EpochCapExceeded();

        bytes32 intentHash = keccak256(
            abi.encode(id, target, value, keccak256(data), nonce, deadline, address(this), block.chainid)
        );
        if (_recover(intentHash, ownerSig) != approvalSignerOf[id]) revert BadOwnerSignature();

        usedApprovalNonce[id][nonce] = true;
        emit ApprovedExecution(id, nonce, intentHash);
        return _spend(id, m, target, value, data);
    }

    /// @notice Mirror of both executes' guards, for daemon pre-flight routing and
    ///         watchers. band: 0=forbidden, 1=approval-required, 2=autonomous.
    function canExecute(uint64 id, address target, uint128 value)
        external
        view
        returns (uint8 band, string memory reason)
    {
        Mandate storage m = mandates[id];
        if (m.owner == address(0)) return (BAND_FORBIDDEN, "no such mandate");
        if (m.revoked) return (BAND_FORBIDDEN, "revoked");
        if (m.paused) return (BAND_FORBIDDEN, "paused");
        if (block.timestamp >= m.expiry) return (BAND_FORBIDDEN, "expired");
        if (m.heartbeatEvery != 0 && block.timestamp >= uint256(m.lastHeartbeat) + m.heartbeatEvery) {
            return (BAND_FORBIDDEN, "heartbeat lapsed");
        }
        uint128 spent = _rolledSpend(m);
        if (spent + value > m.capPerEpoch) return (BAND_FORBIDDEN, "epoch cap exceeded");
        if (value > m.approvalCapPerAction) return (BAND_FORBIDDEN, "above approval cap");
        if (value <= m.autoCapPerAction && allowlist[id][target]) return (BAND_AUTONOMOUS, "autonomous");
        if (allowlist[id][target] || m.approveUnknownTargets) return (BAND_APPROVAL, "owner approval required");
        return (BAND_FORBIDDEN, "target not allowlisted");
    }

    // ------------------------------------------------------- owner controls

    function setAllowlist(uint64 id, address target, bool ok) external onlyOwner(id) {
        allowlist[id][target] = ok;
        emit AllowlistSet(id, target, ok);
    }

    function setCaps(
        uint64 id,
        uint128 capPerEpoch,
        uint128 autoCapPerAction,
        uint128 approvalCapPerAction,
        bool approveUnknownTargets,
        uint64 epochLen
    ) external onlyOwner(id) {
        if (epochLen == 0) revert BadParams();
        if (!(autoCapPerAction <= approvalCapPerAction && approvalCapPerAction <= capPerEpoch)) revert CapInvariant();
        Mandate storage m = mandates[id];
        _rollEpoch(m);
        m.capPerEpoch = capPerEpoch;
        m.autoCapPerAction = autoCapPerAction;
        m.approvalCapPerAction = approvalCapPerAction;
        m.approveUnknownTargets = approveUnknownTargets;
        m.epochLen = epochLen;
        emit CapsSet(id, capPerEpoch, autoCapPerAction, approvalCapPerAction, approveUnknownTargets, epochLen);
    }

    function rotateSessionKey(uint64 id, address newKey) external onlyOwner(id) {
        if (newKey == address(0)) revert BadParams();
        address old = mandates[id].sessionKey;
        mandates[id].sessionKey = newKey;
        _cancelRequest(id);
        emit SessionKeyRotated(id, old, newKey);
    }

    function heartbeat(uint64 id) external onlyOwner(id) {
        if (mandates[id].revoked) revert MandateRevoked();
        mandates[id].lastHeartbeat = uint64(block.timestamp);
        emit Heartbeat(id, uint64(block.timestamp));
    }

    /// @notice Owner sets the mandate's expiry (unix seconds). Must be in the
    ///         future. Lets `mandated rules` enforce the "expires in N days"
    ///         clause it prints, rather than only at createMandate.
    function setExpiry(uint64 id, uint64 expiry) external onlyOwner(id) {
        if (expiry <= block.timestamp) revert BadParams();
        mandates[id].expiry = expiry;
        emit ExpirySet(id, expiry);
    }

    /// @notice Owner sets the dead-man's-switch interval (seconds; 0 disables).
    ///         Resets lastHeartbeat so a fresh window starts now.
    function setHeartbeatEvery(uint64 id, uint64 heartbeatEvery) external onlyOwner(id) {
        Mandate storage m = mandates[id];
        m.heartbeatEvery = heartbeatEvery;
        m.lastHeartbeat = uint64(block.timestamp);
        emit HeartbeatConfigSet(id, heartbeatEvery);
    }

    function setArbiter(uint64 id, address arbiter) external onlyOwner(id) {
        if (arbiter == address(0)) revert BadParams();
        arbiterOf[id] = arbiter;
        emit ArbiterSet(id, arbiter);
    }

    function setApprovalSigner(uint64 id, address signer) external onlyOwner(id) {
        if (signer == address(0)) revert BadParams();
        approvalSignerOf[id] = signer;
        emit ApprovalSignerSet(id, signer);
    }

    // --------------------------------------------------------------- phones

    /// @notice Owner opens a one-time invite. `inviteKey` is the address of a
    ///         throwaway key whose secret travels to the phone in a QR code.
    function invitePhone(uint64 id, address inviteKey, uint64 deadline) external onlyOwner(id) {
        if (inviteKey == address(0) || deadline <= block.timestamp || deadline > block.timestamp + MAX_INVITE_WINDOW) {
            revert BadParams();
        }
        if (mandates[id].revoked) revert MandateRevoked();
        phoneInviteKey[id] = inviteKey;
        phoneInviteDeadline[id] = deadline;
        emit PhoneInvited(id, inviteKey, deadline);
    }

    /// @notice The phone accepts an invite from its own account. `sig` is the
    ///         invite key's signature over `phoneInviteDigest(id, msg.sender)`,
    ///         so only the account named in it can use it, once.
    function acceptPhone(uint64 id, bytes calldata sig) external {
        address key = phoneInviteKey[id];
        if (key == address(0) || block.timestamp > phoneInviteDeadline[id]) revert BadInvite();
        if (_recover(phoneInviteDigest(id, msg.sender), sig) != key) revert BadInvite();
        delete phoneInviteKey[id];
        delete phoneInviteDeadline[id];
        _linkPhone(id, msg.sender);
    }

    /// @notice What the invite key signs (EIP-191 personal-sign of this hash).
    function phoneInviteDigest(uint64 id, address phone) public view returns (bytes32) {
        return keccak256(abi.encode("mandate/phone-invite/1", address(this), block.chainid, id, phone));
    }

    /// @notice Owner links a phone directly, when it already knows the address.
    function linkPhone(uint64 id, address phone) external onlyOwner(id) {
        if (phone == address(0)) revert BadParams();
        _linkPhone(id, phone);
    }

    /// @notice Owner unlinks a phone. Any request it could have answered is cancelled.
    function unlinkPhone(uint64 id, address phone) external onlyOwner(id) {
        if (!isPhone[id][phone]) revert BadParams();
        isPhone[id][phone] = false;
        phoneCount[id] -= 1;
        _cancelRequest(id);
        emit PhoneUnlinked(id, phone);
    }

    function _linkPhone(uint64 id, address phone) internal {
        Mandate storage m = mandates[id];
        if (m.revoked) revert MandateRevoked();
        if (phone == m.sessionKey) revert BadParams(); // the agent can never answer itself
        if (isPhone[id][phone]) return;
        if (phoneCount[id] >= MAX_PHONES) revert TooManyPhones();
        isPhone[id][phone] = true;
        phoneCount[id] += 1;
        emit PhoneLinked(id, phone);
    }

    // ------------------------------------------------------ approval requests

    /// @notice The agent asks for one payment in the approval band. The contract
    ///         numbers the request and fixes its deadline; one at a time.
    function requestApproval(uint64 id, address target, uint128 value, bytes calldata data, uint64 window)
        external
        onlySessionKey(id)
        returns (uint64 number)
    {
        Mandate storage m = mandates[id];
        _requireLive(m);
        if (window == 0 || window > MAX_APPROVAL_WINDOW) revert BadParams();
        if (value > m.approvalCapPerAction) revert ForbiddenBand();
        if (!(allowlist[id][target] || m.approveUnknownTargets)) revert NotAllowlisted();
        ApprovalRequest storage r = _requests[id];
        if (_liveRequest(r)) revert RequestStillOpen();
        number = r.number + 1;
        r.number = number;
        r.target = target;
        r.value = value;
        r.dataHash = keccak256(data);
        r.deadline = uint64(block.timestamp) + window;
        r.state = REQ_OPEN;
        r.payBy = 0;
        emit ApprovalRequested(id, number, target, value, r.dataHash, r.deadline, requestHash(id));
    }

    /// @notice A phone or the owner approves the open request, before its deadline.
    function approveRequest(uint64 id, uint64 number) external {
        ApprovalRequest storage r = _answerable(id, number);
        if (r.state != REQ_OPEN) revert NoSuchRequest();
        r.state = REQ_APPROVED;
        r.payBy = uint64(block.timestamp) + PAY_WINDOW;
        emit RequestApproved(id, number, msg.sender);
    }

    /// @notice A phone or the owner declines the request, open or approved but not yet paid.
    function declineRequest(uint64 id, uint64 number) external {
        ApprovalRequest storage r = _answerable(id, number);
        r.state = REQ_DECLINED;
        emit RequestDeclined(id, number, msg.sender);
    }

    /// @notice The agent withdraws its own open or approved request, for example
    ///         when it stops waiting for an answer. Nothing can be paid from it after.
    function withdrawRequest(uint64 id) external onlySessionKey(id) {
        _cancelRequest(id);
    }

    /// @notice The agent pays an approved request. Same checks as the approval
    ///         band, read again now, since the rules may have changed.
    function executeApproved(uint64 id, bytes calldata data)
        external
        onlySessionKey(id)
        nonReentrant
        returns (bytes memory)
    {
        Mandate storage m = mandates[id];
        ApprovalRequest storage r = _requests[id];
        if (r.state != REQ_APPROVED) revert NoSuchRequest();
        if (block.timestamp > r.payBy) revert ApprovalExpired();
        if (keccak256(data) != r.dataHash) revert DataMismatch();
        _requireLive(m);
        _rollEpoch(m);
        if (r.value > m.approvalCapPerAction) revert ForbiddenBand();
        if (!(allowlist[id][r.target] || m.approveUnknownTargets)) revert NotAllowlisted();
        if (m.spentThisEpoch + r.value > m.capPerEpoch) revert EpochCapExceeded();
        r.state = REQ_PAID;
        emit RequestPaid(id, r.number, requestHash(id));
        return _spend(id, m, r.target, r.value, data);
    }

    /// @notice The current (or last) request, with an effective state: an open
    ///         request past its deadline, or an approved one past payBy, reads
    ///         as REQ_EXPIRED.
    function approvalRequestOf(uint64 id)
        external
        view
        returns (uint64 number, address target, uint128 value, bytes32 dataHash, uint64 deadline, uint8 state, bytes32 hash, uint64 payBy)
    {
        ApprovalRequest storage r = _requests[id];
        state = r.state;
        if ((state == REQ_OPEN || state == REQ_APPROVED) && !_liveRequest(r)) state = REQ_EXPIRED;
        return (r.number, r.target, r.value, r.dataHash, r.deadline, state, requestHash(id), r.payBy);
    }

    function _liveRequest(ApprovalRequest storage r) internal view returns (bool) {
        if (r.state == REQ_OPEN) return block.timestamp <= r.deadline;
        if (r.state == REQ_APPROVED) return block.timestamp <= r.payBy;
        return false;
    }

    /// @notice Binds a request to this hub, chain, mandate and its exact terms.
    function requestHash(uint64 id) public view returns (bytes32) {
        ApprovalRequest storage r = _requests[id];
        if (r.number == 0) return bytes32(0);
        return keccak256(abi.encode(address(this), block.chainid, id, r.number, r.target, r.value, r.dataHash, r.deadline));
    }

    function _answerable(uint64 id, uint64 number) internal view returns (ApprovalRequest storage r) {
        if (msg.sender != mandates[id].owner && !isPhone[id][msg.sender]) revert NotPhoneOrOwner();
        r = _requests[id];
        if (r.number == 0 || r.number != number) revert NoSuchRequest();
        if (r.state != REQ_OPEN && r.state != REQ_APPROVED) revert NoSuchRequest();
        if (!_liveRequest(r)) revert ApprovalExpired();
    }

    function _cancelRequest(uint64 id) internal {
        ApprovalRequest storage r = _requests[id];
        if (r.state == REQ_OPEN || r.state == REQ_APPROVED) {
            r.state = REQ_CANCELLED;
            emit RequestCancelled(id, r.number);
        }
    }

    // ------------------------------------------------------------ kill paths

    function pause(uint64 id) external {
        Mandate storage m = mandates[id];
        if (msg.sender != m.owner && msg.sender != m.guardian && !isPhone[id][msg.sender]) revert NotGuardianOrOwner();
        if (m.revoked) revert MandateRevoked();
        m.paused = true;
        emit Paused(id, msg.sender);
    }

    function unpause(uint64 id) external onlyOwner(id) {
        if (mandates[id].revoked) revert MandateRevoked();
        mandates[id].paused = false;
        emit Unpaused(id);
    }

    /// @notice Terminal. Sweeps remaining mandate funds to the owner. The
    ///         operator bond is NOT swept while disputes are open — otherwise an
    ///         at-fault operator could revoke to rescue their slashable stake
    ///         before `resolve` runs. Any unencumbered bond (no open disputes)
    ///         is swept with the rest. A linked phone may revoke too; the
    ///         money still goes to the owner, never to the phone.
    function revoke(uint64 id) external nonReentrant {
        Mandate storage m = mandates[id];
        if (msg.sender != m.owner && !isPhone[id][msg.sender]) revert NotPhoneOrOwner();
        if (m.revoked) revert MandateRevoked();
        m.revoked = true;
        m.paused = true;
        uint256 swept = balanceOf[id];
        balanceOf[id] = 0;
        if (openDisputes[id] == 0) {
            // no dispute can slash it — the bond is the owner's to reclaim
            swept += m.operatorBond;
            m.operatorBond = 0;
        }
        emit Revoked(id, swept);
        if (swept > 0) {
            (bool ok,) = m.owner.call{value: swept}("");
            if (!ok) revert CallFailed();
        }
    }

    // ----------------------------------------------------------- checkpoints

    /// @notice Permanence anchor for the receipt stream. Callable by session key
    ///         or owner; allowed even when paused or revoked so the final forced
    ///         checkpoint can always land.
    /// @dev A single checkpoint may cover at most MAX_CHECKPOINT_SPAN sequence
    ///      numbers, so a malicious session key cannot jump `toSeq` near
    ///      2^64-1 and permanently brick the stream (the next fromSeq would
    ///      overflow), nor "cover" an unbounded range of unpublished receipts
    ///      in one commitment.
    uint64 public constant MAX_CHECKPOINT_SPAN = 100_000;

    function checkpoint(uint64 id, bytes32 root, uint64 fromSeq, uint64 toSeq) external {
        Mandate storage m = mandates[id];
        if (msg.sender != m.sessionKey && msg.sender != m.owner) revert NotSessionKey();
        Checkpoint storage last = lastCheckpoint[id];
        if (!(toSeq > last.toSeq && fromSeq == last.toSeq + 1)) revert CheckpointNotMonotonic();
        if (toSeq - fromSeq >= MAX_CHECKPOINT_SPAN) revert CheckpointNotMonotonic();
        Checkpoint memory cp = Checkpoint(root, fromSeq, toSeq, uint64(block.number));
        lastCheckpoint[id] = cp;
        _checkpointHistory[id].push(cp);
        emit Checkpointed(id, root, fromSeq, toSeq, uint64(block.number));
    }

    function checkpointCount(uint64 id) external view returns (uint256) {
        return _checkpointHistory[id].length;
    }

    function checkpointAt(uint64 id, uint256 index) external view returns (Checkpoint memory) {
        return _checkpointHistory[id][index];
    }

    // -------------------------------------------------------------- disputes

    function bond(uint64 id) external payable {
        Mandate storage m = mandates[id];
        if (m.owner == address(0)) revert BadParams();
        if (m.revoked) revert MandateRevoked();
        if (msg.value > type(uint128).max) revert BadParams();
        m.operatorBond += uint128(msg.value);
        emit Bonded(id, msg.sender, uint128(msg.value));
    }

    function challenge(uint64 id, uint64 seq, bytes32 receiptHash) external payable returns (uint64 cid) {
        if (mandates[id].owner == address(0)) revert BadParams();
        if (msg.value == 0 || msg.value > type(uint128).max) revert BadParams();
        cid = nextDisputeId++;
        openDisputes[id] += 1;
        disputes[cid] = Dispute({
            mandateId: id,
            challenger: msg.sender,
            challengerBond: uint128(msg.value),
            seq: seq,
            receiptHash: receiptHash,
            openedAt: uint64(block.timestamp),
            evidenceCid: "",
            evidenceHash: bytes32(0),
            responded: false,
            resolved: false
        });
        emit Challenged(cid, id, msg.sender, seq, receiptHash, uint128(msg.value));
    }

    function respond(uint64 cid, string calldata evidenceCid, bytes32 evidenceHash) external {
        Dispute storage d = disputes[cid];
        if (d.challenger == address(0) || d.resolved) revert DisputeState();
        Mandate storage m = mandates[d.mandateId];
        if (msg.sender != m.owner && msg.sender != m.sessionKey) revert NotOwner();
        d.evidenceCid = evidenceCid;
        d.evidenceHash = evidenceHash;
        d.responded = true;
        emit Responded(cid, evidenceCid, evidenceHash);
    }

    /// @notice v1 arbiter is owner-set (documented centralization; OpenGov-track
    ///         arbiter is future work). Slashes operatorBond to the challenger on
    ///         operator fault, else forfeits the challenger bond to the owner.
    function resolve(uint64 cid, bool operatorAtFault) external nonReentrant {
        Dispute storage d = disputes[cid];
        if (d.challenger == address(0) || d.resolved) revert DisputeState();
        Mandate storage m = mandates[d.mandateId];
        if (msg.sender != arbiterOf[d.mandateId]) revert NotArbiter();
        d.resolved = true;
        if (openDisputes[d.mandateId] > 0) openDisputes[d.mandateId] -= 1;

        uint128 moved;
        if (operatorAtFault) {
            moved = m.operatorBond;
            m.operatorBond = 0;
            uint256 payout = uint256(moved) + d.challengerBond;
            emit Resolved(cid, true, moved);
            (bool ok,) = d.challenger.call{value: payout}("");
            if (!ok) revert CallFailed();
        } else {
            moved = d.challengerBond;
            emit Resolved(cid, false, moved);
            (bool ok,) = m.owner.call{value: moved}("");
            if (!ok) revert CallFailed();
        }
    }

    // ----------------------------------------------------------- view helpers

    function sessionKeyOf(uint64 id) external view returns (address) {
        return mandates[id].sessionKey;
    }

    function ownerOf(uint64 id) external view returns (address) {
        return mandates[id].owner;
    }

    /// @notice Terminal state — a revoked mandate cannot receive deposits, so
    ///         payers (e.g. TaskEscrow) must route funds to the owner instead.
    function isRevoked(uint64 id) external view returns (bool) {
        return mandates[id].revoked;
    }

    /// @notice Liveness as the executes see it (not counting caps/allowlist).
    function isLive(uint64 id) public view returns (bool) {
        Mandate storage m = mandates[id];
        if (m.owner == address(0) || m.revoked || m.paused) return false;
        if (block.timestamp >= m.expiry) return false;
        if (m.heartbeatEvery != 0 && block.timestamp >= uint256(m.lastHeartbeat) + m.heartbeatEvery) return false;
        return true;
    }

    // ------------------------------------------------------------- internals

    function _requireLive(Mandate storage m) internal view {
        if (m.owner == address(0)) revert BadParams();
        if (m.revoked) revert MandateRevoked();
        if (m.paused) revert MandatePaused();
        if (block.timestamp >= m.expiry) revert MandateExpired();
        if (m.heartbeatEvery != 0 && block.timestamp >= uint256(m.lastHeartbeat) + m.heartbeatEvery) {
            revert HeartbeatLapsed(); // auto-pause semantics: lapse forbids execution
        }
    }

    function _rollEpoch(Mandate storage m) internal {
        uint256 elapsed = block.timestamp - m.epochStart;
        if (elapsed >= m.epochLen) {
            // advance in whole epochs so epoch boundaries stay aligned
            m.epochStart += uint64((elapsed / m.epochLen) * m.epochLen);
            m.spentThisEpoch = 0;
        }
    }

    function _rolledSpend(Mandate storage m) internal view returns (uint128) {
        if (block.timestamp - m.epochStart >= m.epochLen) return 0;
        return m.spentThisEpoch;
    }

    function _spend(uint64 id, Mandate storage m, address target, uint128 value, bytes calldata data)
        internal
        returns (bytes memory)
    {
        if (value > balanceOf[id]) revert InsufficientMandateBalance();
        m.spentThisEpoch += value;
        balanceOf[id] -= value;
        (bool ok, bytes memory ret) = target.call{value: value}(data);
        if (!ok) revert CallFailed();
        emit Executed(id, target, value, keccak256(data));
        return ret;
    }

    function _recover(bytes32 intentHash, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", intentHash));
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (v < 27) v += 27;
        return ecrecover(digest, v, r, s);
    }

    receive() external payable {
        revert BadParams(); // funds must arrive via createMandate/deposit/bond/challenge
    }
}
