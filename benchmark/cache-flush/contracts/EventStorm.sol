// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract EventStorm {
    event DemoEvent(uint256 indexed id, address indexed sender, bytes32 payload, uint256 value);

    function emitEvents(uint256 start, uint256 count) external {
        for (uint256 i; i < count; ++i) {
            uint256 id = start + i;
            emit DemoEvent(id, msg.sender, bytes32(id), id * 17);
        }
    }
}
