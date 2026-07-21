// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.22;

import { PausableUpgradeable } from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import { OwnableUpgradeable } from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import { UUPSUpgradeable } from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import { ECDSA } from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import { OFTUpgradeable } from "@layerzerolabs/oft-evm-upgradeable/contracts/oft/OFTUpgradeable.sol";

/**
 * @title wBDX — Wrapped BDX bridge token
 * @notice UUPS-upgradeable, timelock-gated ERC-20 with 9 decimals (one unit = one
 *         atomic BDX, so there is no 10^9 <-> 10^18 rescaling). This is a lock-and-mint
 *         bridge token: BDX is locked/burned on the Beldex chain and an equal amount of
 *         wBDX is minted here on a committee signature; redeeming burns wBDX here and
 *         the mirror release happens on the Beldex side where funds actually move.
 *
 * @dev Role separation:
 *      - Signer(s) — the committee key(s) (Pevm). ONLY a signer can authorize a mint.
 *        Tracked as a set ({isSigner}); {currentSigner} is the active committee key that
 *        the self-authorizing rotation flow hands off.
 *      - Admin — the contract owner, expected to be a timelocked multisig. Manages the
 *        signer set, pause, caps, rotation veto/break-glass, and upgrades. The admin is
 *        deliberately NOT in the signer set and therefore can never mint through the
 *        normal path.
 *
 *      Every mint verifies four load-bearing properties (see {mint}): domain separation,
 *      replay protection, the fixed-calendar-window cap, and role separation.
 */
