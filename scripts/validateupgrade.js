// Validates BELDEXV3 against the local BELDEXV2 build.
//
// Uses the standalone @openzeppelin/upgrades-core engine (the same one behind
// `npm run validate:v2`) directly against the compiled build-info. It deliberately does
// NOT use hardhat's `upgrades` plugin: @openzeppelin/hardhat-upgrades is intentionally
// not loaded in this repo because it pulls in the v6 hardhat-ethers that conflicts with
// the v5 ethers this project pins. Reading build-info needs no network, signer, or plugin.
//
// Compile first, then run as a plain Node script (NOT via `hardhat run`):
//   npx hardhat compile && node scripts/validateupgrade.js
const { validateUpgradeSafety } = require('@openzeppelin/upgrades-core')
const { copyFile, mkdtemp, readFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')

const CONTRACT = 'contracts/MyOFTV3.sol:BELDEXV3'
const REFERENCE = 'contracts/MyOFTV2.sol:BELDEXV2'

// Inherent to LayerZero's OFT base (base-contract constructors, the immutable `endpoint`,
// and its OApp/OFT init-call order). These surface for BELDEX too and are not real
// upgrade hazards — allow them explicitly, exactly like the `validate:v2` npm script.
const UNSAFE_ALLOW = ['constructor', 'state-variable-immutable', 'missing-initializer', 'missing-initializer-call']

async function main() {
    const [source, name] = CONTRACT.split(':')
    const debugFile = path.resolve(__dirname, '../artifacts', source, `${name}.dbg.json`)
    const { buildInfo } = JSON.parse(await readFile(debugFile, 'utf8'))
    const buildInfoDir = await mkdtemp(path.join(tmpdir(), 'beldex-upgrade-'))

    try {
        await copyFile(path.resolve(path.dirname(debugFile), buildInfo), path.join(buildInfoDir, 'build.json'))
        const report = await validateUpgradeSafety(buildInfoDir, CONTRACT, REFERENCE, { unsafeAllow: UNSAFE_ALLOW })

        console.log(report.explain())
        if (!report.ok) {
            throw new Error(`Upgrade validation failed (${report.numPassed}/${report.numTotal} passed)`)
        }
        console.log(`\n${name} is storage-compatible with ${REFERENCE.split(':')[1]} (${report.numPassed}/${report.numTotal} passed)`)
    } finally {
        await rm(buildInfoDir, { recursive: true, force: true })
    }
}

main().catch((error) => {
    console.error(error.message || error)
    process.exitCode = 1
})
