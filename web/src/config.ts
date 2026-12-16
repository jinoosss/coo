/** Build-time configuration (VITE_* env, see .env.example). */
import { parseMaxGasPrice } from './lib/maxGasPrice';
import { siteOriginOf } from './lib/siteOrigin';

const env = import.meta.env
const chainId = env.VITE_CHAIN_ID ?? 'dev'

export const config = {
  chainId,
  rpcUrl: env.VITE_RPC_URL ?? 'http://127.0.0.1:26657',
  realm: env.VITE_REALM ?? 'gno.land/r/nym-pigeon999/rc2/coo',
  keeperUrl: env.VITE_KEEPER_URL ?? 'http://127.0.0.1:8095',
  /** The site's canonical origin (VITE_SITE_ORIGIN), or null to use whatever origin serves the page. */
  siteOrigin: siteOriginOf(env.VITE_SITE_ORIGIN),
  /** Dev wallets: only when asked for, and only on the local dev chain (their mnemonics are public). */
  devWallet: env.VITE_DEV_WALLET === 'true' && chainId === 'dev',
  /** Highest chain gas price wallet transactions are sent at (VITE_MAX_GAS_PRICE, ugnot per 1000 gas, scaled by 10^6), or null for none. */
  maxGasPrice: parseMaxGasPrice(env.VITE_MAX_GAS_PRICE),
} as const