contract wBDX is PausableUpgradeable, OwnableUpgradeable, UUPSUpgradeable, OFTUpgradeable {
    using ECDSA for bytes32;

    // ------------------------------------------------------------------ //
    //                              Constants                             //
    // ------------------------------------------------------------------ //

    /// @dev Domain tags. Binding these into the signed digest makes a mint signature
    ///      unusable for rotation and vice-versa, and keeps signatures version-scoped.
    bytes32 public constant MINT_TAG = keccak256("BELDEX_BRIDGE_MINT_V1");
    bytes32 public constant ROTATE_TAG = keccak256("BELDEX_BRIDGE_ROTATE_V1");

    // ------------------------------------------------------------------ //
    //                               Storage                              //
    // ------------------------------------------------------------------ //

    /// @notice The signer set. Only an address in this set can authorize a mint.
    mapping(address => bool) public isSigner;

    /// @notice The active committee signer that the rotation flow hands off.
    address public currentSigner;

    /// @notice Monotonic committee key epoch — rotations may only move it upward.
    uint64 public keyEpoch;

    /// @notice Each Beldex deposit id may mint exactly once.
    mapping(bytes32 => bool) public processedDeposits;

    // Fixed-calendar-window mint cap.
    uint256 public perTxMax; // max amount per single mint
    uint256 public windowMintCap; // max total minted within one calendar window
    uint256 public epochSeconds; // window length (e.g. 86400 for a daily window)
    uint256 public windowId; // block.timestamp / epochSeconds of the current window
    uint256 public windowMinted; // amount minted so far in the current window

    // Pending rotation (challenge window).
    address public pendingSigner;
    uint64 public pendingKeyEpoch;
    uint256 public pendingActivateAt;
    bool public rotationVetoed;
    uint256 public rotateTimelock; // challenge-window length before a rotation activates

    /// @dev Reserved storage for future upgrades.
    uint256[50] private __gap;

    // ------------------------------------------------------------------ //
    //                               Events                               //
    // ------------------------------------------------------------------ //

    event Minted(address indexed to, uint256 amount, bytes32 indexed beldexTxid, address indexed signer);
    event RedeemToNative(address indexed from, uint256 amount, string beldexAddress);
    event SignerAdded(address indexed signer);
    event SignerRemoved(address indexed signer);
    event RotationProposed(address indexed newSigner, uint64 newKeyEpoch, uint256 activateAt);
    event RotationActivated(address indexed oldSigner, address indexed newSigner, uint64 newKeyEpoch);
    event RotationVetoed(address indexed newSigner, uint64 newKeyEpoch);
    event BreakGlassRotation(address indexed oldSigner, address indexed newSigner, uint64 newKeyEpoch);
    event CapsUpdated(uint256 perTxMax, uint256 windowMintCap, uint256 epochSeconds);
    event RotateTimelockUpdated(uint256 rotateTimelock);

    // ------------------------------------------------------------------ //
    //                               Errors                               //
    // ------------------------------------------------------------------ //

    error DisabledRenounceOwnership();
    error ZeroAddress();
    error ZeroAmount();
    error EmptyDestination();
    error BadSigner();
    error Replay();
    error CapExceeded();
    error StaleEpoch();
    error BadOutgoingSig();
    error NoPendingRotation();
    error NotReadyOrVetoed();
    error AlreadySigner();
    error NotSigner();
    error InvalidConfig();

    // ------------------------------------------------------------------ //
    //                          Init / upgrade                            //
    // ------------------------------------------------------------------ //

    /// @custom:oz-upgrades-unsafe-allow constructor
    /// @custom:oz-upgrades-unsafe-allow constructor state-variable-immutable
    constructor(address _lzEndpoint) OFTUpgradeable(_lzEndpoint) {
        _disableInitializers();
    }

    /**
     * @notice Proxy initializer.
     * @param _name           Token name (e.g. "Wrapped BDX").
     * @param _symbol         Token symbol (e.g. "wBDX").
     * @param _owner          Admin — expected to be a timelocked multisig.
     * @param _initialSigner  First committee signer (Pevm).
     * @param _initialKeyEpoch Starting committee key epoch.
     * @param _perTxMax       Max amount per single mint.
     * @param _windowMintCap  Max total minted per calendar window.
     * @param _epochSeconds   Calendar-window length in seconds.
     * @param _rotateTimelock Rotation challenge-window length in seconds.
     */
    function initialize(
        string memory _name,
        string memory _symbol,
        address _owner,
        address _initialSigner,
        uint64 _initialKeyEpoch,
        uint256 _perTxMax,
        uint256 _windowMintCap,
        uint256 _epochSeconds,
        uint256 _rotateTimelock
    ) external initializer {
        if (_initialSigner == address(0)) revert ZeroAddress();
        if (_epochSeconds == 0 || _rotateTimelock == 0) revert InvalidConfig();
        if (_perTxMax == 0 || _windowMintCap == 0 || _perTxMax > _windowMintCap) revert InvalidConfig();

        __OFT_init(_name, _symbol, _owner);
        __Pausable_init();
        __Ownable_init(_owner); // _owner == timelock multisig
        __UUPSUpgradeable_init();

        isSigner[_initialSigner] = true;
        currentSigner = _initialSigner;
        keyEpoch = _initialKeyEpoch;
        emit SignerAdded(_initialSigner);

        perTxMax = _perTxMax;
        windowMintCap = _windowMintCap;
        epochSeconds = _epochSeconds;
        emit CapsUpdated(_perTxMax, _windowMintCap, _epochSeconds);

        rotateTimelock = _rotateTimelock;
        emit RotateTimelockUpdated(_rotateTimelock);
    }

    /// @dev Timelock-gated: only the owner (the timelock multisig) may upgrade.
    function _authorizeUpgrade(address newImplementation) internal override onlyOwner {}

    function decimals() public pure override returns (uint8) {
        return 9;
    }

    /// @dev Disabled — the owner is a timelock and must never become address(0).
    function renounceOwnership() public pure override {
        revert DisabledRenounceOwnership();
    }

    // ------------------------------------------------------------------ //
    //                                Mint                                //
    // ------------------------------------------------------------------ //

    /**
     * @notice Mints wBDX against a Beldex deposit, authorized by a committee signature.
     * @dev Verifies the four load-bearing properties:
     *      - domain separation: the digest binds MINT_TAG, block.chainid and
     *        address(this), so a signature is unusable on any other chain/contract/context;
     *      - role separation: only an address in {isSigner} can authorize (admin is not);
     *      - replay protection: each Beldex deposit id mints exactly once;
     *      - fixed-calendar-window cap: per-tx and per-window limits, window reset (not rolling).
     */
    function mint(address to, uint256 amount, bytes32 beldexTxid, bytes calldata sig) external whenNotPaused {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        bytes32 digest = keccak256(abi.encode(MINT_TAG, block.chainid, address(this), to, amount, beldexTxid));
        address signer = ECDSA.recover(digest, sig);
        if (!isSigner[signer]) revert BadSigner(); // Pevm only
        if (processedDeposits[beldexTxid]) revert Replay(); // one mint per deposit

        uint256 w = block.timestamp / epochSeconds; // fixed calendar window
        if (w != windowId) {
            windowId = w;
            windowMinted = 0; // reset on boundary, never rolling
        }
        if (amount > perTxMax || windowMinted + amount > windowMintCap) revert CapExceeded();

        processedDeposits[beldexTxid] = true;
        windowMinted += amount;
        _mint(to, amount);

        emit Minted(to, amount, beldexTxid, signer);
    }

    // ------------------------------------------------------------------ //
    //                              Redeem                                //
    // ------------------------------------------------------------------ //

    /**
     * @notice Burns the caller's wBDX and emits the event bridge watchers consume to
     *         release native BDX on the Beldex chain. Requires no committee cooperation;
     *         the mirror release cap is enforced on the Beldex side, where funds move.
     * @param amount        Amount of wBDX (atomic BDX units) to redeem.
     * @param beldexAddress Destination Beldex address to receive the native release.
     */
    function redeemToNative(uint256 amount, string calldata beldexAddress) external whenNotPaused {
        if (amount == 0) revert ZeroAmount();
        if (bytes(beldexAddress).length == 0) revert EmptyDestination();

        _burn(msg.sender, amount);
        emit RedeemToNative(msg.sender, amount, beldexAddress);
    }

    // ------------------------------------------------------------------ //
    //                     Signer set management (admin)                  //
    // ------------------------------------------------------------------ //

    /// @notice Adds a signer. Admin-only (break-glass / multi-key operation).
    function addSigner(address signer) external onlyOwner {
        if (signer == address(0)) revert ZeroAddress();
        if (isSigner[signer]) revert AlreadySigner();
        isSigner[signer] = true;
        emit SignerAdded(signer);
    }

    /// @notice Removes a signer. Admin-only.
    /// @dev Removing {currentSigner} also clears it, since a cleared committee key must
    ///      then be re-established via {adminRotateSigner} before rotation can resume.
    function removeSigner(address signer) external onlyOwner {
        if (!isSigner[signer]) revert NotSigner();
        isSigner[signer] = false;
        if (signer == currentSigner) currentSigner = address(0);
        emit SignerRemoved(signer);
    }

    // ------------------------------------------------------------------ //
    //                     Self-authorizing rotation                     //
    // ------------------------------------------------------------------ //

    /**
     * @notice Proposes a committee hand-off, signed by the OUTGOING committee key.
     *         Permissionless relay — anyone may deliver the signed hand-off.
     * @dev Guarded by a monotonic key epoch (no rollback) and a challenge window before
     *      {activateRotation} may run. Not gated by pause, so hand-off can proceed even
     *      while token movement is paused.
     */
    function rotateSigner(address newSigner, uint64 newKeyEpoch, bytes calldata outgoingSig) external {
        if (newSigner == address(0)) revert ZeroAddress();
        if (newKeyEpoch <= keyEpoch) revert StaleEpoch(); // monotonic: no rollback
        if (currentSigner == address(0)) revert NotSigner();

        bytes32 digest = keccak256(abi.encode(ROTATE_TAG, block.chainid, address(this), newKeyEpoch, newSigner));
        if (ECDSA.recover(digest, outgoingSig) != currentSigner) revert BadOutgoingSig();

        pendingSigner = newSigner;
        pendingKeyEpoch = newKeyEpoch;
        rotationVetoed = false; // fresh proposal clears any prior veto
        pendingActivateAt = block.timestamp + rotateTimelock; // enters challenge window

        emit RotationProposed(newSigner, newKeyEpoch, pendingActivateAt);
    }

    /**
     * @notice Activates a pending rotation after its challenge window, if not vetoed.
     *         Permissionless — anyone may deliver the activation.
     * @dev Clean cutover: removes the outgoing signer from the set and adds the incoming.
     */
    function activateRotation() external {
        if (pendingSigner == address(0)) revert NoPendingRotation();
        if (block.timestamp < pendingActivateAt || rotationVetoed) revert NotReadyOrVetoed();

        address old = currentSigner;
        isSigner[old] = false;
        isSigner[pendingSigner] = true;
        currentSigner = pendingSigner;
        keyEpoch = pendingKeyEpoch;

        emit RotationActivated(old, currentSigner, keyEpoch);
        _clearPending();
    }

    /// @notice Vetoes the pending rotation (watcher freeze path). Admin-only.
    /// @dev A watcher who spots a mismatch against the published DKG transcript asks the
    ///      admin (timelock) to veto; this blocks {activateRotation} even if the outgoing
    ///      signature verifies.
    function vetoRotation() external onlyOwner {
        if (pendingSigner == address(0)) revert NoPendingRotation();
        rotationVetoed = true;
        emit RotationVetoed(pendingSigner, pendingKeyEpoch);
    }

    /**
     * @notice Admin break-glass: force-install a new committee signer WITHOUT an outgoing
     *         signature. Reserved for the case where the outgoing key itself is compromised.
     * @dev Admin-only. Since the owner is a timelock, the off-chain delay already applies;
     *      the on-chain effect is immediate. Clears any pending rotation.
     */
    function adminRotateSigner(address newSigner, uint64 newKeyEpoch) external onlyOwner {
        if (newSigner == address(0)) revert ZeroAddress();
        if (newKeyEpoch <= keyEpoch) revert StaleEpoch();

        address old = currentSigner;
        if (old != address(0)) isSigner[old] = false;
        isSigner[newSigner] = true;
        currentSigner = newSigner;
        keyEpoch = newKeyEpoch;

        emit BreakGlassRotation(old, newSigner, newKeyEpoch);
        _clearPending();
    }

    function _clearPending() private {
        pendingSigner = address(0);
        pendingKeyEpoch = 0;
        pendingActivateAt = 0;
        rotationVetoed = false;
    }

    // ------------------------------------------------------------------ //
    //                         Config & pause (admin)                     //
    // ------------------------------------------------------------------ //

    /// @notice Updates the mint caps / window length. Admin-only.
    function setCaps(uint256 _perTxMax, uint256 _windowMintCap, uint256 _epochSeconds) external onlyOwner {
        if (_epochSeconds == 0) revert InvalidConfig();
        if (_perTxMax == 0 || _windowMintCap == 0 || _perTxMax > _windowMintCap) revert InvalidConfig();
        perTxMax = _perTxMax;
        windowMintCap = _windowMintCap;
        epochSeconds = _epochSeconds;
        emit CapsUpdated(_perTxMax, _windowMintCap, _epochSeconds);
    }

    /// @notice Updates the rotation challenge-window length. Admin-only.
    function setRotateTimelock(uint256 _rotateTimelock) external onlyOwner {
        if (_rotateTimelock == 0) revert InvalidConfig();
        rotateTimelock = _rotateTimelock;
        emit RotateTimelockUpdated(_rotateTimelock);
    }

    /// @notice Pauses mint, redeem and all token transfers. Admin-only.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Resumes activity. Admin-only.
    function unpause() external onlyOwner {
        _unpause();
    }

    // ------------------------------------------------------------------ //
    //                              Internal                              //
    // ------------------------------------------------------------------ //

    /// @dev All transfers, mints and burns route through here; pausing halts everything.
    function _update(address from, address to, uint256 value) internal override whenNotPaused {
        super._update(from, to, value);
    }
}
