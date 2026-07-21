const { ethers, upgrades } = require("hardhat");

async function main() {
    const proxyAddress = "0x9bCe307Db7dA736779f10c52e6374500A2539567";

    console.log(upgrades);

    const BELDEXV3 = await ethers.getContractFactory("BELDEXV3");

    await upgrades.validateUpgrade(
        proxyAddress,
        BELDEXV3
    );

    console.log("✅ Upgrade is storage compatible");
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});