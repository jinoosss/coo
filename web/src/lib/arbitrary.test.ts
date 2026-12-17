import { describe, expect, it } from 'vitest';

import { arbitrarySignBytes, makeSignDataDoc, SIGN_PURPOSE, verifyArbitrary, verifySignData } from './arbitrary';
import { utf8Decode } from './bytes';
import { MnemonicSigner } from './mnemonicSigner';

// gnoland's test1 key, and the vectors tm2 `std` pins for the sign-data format
// (gnolang/gno#6322), as adena-module's sign-arbitrary.spec.ts checks them.
const MNEMONIC = 'source bonus chronic canvas draft south burst lottery vacant surface solve popular case indicate oppose farm nothing bullet exhibit title speed wink action roast';
const SIGNER = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const CHAIN = 'gnoland-1';
const REQ = { origin: 'https://gno.land', purpose: 'auth/SignIn' };
const VECTORS = [
  {
    data: 'hello',
    payload:
      '{"account_number":"0","chain_id":"gnoland-1","fee":{"amount":[],"gas":"0"},"memo":"",' +
      '"msgs":[{"type":"sign/MsgSignData","value":{"data":"hello","origin":"https://gno.land",' +
      '"purpose":"auth/SignIn","signer":"g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"}}],"sequence":"0"}',
    signature: '/MurcSWJpSzxdBDx+lwL4Ldo/n2J7NQ7vywYD1/qj7MSZ0Ms5QJ1E/xami0mU/EETYdC5BQDGJCUf/EhHJSAdw==',
  },
  {
    data: 'Sign in to Gnoland · 서명 · 🔑',
    payload:
      '{"account_number":"0","chain_id":"gnoland-1","fee":{"amount":[],"gas":"0"},"memo":"",' +
      '"msgs":[{"type":"sign/MsgSignData","value":{"data":"Sign in to Gnoland · 서명 · 🔑",' +
      '"origin":"https://gno.land","purpose":"auth/SignIn","signer":"g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"}}],"sequence":"0"}',
    signature: 'qU9OIY0id/n22g621wUo3iyrrBtrgk28AGFii7jQrUU+/YwPWcajzX12ZuyL2CUmY62606/1cT7Gs4K+tnx/Ug==',
  },
  {
    data: 'Sign in to <gno.land> & "Gnoland"\npath: C:\\gno\nnonce: 9UQVko4o',
    payload:
      '{"account_number":"0","chain_id":"gnoland-1","fee":{"amount":[],"gas":"0"},"memo":"",' +
      '"msgs":[{"type":"sign/MsgSignData","value":{"data":"Sign in to \\u003cgno.land\\u003e \\u0026 \\"Gnoland\\"\\npath: C:\\\\gno\\nnonce: 9UQVko4o",' +
      '"origin":"https://gno.land","purpose":"auth/SignIn","signer":"g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"}}],"sequence":"0"}',
    signature: 'hcquZkFbTSN9W0whGiNUA5ZRBVbpkYa+BmEUN08dpvdo7atfbCagVaNCZvZ9595xmtuM3fCntIwg+aAGBvTXFw==',
  },
];

const test1 = () => MnemonicSigner.fromMnemonic('test1', MNEMONIC, CHAIN, 'http://127.0.0.1:1');

describe('sign-data documents', () => {
  it.each(VECTORS)('match the tm2 payload and signature for $data', async ({ data, payload, signature }) => {
    expect(utf8Decode(arbitrarySignBytes(makeSignDataDoc(CHAIN, SIGNER, { data, ...REQ })))).toBe(payload);
    const signer = await test1();
    expect(signer.address).toBe(SIGNER);
    const sig = await signer.signData({ data, ...REQ });
    expect(sig.signature).toBe(signature);
    expect(verifySignData(CHAIN, SIGNER, { data, ...REQ }, sig)).toBe(true);
  });

  it('bind the chain, origin, purpose and text', async () => {
    const signer = await test1();
    const req = { data: 'hello', ...REQ };
    const sig = await signer.signData(req);
    expect(verifySignData('test11', SIGNER, req, sig)).toBe(false);
    expect(verifySignData(CHAIN, SIGNER, { ...req, origin: 'https://gno.land.example' }, sig)).toBe(false);
    expect(verifySignData(CHAIN, SIGNER, { ...req, purpose: SIGN_PURPOSE.linkKeys }, sig)).toBe(false);
    expect(verifySignData(CHAIN, SIGNER, { ...req, data: 'hello!' }, sig)).toBe(false);
  });

  it('never pass for the legacy document, nor the other way round', async () => {
    const signer = await test1();
    const legacy = await signer.signArbitrary('hello');
    expect(verifyArbitrary(CHAIN, SIGNER, 'hello', legacy)).toBe(true);
    expect(verifySignData(CHAIN, SIGNER, { data: 'hello', ...REQ }, legacy)).toBe(false);
    expect(verifyArbitrary(CHAIN, SIGNER, 'hello', await signer.signData({ data: 'hello', ...REQ }))).toBe(false);
  });

  it('name purposes Adena accepts', () => {
    for (const p of Object.values(SIGN_PURPOSE)) expect(p).toMatch(/^[A-Za-z0-9._/-]{1,64}$/);
  });
});
