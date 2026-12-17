import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { config } from '../config';
import { t } from '../i18n/core';
import { SIGN_PURPOSE, verifySignData } from '../lib/arbitrary';
import { creatorSessionMessage, newSessionNonce, SESSION_MS, sessionValid, signOutCreator, startSession, storedSession, subscribeSession } from '../lib/creatorSession';
import { useWallet } from './WalletContext';

export interface CreatorSessionState {
  /** The connected account has an open session. */
  active: boolean;
  expiresAt: number | null;
  /** Signs the sign-in message with the wallet and opens a session. */
  signIn(): Promise<void>;
  /** Ends the session and forgets the link master keys held in memory. */
  signOut(): void;
}

/** The creator session of the connected account (see lib/creatorSession). */
export function useCreatorSession(): CreatorSessionState {
  const wallet = useWallet();
  const s = useSyncExternalStore(subscribeSession, storedSession, () => null);
  const [now, setNow] = useState(() => Date.now());
  const active = sessionValid(s, config.chainId, config.realm, wallet.address, now);

  // Close it on time while the page stays open.
  useEffect(() => {
    if (!active || !s) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, s.expiresAt - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [active, s]);

  const signIn = useCallback(async () => {
    const signer = wallet.signer;
    if (!signer) throw new Error(t('creator.connectFirst'));
    const account = await signer.getAddress();
    const issuedAt = Date.now();
    const message = creatorSessionMessage({
      origin: location.origin,
      chainId: config.chainId,
      realm: config.realm,
      account,
      issuedAt,
      expiresAt: issuedAt + SESSION_MS,
      nonce: newSessionNonce(),
    });
    const req = { data: message, purpose: SIGN_PURPOSE.signIn, origin: location.origin };
    const sig = await signer.signData(req);
    if (!verifySignData(config.chainId, account, req, sig)) throw new Error(t('creator.badSignature', { addr: account }));
    startSession(config.chainId, config.realm, account, 'signature', issuedAt);
    setNow(Date.now());
  }, [wallet.signer]);

  return { active, expiresAt: active ? s!.expiresAt : null, signIn, signOut: signOutCreator };
}
