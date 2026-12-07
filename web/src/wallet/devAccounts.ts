import { config } from '../config';

export interface DevAccount {
  name: string;
  address: string;
  mnemonic: string;
}

/**
 * DEV ONLY: config/dev-accounts.json, bundled only when VITE_DEV_WALLET=true,
 * and offered only on the local "dev" chain (the build also refuses a dev
 * wallet on any other chain, see lib/buildEnv.ts).
 */
export async function loadDevAccounts(): Promise<DevAccount[]> {
  if (import.meta.env.VITE_DEV_WALLET !== 'true' || !config.devWallet) return [];
  const mod = (await import('../../../config/dev-accounts.json')) as {
    default: { accounts: Record<string, { address: string; mnemonic: string }> };
  };
  return ['alice', 'bob', 'platform'].flatMap((name) => {
    const a = mod.default.accounts[name];
    return a ? [{ name, address: a.address, mnemonic: a.mnemonic }] : [];
  });
}
