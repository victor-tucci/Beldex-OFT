// Standalone activation helper for wBDX (activateRotation).
//
// Step 2 of the committee hand-off: after rotateSigner opened the challenge window and it
// has elapsed (and the admin has NOT vetoed), this makes the cutover — removing the
// outgoing signer and installing the pending one. Permissionless: no signature required,
// anyone may deliver it.
//
// Like the other wBDX scripts, this avoids hre.ethers (broken by the hardhat-ethers
// v5/v6 plugin conflict) and uses the standalone ethers v5 package with its own provider.
//
// Run against a real network (the in-process `hardhat` network has no RPC url):
//   PRIVATE_KEY=0x<gas-payer> \
//   npx hardhat run scripts/activateRotationWBDX.ts --network bsc-testnet
import { deployments, network } from 'hardhat'
import { ethers } from 'ethers'

const DEFAULT_DEPLOYMENT_NAME = 'wBDX'

function with0x(hex: string): string {
    return hex.startsWith('0x') ? hex : `0x${hex}`
}

// The account that submits the tx and pays gas. activateRotation is permissionless.
function loadSender(provider: ethers.providers.Provider): ethers.Wallet {
    const pk = process.env.WBDX_SENDER_PRIVATE_KEY ?? process.env.PRIVATE_KEY
    if (pk) return new ethers.Wallet(with0x(pk), provider)
    const mnemonic = process.env.MNEMONIC
    if (mnemonic) return ethers.Wallet.fromMnemonic(mnemonic).connect(provider)
    throw new Error('Missing sender key: set WBDX_SENDER_PRIVATE_KEY (or PRIVATE_KEY, or MNEMONIC) to submit the tx')
}

async function main() {
    const deploymentName = process.env.WBDX_DEPLOYMENT_NAME ?? DEFAULT_DEPLOYMENT_NAME

    // Build our own provider from the selected network's RPC url (avoids hre.ethers).
    const rpcUrl = (network.config as { url?: string }).url
    if (!rpcUrl) {
        throw new Error(
            `Network "${network.name}" has no RPC url. Run against a real network, e.g. --network bsc-testnet ` +
                `(the in-process "hardhat" network cannot be used with this script).`
        )
    }
    const provider = new ethers.providers.JsonRpcProvider(rpcUrl)
    const sender = loadSender(provider)

    const deployment = await deployments.get(deploymentName)
    const wbdx = new ethers.Contract(deployment.address, deployment.abi, sender)

    // Pre-flight reads so the tx doesn't revert for an avoidable reason.
    const [pendingSigner, pendingKeyEpoch, pendingActivateAt, rotationVetoed, currentSigner, latestBlock] =
        await Promise.all([
            wbdx.pendingSigner() as Promise<string>,
            wbdx.pendingKeyEpoch() as Promise<ethers.BigNumber>,
            wbdx.pendingActivateAt() as Promise<ethers.BigNumber>,
            wbdx.rotationVetoed() as Promise<boolean>,
            wbdx.currentSigner() as Promise<string>,
            provider.getBlock('latest'),
        ])

    const now = latestBlock.timestamp

    console.log(`Network:         ${network.name}`)
    console.log(`Contract:        ${deployment.address}`)
    console.log(`Sender:          ${await sender.getAddress()}`)
    console.log(`Current signer:  ${currentSigner}`)
    console.log(`Pending signer:  ${pendingSigner} (epoch ${pendingKeyEpoch})`)
    console.log(`Activate at:     ${pendingActivateAt} (${new Date(pendingActivateAt.toNumber() * 1000).toISOString()})`)
    console.log(`Chain time now:  ${now} (${new Date(now * 1000).toISOString()})`)
    console.log(`Vetoed:          ${rotationVetoed}`)

    if (pendingSigner === ethers.constants.AddressZero) {
        throw new Error('No pending rotation to activate (pendingSigner is address(0)). Run rotateSignerWBDX.ts first.')
    }
    if (rotationVetoed) {
        throw new Error('The pending rotation has been vetoed by the admin; it cannot be activated.')
    }
    if (ethers.BigNumber.from(now).lt(pendingActivateAt)) {
        const remaining = pendingActivateAt.sub(now)
        throw new Error(`Challenge window not elapsed: ${remaining} s remaining before activation is allowed.`)
    }

    const tx = await wbdx.activateRotation()
    console.log(`Activate tx:     ${tx.hash}`)

    const receipt = await tx.wait()
    console.log(`Confirmed in block: ${receipt.blockNumber}`)
    console.log(`Rotation complete. New active signer: ${pendingSigner} (epoch ${pendingKeyEpoch}).`)
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
