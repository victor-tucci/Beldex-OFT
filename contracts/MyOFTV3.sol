// SPDX-License-Identifier: MIT
pragma solidity ^0.8.22;

import { BELDEXV2 } from "./MyOFTV2.sol";

contract BELDEXV3 is BELDEXV2 {
    error EmptyBeldexAddress();

    event Burn(address indexed from, uint256 value, string beldexAddress);

    /// @custom:oz-upgrades-unsafe-allow constructor state-variable-immutable
    constructor(address _lzEndpoint) BELDEXV2(_lzEndpoint) {}

    /// @notice Burns the caller's tokens and records the native Beldex destination.
    function burn(uint256 _value, string calldata _beldexAddress) external virtual {
        if (bytes(_beldexAddress).length == 0) revert EmptyBeldexAddress();

        _burn(msg.sender, _value);
        emit Burn(msg.sender, _value, _beldexAddress);
    }
}
