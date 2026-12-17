/**
 * Session cache of link master keys (never persisted: the master derives
 * every link of every campaign of an account).
 */
import { t } from '../i18n/core';
import { SIGN_PURPOSE, verifyArbitrary, verifySignData } from './arbitrary';
import { campaignMasterMessage, keyScheme, masterForVersion, masterMessage, signsSignData } from './linkKeys';
import { LegacySignatureUnsupported, type WalletSigner } from './signer';

const cache = new Map<string, Uint8Array>();

/**
 * The master key of a campaign's links: from the campaign's own message when
 * it has a key nonce (one signature per campaign: v4, or v3 and v2 for older
 * campaigns), else from the account-wide v1 message (campaigns made before
 * nonces). v4 signs the gno sign-data format, bound to origin (which must be
 * this page's own) and the link-keys purpose; v1 to v3 sign the legacy
 * document, which a current Adena refuses (LegacySignatureUnsupported).
 *
 * When the wallet refuses it, a v2 or v3 campaign derives from the v4
 * message of the same campaign and nonce instead, signed in the sign-data
 * format: its new links are made, and later recovered, that way, so a
 * campaign created before the change still gets links. Links made with the
 * legacy signature come back only from storage or a CSV backup then. A v1
 * campaign has no nonce of its own, so its refusal stands.
 *
 * Only the campaign's creator can derive its links: the wallet must be on
 * that account (a link made with another account's key could be registered
 * but never recovered), and the signature it returns must verify for that
 * account over the exact message (anything else would derive links that the
 * same wallet cannot derive again). origin is the site named in the message.
 */
export async function getMaster(
  signer: WalletSigner,
  chainId: string,
  realm: string,
  origin: string,
  campaign: { id: string; options: string; creator: string },
): Promise<Uint8Array> {
  const address = await signer.getAddress();
  if (address !== campaign.creator) throw new Error(t('error.notCreator', { creator: campaign.creator, addr: address }));
  // Each campaign derives with the version it was created with (v4 new, v3 to v1 older).
  const scheme = keyScheme(campaign.options);
  const key = cacheKey(chainId, realm, origin, address, campaign);
  let m = cache.get(key);
  if (!m) {
    const signDataMaster = async (nonce: string): Promise<Uint8Array> => {
      const req = { data: campaignMasterMessage(chainId, realm, address, origin, campaign.id, nonce, 4), purpose: SIGN_PURPOSE.linkKeys, origin };
      const sig = await signer.signData(req);
      if (!verifySignData(chainId, address, req, sig)) throw new Error(t('error.badKeySignature', { addr: address }));
      return masterForVersion(4, sig.signature);
    };
    if (scheme.version !== 1 && signsSignData(scheme.version)) {
      m = await signDataMaster(scheme.nonce);
    } else {
      const msg =
        scheme.version === 1 ? masterMessage(chainId, realm, address, origin) : campaignMasterMessage(chainId, realm, address, origin, campaign.id, scheme.nonce, scheme.version);
      try {
        const sig = await signer.signArbitrary(msg);
        if (!verifyArbitrary(chainId, address, msg, sig)) throw new Error(t('error.badKeySignature', { addr: address }));
        m = masterForVersion(scheme.version, sig.signature);
      } catch (e) {
        if (!(e instanceof LegacySignatureUnsupported) || scheme.version === 1) throw e;
        m = await signDataMaster(scheme.nonce);
      }
    }
    cache.set(key, m);
  }
  return m;
}

function cacheKey(chainId: string, realm: string, origin: string, address: string, campaign: { id: string; options: string }): string {
  const scheme = keyScheme(campaign.options);
  return scheme.version === 1 ? `v1|${chainId}|${realm}|${origin}|${address}` : `v${scheme.version}|${chainId}|${realm}|${origin}|${address}|${campaign.id}|${scheme.nonce}`;
}

/** Whether the master key of this campaign is at hand for address (getMaster would not ask the wallet). */
export function hasMaster(chainId: string, realm: string, origin: string, address: string, campaign: { id: string; options: string }): boolean {
  return cache.has(cacheKey(chainId, realm, origin, address, campaign));
}

/** Forgets every master key (wallet disconnected or switched). The bytes are
 * not zeroed: a page may still be deriving links with one, and zeroed bytes
 * would silently derive wrong links. */
export function clearMasters(): void {
  cache.clear();
}
