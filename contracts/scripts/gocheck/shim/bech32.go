package gnoshim

import "strings"

const charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"

func polymod(values []byte) uint32 {
	gen := [5]uint32{0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3}
	chk := uint32(1)

	for _, v := range values {
		b := chk >> 25
		chk = (chk&0x1ffffff)<<5 ^ uint32(v)

		for i := range 5 {
			if (b>>uint(i))&1 == 1 {
				chk ^= gen[i]
			}
		}
	}

	return chk
}

func hrpExpand(hrp string) []byte {
	out := make([]byte, 0, len(hrp)*2+1)
	for i := range len(hrp) {
		out = append(out, hrp[i]>>5)
	}

	out = append(out, 0)
	for i := range len(hrp) {
		out = append(out, hrp[i]&31)
	}

	return out
}

func convertBits(data []byte, from, to uint, pad bool) ([]byte, bool) {
	var (
		acc  uint32
		bits uint
		out  []byte
	)

	maxv := uint32(1<<to) - 1

	for _, v := range data {
		if uint32(v)>>from != 0 {
			return nil, false
		}

		acc = acc<<from | uint32(v)
		bits += from

		for bits >= to {
			bits -= to
			out = append(out, byte(acc>>bits&maxv))
		}
	}

	if pad {
		if bits > 0 {
			out = append(out, byte(acc<<(to-bits)&maxv))
		}
	} else if bits >= from || acc<<(to-bits)&maxv != 0 {
		return nil, false
	}

	return out, true
}

// bech32Decode mirrors btcutil's bech32.DecodeNoLimit + ConvertBits(5, 8,
// false), as used by the GnoVM's crypto.AddressFromBech32.
func bech32Decode(s string) (string, []byte, bool) {
	if len(s) < 8 {
		return "", nil, false
	}

	for i := range len(s) {
		if s[i] < 33 || s[i] > 126 {
			return "", nil, false
		}
	}

	lower := strings.ToLower(s)
	if lower != s && strings.ToUpper(s) != s {
		return "", nil, false
	}

	sep := strings.LastIndexByte(lower, '1')
	if sep < 1 || sep+7 > len(lower) {
		return "", nil, false
	}

	hrp := lower[:sep]
	data := make([]byte, 0, len(lower)-sep-1)

	for i := sep + 1; i < len(lower); i++ {
		d := strings.IndexByte(charset, lower[i])
		if d < 0 {
			return "", nil, false
		}

		data = append(data, byte(d))
	}

	if polymod(append(hrpExpand(hrp), data...)) != 1 {
		return "", nil, false
	}

	payload, ok := convertBits(data[:len(data)-6], 5, 8, false)

	return hrp, payload, ok
}

func bech32Encode(hrp string, payload []byte) string {
	data, _ := convertBits(payload, 8, 5, true)
	values := append(hrpExpand(hrp), data...)
	values = append(values, 0, 0, 0, 0, 0, 0)
	pm := polymod(values) ^ 1

	var b strings.Builder

	b.WriteString(hrp)
	b.WriteByte('1')

	for _, d := range data {
		b.WriteByte(charset[d])
	}

	for i := range 6 {
		b.WriteByte(charset[(pm>>(5*(5-uint(i))))&31])
	}

	return b.String()
}
