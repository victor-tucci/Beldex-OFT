// Standalone committee hand-off helper for wBDX (rotateSigner).
//
// Proposes a rotation to a new committee signer, authorized by a signature from the
// CURRENT (outgoing) committee key. This only opens the challenge window — after
// `rotateTimelock` seconds, call activateRotation (see activateRotationWBDX.ts) to make
// the cutover, unless the admin vetoes it first.
//
// Like mintWBDX.ts, this deliberately avoids hre.ethers (broken by the hardhat-ethers
// v5/v6 plugin conflict) and uses the standalone ethers v5 package with its own provider.
//
// Run against a real network (the in-process `hardhat` network has no RPC url):
//   PRIVATE_KEY=0x<gas-payer> \
//   WBDX_OUTGOING_PRIVATE_KEY=0x<current committee key> \
//   WBDX_NEW_SIGNER=0x<incoming committee address> \
//   WBDX_NEW_KEY_EPOCH=2 \
//   npx hardhat run scripts/rotateSignerWBDX.ts --network bsc-testnet
import { deployments, network } from 'hardhat'
import { ethers } from 'ethers'

const DEFAULT_DEPLOYMENT_NAME = 'wBDX'
const ROTATE_TAG = ethers.utils.keccak256(ethers.utils.toUtf8Bytes('BELDEX_BRIDGE_ROTATE_V1'))

function with0x(hex: string): string {
    return hex.startsWith('0x') ? hex : `0x${hex}`
}

// The account that submits the tx and pays gas. rotateSigner is permissionless — this
// account does NOT need to be a signer; anyone may relay the signed hand-off.
function loadSender(provider: ethers.providers.Provider): ethers.Wallet {
    const pk = process.env.WBDX_SENDER_PRIVATE_KEY ?? process.env.PRIVATE_KEY
    if (pk) return new ethers.Wallet(with0x(pk), provider)
    const mnemonic = process.env.MNEMONIC
    if (mnemonic) return ethers.Wallet.fromMnemonic(mnemonic).connect(provider)
    throw new Error('Missing sender key: set WBDX_SENDER_PRIVATE_KEY (or PRIVATE_KEY, or MNEMONIC) to submit the tx')
}

async function main() {
    const newSigner = process.env.WBDX_NEW_SIGNER
    const newKeyEpochRaw = process.env.WBDX_NEW_KEY_EPOCH
    const outgoingPrivateKey = process.env.WBDX_OUTGOING_PRIVATE_KEY
    const deploymentName = process.env.WBDX_DEPLOYMENT_NAME ?? DEFAULT_DEPLOYMENT_NAME

    if (!newSigner) throw new Error('Missing WBDX_NEW_SIGNER')
    if (!newKeyEpochRaw) throw new Error('Missing WBDX_NEW_KEY_EPOCH')
    if (!outgoingPrivateKey) throw new Error('Missing WBDX_OUTGOING_PRIVATE_KEY (the current/outgoing committee key)')
    if (!ethers.utils.isAddress(newSigner)) throw new Error(`Invalid WBDX_NEW_SIGNER address: ${newSigner}`)

    const newKeyEpoch = ethers.BigNumber.from(newKeyEpochRaw)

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

    const chainId = (await provider.getNetwork()).chainId

    // Pre-flight reads so the tx doesn't revert for an avoidable reason.
    const [currentSigner, currentEpoch, rotateTimelock] = await Promise.all([
        wbdx.currentSigner() as Promise<string>,
        wbdx.keyEpoch() as Promise<ethers.BigNumber>,
        wbdx.rotateTimelock() as Promise<ethers.BigNumber>,
    ])

    if (currentSigner === ethers.constants.AddressZero) {
        throw new Error('currentSigner is unset (address(0)); use the admin break-glass (adminRotateSigner) instead of rotateSigner')
    }
    if (newKeyEpoch.lte(currentEpoch)) {
        throw new Error(`WBDX_NEW_KEY_EPOCH (${newKeyEpoch}) must be strictly greater than the current keyEpoch (${currentEpoch})`)
    }

    // Must match the contract exactly:
    // keccak256(abi.encode(ROTATE_TAG, block.chainid, address(this), newKeyEpoch, newSigner))
    const digest = ethers.utils.keccak256(
        ethers.utils.defaultAbiCoder.encode(
            ['bytes32', 'uint256', 'address', 'uint64', 'address'],
            [ROTATE_TAG, chainId, deployment.address, newKeyEpoch, newSigner]
        )
    )

    // The OUTGOING committee key signs the RAW digest (no EIP-191 prefix).
    const outgoing = new ethers.Wallet(with0x(outgoingPrivateKey))
    const signature = ethers.utils.joinSignature(outgoing._signingKey().signDigest(digest))
    const recovered = ethers.utils.recoverAddress(digest, signature)

    console.log(`Network:        ${network.name} (chainId ${chainId})`)
    console.log(`Contract:       ${deployment.address}`)
    console.log(`Sender:         ${await sender.getAddress()}`)
    console.log(`Current signer: ${currentSigner} (epoch ${currentEpoch})`)
    console.log(`New signer:     ${newSigner} (epoch ${newKeyEpoch})`)
    console.log(`Outgoing key:   ${outgoing.address}`)
    console.log(`Digest:         ${digest}`)

    if (recovered.toLowerCase() !== currentSigner.toLowerCase()) {
        throw new Error(
            `Outgoing signature recovers to ${recovered}, but the on-chain currentSigner is ${currentSigner}. ` +
                `WBDX_OUTGOING_PRIVATE_KEY must be the current committee key.`
        )
    }

    const tx = await wbdx.rotateSigner(newSigner, newKeyEpoch, signature)
    console.log(`Rotate tx:      ${tx.hash}`)

    const receipt = await tx.wait()
    console.log(`Confirmed in block: ${receipt.blockNumber}`)

    const activateAt = Math.floor(Date.now() / 1000) + rotateTimelock.toNumber()
    console.log(
        `Rotation proposed. Challenge window: ${rotateTimelock} s. ` +
            `Call activateRotation after ~${new Date(activateAt * 1000).toISOString()} (unless vetoed).`
    )
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
