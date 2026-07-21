// Standalone mint helper for wBDX.
//
// IMPORTANT: this script deliberately does NOT use hardhat's injected `ethers`
// (hre.ethers). This repo has a hardhat-ethers plugin conflict (the v6
// @nomicfoundation/hardhat-ethers plugin runs against the v5 ethers library), which
// breaks hre.ethers.getSigners / getContractAt / provider.getSigner. To stay immune to
// that, we build our own JsonRpcProvider + Wallet + Contract from the standalone ethers
// v5 package, and read the deployed address + ABI from the hardhat-deploy artifact.
//
// Run against a real network (the in-process `hardhat` network has no RPC url):
//   PRIVATE_KEY=0x... \
//   WBDX_RECIPIENT=0x... WBDX_AMOUNT=12.5 \
//   WBDX_BELDEX_TXID=0x... WBDX_SIGNER_PRIVATE_KEY=0x... \
//   npx hardhat run scripts/mintWBDX.ts --network bsc-testnet
import { deployments, network } from 'hardhat'
import { ethers } from 'ethers'

const WBDX_DECIMALS = 9
const DEFAULT_DEPLOYMENT_NAME = 'wBDX'
const MINT_TAG = ethers.utils.keccak256(ethers.utils.toUtf8Bytes('BELDEX_BRIDGE_MINT_V1'))

function with0x(hex: string): string {
    return hex.startsWith('0x') ? hex : `0x${hex}`
}

function normalizeBeldexTxid(txid: string): string {
    const prefixed = with0x(txid.trim())
    if (!ethers.utils.isHexString(prefixed, 32)) {
        throw new Error(
            'WBDX_BELDEX_TXID must be a 32-byte hex string, with or without 0x prefix. Example: 345e7f... or 0x345e7f...'
        )
    }
    return prefixed
}

// The account that submits the mint tx and pays gas. mint() is permissionless — this
// account does not need to be a committee signer, it just needs funds. Reuses the repo's
// PRIVATE_KEY / MNEMONIC convention, or an explicit WBDX_SENDER_PRIVATE_KEY override.
function loadSender(provider: ethers.providers.Provider): ethers.Wallet {
    const pk = process.env.WBDX_SENDER_PRIVATE_KEY ?? process.env.PRIVATE_KEY
    if (pk) return new ethers.Wallet(with0x(pk), provider)
    const mnemonic = process.env.MNEMONIC
    if (mnemonic) return ethers.Wallet.fromMnemonic(mnemonic).connect(provider)
    throw new Error('Missing sender key: set WBDX_SENDER_PRIVATE_KEY (or PRIVATE_KEY, or MNEMONIC) to submit the mint tx')
}

async function main() {
    const recipient = process.env.WBDX_RECIPIENT
    const amountHuman = process.env.WBDX_AMOUNT
    const beldexTxid = process.env.WBDX_BELDEX_TXID
    const signerPrivateKey = process.env.WBDX_SIGNER_PRIVATE_KEY
    const deploymentName = process.env.WBDX_DEPLOYMENT_NAME ?? DEFAULT_DEPLOYMENT_NAME

    if (!recipient) throw new Error('Missing WBDX_RECIPIENT')
    if (!amountHuman) throw new Error('Missing WBDX_AMOUNT')
    if (!beldexTxid) throw new Error('Missing WBDX_BELDEX_TXID')
    if (!signerPrivateKey) throw new Error('Missing WBDX_SIGNER_PRIVATE_KEY')
    if (!ethers.utils.isAddress(recipient)) throw new Error(`Invalid recipient address: ${recipient}`)
    const normalizedBeldexTxid = normalizeBeldexTxid(beldexTxid)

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

    // Address + ABI come from the hardhat-deploy artifact (proxy address), not hre.ethers.
    const deployment = await deployments.get(deploymentName)
    const wbdx = new ethers.Contract(deployment.address, deployment.abi, sender)

    const chainId = (await provider.getNetwork()).chainId
    const amount = ethers.utils.parseUnits(amountHuman, WBDX_DECIMALS)

    // Must match the contract exactly:
    // keccak256(abi.encode(MINT_TAG, block.chainid, address(this), to, amount, beldexTxid))
    const digest = ethers.utils.keccak256(
        ethers.utils.defaultAbiCoder.encode(
            ['bytes32', 'uint256', 'address', 'address', 'uint256', 'bytes32'],
            [MINT_TAG, chainId, deployment.address, recipient, amount, normalizedBeldexTxid]
        )
    )

    // The committee key signs the RAW digest (no EIP-191 prefix), matching ECDSA.recover.
    const committee = new ethers.Wallet(with0x(signerPrivateKey))
    const signature = ethers.utils.joinSignature(committee._signingKey().signDigest(digest))

    console.log(`Network:   ${network.name} (chainId ${chainId})`)
    console.log(`Contract:  ${deployment.address}`)
    console.log(`Sender:    ${await sender.getAddress()}`)
    console.log(`Recipient: ${recipient}`)
    console.log(`Amount:    ${amountHuman} (${amount.toString()} atomic units)`)
    console.log(`Signer:    ${committee.address}`)
    console.log(`Digest:    ${digest}`)

    const signerOk = await wbdx.isSigner(committee.address)
    if (!signerOk) {
        console.warn('WARNING: the provided signing key is not currently in the wBDX signer set — mint will revert.')
    }

    const tx = await wbdx.mint(recipient, amount, normalizedBeldexTxid, signature)
    console.log(`Mint tx:   ${tx.hash}`)

    const receipt = await tx.wait()
    console.log(`Confirmed in block: ${receipt.blockNumber}`)
}

main().catch((error) => {
    console.error(error)
    process.exitCode = 1
})
