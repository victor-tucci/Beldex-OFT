import assert from 'assert'

import { Contract, constants, utils } from 'ethers'
import { type DeployFunction } from 'hardhat-deploy/types'

const deploymentName = 'BELDEX'
const implementationContract = 'BELDEXV3'
const verifiedTargets: Partial<Record<number, { proxy: string; v2CodeHash: string }>> = {
    11155111: {
        proxy: '0xb89734D0D1FEde49d2aed37cdAC90808C0F11635',
        v2CodeHash: '0xb44710e153cffc77e9e2afed89a4f836ecb3d14ef80a9db4bd7def0ddc157f57',
    },
    56: {
        proxy: '0x9d10a1ec41Fe7878429BB457e31F9b050D38c633',
        v2CodeHash: '0xc210b04695d5c4bfdc50db6d398002755149878bc171c13fae13a227eb065918',
    },
}
const implementationSlot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'

const deploy: DeployFunction = async (hre) => {
    const { deployments, ethers, getNamedAccounts } = hre
    if (hre.network.config.oftAdapter != null) {
        console.warn('oftAdapter configuration found, skipping OFT upgrade')
        return
    }

    const { chainId } = await ethers.provider.getNetwork()
    const target = verifiedTargets[chainId]
    assert(target, `BELDEXV3 has no verified upgrade target on chain ${chainId}`)

    const { deployer } = await getNamedAccounts()
    assert(deployer, 'Missing named deployer account')
    console.log(`Running ${deploymentName} upgrade to ${implementationContract} on ${hre.network.name}`)
    console.log(`Deployer: ${deployer}`)

    const existing = await deployments.getOrNull(deploymentName)
    assert(!existing || existing.address.toLowerCase() === target.proxy.toLowerCase(), 'Unexpected BELDEX deployment address')

    // Compare the active runtime with the deployed V2 build used for storage validation.
    const slot = await ethers.provider.getStorageAt(target.proxy, implementationSlot)
    const implementation = utils.getAddress(utils.hexDataSlice(slot, 12))
    const codeHash = utils.keccak256(await ethers.provider.getCode(implementation))
    assert(codeHash === target.v2CodeHash, `BELDEX proxy implementation ${implementation} is not the verified V2 build`)

    const proxy = new Contract(target.proxy, [
        'function mintAuthority() view returns (address)',
        'function owner() view returns (address)',
        'function endpoint() view returns (address)',
        'function upgradeToAndCall(address, bytes) payable',
    ], ethers.provider.getSigner(deployer))
    const mintAuthority = await proxy.mintAuthority()
    assert(mintAuthority !== constants.AddressZero, 'Initialize the BELDEXV2 mint authority before upgrading')
    const owner = await proxy.owner()
    assert(owner.toLowerCase() === deployer.toLowerCase(), 'The named deployer must own the BELDEX proxy')

    const endpoint = await proxy.endpoint()
    assert(endpoint !== constants.AddressZero, 'BELDEX proxy has no LayerZero endpoint')

    const result = await deployments.deploy(`${implementationContract}_Implementation`, {
        contract: implementationContract,
        from: deployer,
        args: [endpoint],
        log: true,
    })

    // V3 needs no initializer on the existing proxy.
    const tx = await proxy.upgradeToAndCall(result.address, '0x')
    await tx.wait()
    await deployments.save(deploymentName, {
        ...existing,
        address: target.proxy,
        abi: result.abi,
        implementation: result.address,
    })

    console.log(`Proxy address: ${target.proxy}`)
    console.log(`New implementation address: ${result.address}`)
    console.log(`Upgrade transaction: ${tx.hash}`)
}

deploy.tags = [implementationContract]
deploy.skip = async () => process.env.UPGRADE_TO_V3 !== 'true'

export default deploy
