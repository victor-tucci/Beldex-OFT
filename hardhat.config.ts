// Get the environment configuration from .env file
//
// To make use of automatic environment setup:
// - Duplicate .env.example file and name it .env
// - Fill in the environment variables
import 'dotenv/config'

import 'hardhat-deploy'
import 'hardhat-contract-sizer'
import '@nomiclabs/hardhat-ethers'
import '@layerzerolabs/toolbox-hardhat'
import "@nomicfoundation/hardhat-verify";
import "@openzeppelin/hardhat-upgrades";

import { HardhatUserConfig, HttpNetworkAccountsUserConfig } from 'hardhat/types'

import { EndpointId } from '@layerzerolabs/lz-definitions'

import './type-extensions'
import './tasks/sendOFT'

// Set your preferred authentication method
//
// If you prefer using a mnemonic, set a MNEMONIC environment variable
// to a valid mnemonic
const MNEMONIC = process.env.MNEMONIC

// If you prefer to be authenticated using a private key, set a PRIVATE_KEY environment variable
const PRIVATE_KEY = process.env.PRIVATE_KEY

const PRIVATE_KEY_BASE = process.env.PRIVATE_KEY_BASE

const accounts: HttpNetworkAccountsUserConfig | undefined = MNEMONIC
    ? { mnemonic: MNEMONIC }
    : PRIVATE_KEY
      ? [PRIVATE_KEY]
      : undefined


console.log(`Using accounts config: ${accounts != null ? JSON.stringify(accounts) : 'none'}`)

if (accounts == null) {
    console.warn(
        'Could not find MNEMONIC or PRIVATE_KEY environment variables. It will not be possible to execute transactions in your example.'
    )
}

const config: HardhatUserConfig = {
    paths: {
        cache: 'cache/hardhat',
    },
    solidity: {
        compilers: [
            {
                version: '0.8.22',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 200,
                    },
                },
            },
        ],
    },
    networks: {
        // 'base-sepolia-testnet': {
        //     eid: EndpointId.BASESEP_V2_TESTNET,
        //     url: process.env.RPC_URL_BASE_SEPOLIA || 'https://base-sepolia.gateway.tenderly.co',
        //     accounts,
        //     safeConfig: {
        //         safeUrl: 'https://api.safe.global/tx-service/basesep', // URL of the Safe Transaction Service for the network
        //         safeAddress: '0xd94903fAd9510228094b9c81Db9BBb2d2351B547' // Address of the Safe wallet for the network
        //     },
        // },
        // 'sepolia-testnet': {
        //     eid: EndpointId.SEPOLIA_V2_TESTNET,
        //     url: process.env.RPC_URL_BASE_SEPOLIA || 'https://ethereum-sepolia-rpc.publicnode.com',
        //     accounts,
        //     // safeConfig: {
        //     //     safeUrl: 'https://api.safe.global/tx-service/sep', // URL of the Safe Transaction Service for the network
        //     //     safeAddress: '0xCc462b02DAa187B1d3Ba0ce823260794AD9Aaf38' // Address of the Safe wallet for the network
        //     // },
        // },
        'bsc-testnet': {
            eid: EndpointId.BSC_V2_TESTNET,
            url: process.env.RPC_URL_BSC || 'https://bsc-testnet-rpc.publicnode.com',
            accounts,
        },
        // 'polygonAmoy': {
        //     eid: EndpointId.AMOY_V2_TESTNET,
        //     url: process.env.RPC_URL_AMOY || 'https://polygon-amoy.drpc.org',
        //     accounts,
        // },
        hardhat: {
            // Need this for testing because TestHelperOz5.sol is exceeding the compiled contract size limit
            allowUnlimitedContractSize: true,
        },
    },
    namedAccounts: {
        deployer: {
            default: 0, // wallet address of index[0], of the mnemonic in .env
        },
    },
    sourcify: {
        enabled: true
    },
    etherscan: {
        apiKey: {
            "bsc-testnet": process.env.API_KEY || '', // your key from polygonscan.com
        },
        customChains: [
            {
            network: "bsc-testnet",       // must match your --network name
            chainId: 97,          // ✅ REQUIRED for V2 API
            urls: {
                apiURL: "https://api.etherscan.io/v2/api?chainid=97", // Sepolia V2 API endpoint
                browserURL: "https://sepolia.etherscan.io/"      // Explorer base URL
            },
            },
        ],
    },

}

export default config
