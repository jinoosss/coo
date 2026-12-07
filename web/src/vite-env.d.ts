/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CHAIN_ID?: string;
  readonly VITE_RPC_URL?: string;
  readonly VITE_REALM?: string;
  readonly VITE_KEEPER_URL?: string;
  /** Canonical site origin for link URLs and link keys, e.g. https://coo.example (optional). */
  readonly VITE_SITE_ORIGIN?: string;
  readonly VITE_DEV_WALLET?: string;
  /** Highest chain gas price to send wallet transactions at, in ugnot per 1000 gas (optional). */
  readonly VITE_MAX_GAS_PRICE?: string;
}
