#!/usr/bin/env python3
"""Print the gno package address (bech32, hrp "g") for each pkg path argument.

addr = bech32("g", sha256("pkgPath:" + path)[:20])
Used to write gno modcache markers so `gno test` resolves dependencies from
$GNOROOT/examples instead of downloading them from a remote chain.
"""
import hashlib
import sys

CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def polymod(values):
    gen = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3]
    chk = 1
    for v in values:
        b = chk >> 25
        chk = (chk & 0x1FFFFFF) << 5 ^ v
        for i in range(5):
            chk ^= gen[i] if ((b >> i) & 1) else 0
    return chk


def hrp_expand(hrp):
    return [ord(x) >> 5 for x in hrp] + [0] + [ord(x) & 31 for x in hrp]


def convertbits(data, frombits, tobits):
    acc, bits, ret = 0, 0, []
    maxv = (1 << tobits) - 1
    for value in data:
        acc = (acc << frombits) | value
        bits += frombits
        while bits >= tobits:
            bits -= tobits
            ret.append((acc >> bits) & maxv)
    if bits:
        ret.append((acc << (tobits - bits)) & maxv)
    return ret


def bech32(hrp, data):
    values = convertbits(data, 8, 5)
    pm = polymod(hrp_expand(hrp) + values + [0] * 6) ^ 1
    checksum = [(pm >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + "1" + "".join(CHARSET[d] for d in values + checksum)


for path in sys.argv[1:]:
    digest = hashlib.sha256(("pkgPath:" + path).encode()).digest()[:20]
    print(bech32("g", digest))
