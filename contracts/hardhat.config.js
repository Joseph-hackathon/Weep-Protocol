import "@nomicfoundation/hardhat-toolbox";
import * as dotenv from "dotenv";

dotenv.config();

const PRIVATE_KEY = process.env.PRIVATE_KEY || "0000000000000000000000000000000000000000000000000000000000000000";

const config = {
  solidity: "0.8.20",
  networks: {
    monadTestnet: {
      url: "https://testnet-rpc.monad.xyz",
      chainId: 10143,
      accounts: [PRIVATE_KEY]
    },
    // Ethereum Sepolia: the ENS + Uniswap settlement build (scripts/deploy-sepolia.js, scripts/ens-agent.js)
    sepolia: {
      url: process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com",
      chainId: 11155111,
      accounts: [PRIVATE_KEY]
    }
  },
  // Verified source on MonadVision (Sourcify; no API key needed): npx hardhat verify --network monadTestnet <address> [constructor args]
  sourcify: {
    enabled: true,
    apiUrl: "https://sourcify-api-monad.blockvision.org",
    browserUrl: "https://testnet.monadvision.com"
  },
  etherscan: { enabled: false }
};

export default config;
