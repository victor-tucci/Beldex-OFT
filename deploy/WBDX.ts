import assert from 'assert'

import { type DeployFunction } from 'hardhat-deploy/types'

// wBDX is an independent token with its own proxy — it does NOT touch the BELDEX
// deployment. It is a UUPS-upgradeable OFT-style token, so the implementation
// needs the LayerZero EndpointV2 address as its immutable constructor argument.
const contractName = 'wBDX'
const deploymentName = 'wBDX'

// Sensible defaults for a 9-decimal token (1 unit = 1 atomic BDX). Override every
// value via env before a real deployment — the caps and roles below are placeholders.
const ONE_BDX = 10n ** 9n
const DEFAULT_PER_TX_MAX = (100_000n * ONE_BDX).toString() // 100k BDX per mint
const DEFAULT_WINDOW_CAP = (1_000_000n * ONE_BDX).toString() // 1M BDX per window
const DEFAULT_EPOCH_SECONDS = '86400' // 1 day calendar window
const DEFAULT_ROTATE_TIMELOCK = '60' // 60s rotation challenge window
const DEFAULT_KEY_EPOCH = '1'

const deploy: DeployFunction = async (hre) => {
    const { getNamedAccounts, deployments } = hre

    const { deploy } = deployments
    const { deployer } = await getNamedAccounts()

    assert(deployer, 'Missing named deployer account')
    const endpointV2Deployment = await hre.deployments.get('EndpointV2')
    console.log(`EndpointV2 address: ${endpointV2Deployment.address}`)
    return;

    // --- Roles (MUST be set for a real deployment) ---
    // owner  = admin, expected to be a timelocked multisig (manages signers, pause,
    //          caps, upgrades — never mints).
    // signer = the committee key (Pevm) that alone authorizes mints.
    const owner = process.env.WBDX_OWNER ?? deployer
    const initialSigner = process.env.WBDX_SIGNER ?? deployer

    // --- Caps / timing (override via env) ---
    const initialKeyEpoch = process.env.WBDX_KEY_EPOCH ?? DEFAULT_KEY_EPOCH
    const perTxMax = process.env.WBDX_PER_TX_MAX ?? DEFAULT_PER_TX_MAX
    const windowMintCap = process.env.WBDX_WINDOW_CAP ?? DEFAULT_WINDOW_CAP
    const epochSeconds = process.env.WBDX_EPOCH_SECONDS ?? DEFAULT_EPOCH_SECONDS
    const rotateTimelock = process.env.WBDX_ROTATE_TIMELOCK ?? DEFAULT_ROTATE_TIMELOCK

    console.log(`Network: ${hre.network.name}`)
    console.log(`Deployer: ${deployer}`)
    console.log(`Admin (owner/timelock): ${owner}`)
    console.log(`Initial signer (Pevm):  ${initialSigner}`)
    console.log(`perTxMax / windowCap:   ${perTxMax} / ${windowMintCap}`)
    console.log(`epochSeconds / rotateTL:${epochSeconds} / ${rotateTimelock}`)

    if (owner === deployer) {
        console.warn('WARNING: WBDX_OWNER not set — admin defaults to the deployer EOA, not a timelock multisig.')
    }
    if (initialSigner === deployer) {
        console.warn('WARNING: WBDX_SIGNER not set — initial committee signer defaults to the deployer EOA.')
    }
    // Plain UUPS proxy: hardhat-deploy deploys the implementation, deploys an ERC1967
    // proxy, and calls `initialize` through it. Re-running with changed implementation
    // bytecode performs `upgradeToAndCall` instead (see a future WBDXV2 upgrade script).
    const result = await deploy(deploymentName, {
        contract: contractName,
        from: deployer,
        args: [
            endpointV2Deployment.address, // LayerZero's EndpointV2 address (immutable, implementation constructor)
        ],
        log: true,
        skipIfAlreadyDeployed: false,
        proxy: {
            proxyContract: 'UUPS',
            execute: {
                init: {
                    methodName: 'initialize',
                    args: [
                        'Wrapped BDX', // name
                        'wBDX', // symbol
                        owner, // admin / timelock
                        initialSigner, // committee signer (Pevm)
                        initialKeyEpoch, // starting key epoch
                        perTxMax, // per-tx mint cap
                        windowMintCap, // per-window mint cap
                        epochSeconds, // calendar window length
                        rotateTimelock, // rotation challenge window
                    ],
                },
            },
        },
    })

    console.log(`Proxy address:          ${result.address}`)
    console.log(`Implementation address: ${result.implementation}`)
}

deploy.tags = [contractName]

export default deploy
