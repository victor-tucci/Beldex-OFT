# wBDX — Wrapped BDX bridge token

`wBDX` is a UUPS‑upgradeable, timelock‑gated ERC‑20 with **9 decimals** (1 unit = 1 atomic
BDX). It is a lock‑and‑mint bridge token: BDX is locked/burned on the Beldex chain and an
equal amount of wBDX is minted here on a committee signature; redeeming burns wBDX here and
the mirror release happens on the Beldex side.

- **Signer** — the committee key (Pevm). Only a signer authorizes mints. Tracked as a set
  (`isSigner`); `currentSigner` is the active key handed off by rotation.
- **Admin** — the contract owner, expected to be a **timelocked multisig**. Manages the
  signer set, pause, caps, rotation veto / break‑glass, and upgrades. The admin is *not* a
  signer and can never mint.

Contract: [`contracts/WBDX.sol`](contracts/WBDX.sol). Deploy script: [`deploy/WBDX.ts`](deploy/WBDX.ts).

---

## Prerequisites

Create a `.env` with the funding account and RPC endpoints (see `.env.example` / `hardhat.config.ts`):

```bash
PRIVATE_KEY=0x<deployer/gas-payer private key>   # or MNEMONIC=...
RPC_URL_BSC_TESTNET=https://...                  # whatever your hardhat.config expects
```

Compile first:

```bash
npm run compile
```

> The helper scripts (`scripts/*WBDX.ts`) deliberately use the standalone `ethers` v5
> package with their own JSON‑RPC provider, so they are **immune to the hardhat‑ethers
> plugin conflict** in this repo. They must be run against a real network (the in‑process
> `hardhat` network has no RPC url).

---

## 1. Deploy

Deploys the wBDX implementation, an ERC1967 proxy, and calls `initialize` through it.

```bash
npx hardhat lz:deploy
```

Deployment initializer values are read from env (see `deploy/WBDX.ts`); set these **before**
a real deployment — the defaults are placeholders:

| Env var | Meaning | Default |
|---|---|---|
| `WBDX_OWNER` | Admin — the timelock multisig | deployer (⚠️ warns) |
| `WBDX_SIGNER` | Initial committee signer (Pevm) | deployer (⚠️ warns) |
| `WBDX_KEY_EPOCH` | Starting committee key epoch | `1` |
| `WBDX_PER_TX_MAX` | Max amount per single mint (atomic units) | `100000 * 1e9` |
| `WBDX_WINDOW_CAP` | Max total minted per calendar window | `1000000 * 1e9` |
| `WBDX_EPOCH_SECONDS` | Calendar‑window length (seconds) | `86400` (1 day) |
| `WBDX_ROTATE_TIMELOCK` | Rotation challenge‑window length (seconds) | see script |

The script prints both the **proxy** address (what you interact with) and the
**implementation** address (what you verify). The proxy is saved as `wBDX`, the
implementation as `wBDX_Implementation` under `deployments/<network>/`.

---

## 2. Verify (implementation)

Verify the **implementation** contract, passing the LayerZero EndpointV2 address as its
immutable constructor argument:

```bash
npx hardhat verify --network bsc-testnet 0xDB0bCeD5e1F2FaDa446F1413d097F06e4b7aB8CB "0x6EDCE65403992e310A62460808c4b910D972f10f"
```

- `0xDB0bCeD5e1F2FaDa446F1413d097F06e4b7aB8CB` — the implementation address (from
  `deployments/bsc-testnet/wBDX_Implementation.json`; replace with yours).
- `0x6EDCE65403992e310A62460808c4b910D972f10f` — the EndpointV2 constructor argument.

---

## 3. Mint (committee‑authorized)

Builds the mint digest, signs it with the committee key, and submits `mint()`.

```bash
npx hardhat run scripts/mintWBDX.ts --network bsc-testnet
```

Required env:

| Env var | Meaning |
|---|---|
| `PRIVATE_KEY` | Gas payer that submits the tx (mint is permissionless) |
| `WBDX_SIGNER_PRIVATE_KEY` | The committee key that signs the digest (off‑chain) |
| `WBDX_RECIPIENT` | Address to receive the minted wBDX |
| `WBDX_AMOUNT` | Human amount, e.g. `12.5` (converted with 9 decimals) |
| `WBDX_BELDEX_TXID` | 32‑byte Beldex deposit id (hex, with/without `0x`) |
| `WBDX_DEPLOYMENT_NAME` | *(optional)* deployment name, default `wBDX` |

Example:

```bash
PRIVATE_KEY=0x... \
WBDX_SIGNER_PRIVATE_KEY=0x... \
WBDX_RECIPIENT=0x... WBDX_AMOUNT=12.5 \
WBDX_BELDEX_TXID=0x1111...1111 \
npx hardhat run scripts/mintWBDX.ts --network bsc-testnet
```

---

## 4. Rotate signer — step 1 (propose)

The **outgoing** committee key signs a hand‑off to the incoming signer; this opens the
challenge window (does not change the signer yet).

```bash
npx hardhat run scripts/rotateSignerWBDX.ts --network bsc-testnet
```

Required env:

| Env var | Meaning |
|---|---|
| `PRIVATE_KEY` | Gas payer (rotation is permissionless) |
| `WBDX_OUTGOING_PRIVATE_KEY` | The current/outgoing committee key that signs the hand‑off |
| `WBDX_NEW_SIGNER` | Incoming committee signer address |
| `WBDX_NEW_KEY_EPOCH` | New epoch, must be strictly greater than the current `keyEpoch` |

---

## 5. Rotate signer — step 2 (activate)

After the challenge window elapses (and if the admin has not vetoed), anyone activates the
cutover: the outgoing signer is removed and the pending signer installed.

```bash
npx hardhat run scripts/activateRotationWBDX.ts --network bsc-testnet
```

Required env:

| Env var | Meaning |
|---|---|
| `PRIVATE_KEY` | Gas payer (activation is permissionless) |

The script reads the pending state and refuses to send if there is no pending rotation, if it
was vetoed, or if the challenge window has not elapsed.

---

## Storage safety (upgrades)

wBDX is upgradeable. Verify any future implementation is storage‑compatible before upgrading
with the OpenZeppelin upgrades validator (see [`package.json`](package.json) `validate:*`
scripts for the pattern), and never reorder/insert state variables — only append after the
reserved `__gap`.

## Security note

This is unaudited, security‑critical bridge code. Before mainnet: full test coverage (mint
replay / cap boundaries / rotation races / veto timing / signature edge cases) and an
external audit. Set `WBDX_OWNER` to a real timelock multisig and `WBDX_SIGNER` to the actual
committee key — never leave them defaulted to the deployer EOA.
