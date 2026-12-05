import hre from "hardhat";
import { mkdirSync, writeFileSync } from "node:fs";

/**
 * Deploys Weep on Ethereum Sepolia, settling in USDC (Circle's Sepolia USDC, 6 decimals) unless PAYOUT_TOKEN says
 * otherwise. Same contracts and fees as Monad, a different payout token:
 *   WeepPay   — one payment to many people; Weep's fee 0.3% (30 bps), paid on top by the sender
 *   WeepPools — a tip pool for every business; fee 0.5% (50 bps) on tips
 *
 *   FEE_RECIPIENT=0x… npx hardhat run scripts/deploy-sepolia.js --network sepolia
 *
 * Needs PRIVATE_KEY (the deployer, with a little Sepolia ETH) in contracts/.env. FEE_RECIPIENT should be one of the
 * settlement agent's accounts, so its ENS name can prove where Weep's fee goes (scripts/ens-agent.js).
 */
const PAYOUT_TOKEN = process.env.PAYOUT_TOKEN || "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const PAY_FEE_BPS = 30;
const TIP_FEE_BPS = 50;

async function main() {
  if (hre.network.config.chainId !== 11155111) throw new Error("Run with --network sepolia");
  const feeRecipient = process.env.FEE_RECIPIENT;
  if (!feeRecipient || !hre.ethers.isAddress(feeRecipient)) throw new Error("Set FEE_RECIPIENT to the address that should receive Weep's fees.");
  const [deployer] = await hre.ethers.getSigners();
  const token = await hre.ethers.getContractAt(["function symbol() view returns (string)", "function decimals() view returns (uint8)"], PAYOUT_TOKEN);
  const [symbol, decimals] = await Promise.all([token.symbol(), token.decimals()]);
  console.log("Deploying from:", deployer.address, "·", hre.ethers.formatEther(await hre.ethers.provider.getBalance(deployer.address)), "ETH");
  console.log("Payout token:  ", PAYOUT_TOKEN, `(${symbol}, ${decimals} decimals)`);
  console.log("Fee recipient: ", feeRecipient);

  const pay = await (await hre.ethers.getContractFactory("WeepPay")).deploy(PAYOUT_TOKEN, PAY_FEE_BPS, feeRecipient);
  await pay.waitForDeployment();
  const pools = await (await hre.ethers.getContractFactory("WeepPools")).deploy(PAYOUT_TOKEN, TIP_FEE_BPS, feeRecipient);
  await pools.waitForDeployment();
  const [payAt, poolsAt] = [await pay.getAddress(), await pools.getAddress()];

  // A record reviewers (and scripts/ens-agent.js) can read: what was deployed, where, and with which token
  const record = {
    network: "sepolia",
    chainId: 11155111,
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    payoutToken: { address: PAYOUT_TOKEN, symbol, decimals: Number(decimals) },
    feeRecipient,
    WeepPay: { address: payAt, feeBps: PAY_FEE_BPS, tx: pay.deploymentTransaction()?.hash ?? null },
    WeepPools: { address: poolsAt, feeBps: TIP_FEE_BPS, tx: pools.deploymentTransaction()?.hash ?? null },
  };
  mkdirSync("deployments", { recursive: true });
  writeFileSync("deployments/sepolia.json", JSON.stringify(record, null, 2) + "\n");
  console.log("\nSaved deployments/sepolia.json");

  console.log("\nSet these on the Sepolia deployment (Vercel), then redeploy:\n");
  console.log("NEXT_PUBLIC_NETWORK=sepolia");
  console.log(`NEXT_PUBLIC_WEEP_PAY=${payAt}`);
  console.log(`NEXT_PUBLIC_WEEP_POOLS=${poolsAt}`);
  console.log(`NEXT_PUBLIC_PAYOUT_TOKEN=${PAYOUT_TOKEN}`);
  console.log(`NEXT_PUBLIC_PAYOUT_DECIMALS=${decimals}`);
  console.log(`NEXT_PUBLIC_PAYOUT_SYMBOL=${symbol}`);
  console.log("\nOn Etherscan:\n");
  console.log(`https://sepolia.etherscan.io/address/${payAt}`);
  console.log(`https://sepolia.etherscan.io/address/${poolsAt}`);
  console.log("\nNext: scripts/ens-agent.js publishes the settlement agent's ENS identity.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
