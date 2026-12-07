// Package chain is a Go stub of Gno's chain stdlib (coins, events, package
// addresses) backed by gnoshim's in-memory context.
package chain

import (
	"sort"
	"strconv"
	"strings"

	"gno.land/zgnoshim"
)

type address = gnoshim.Address

// Event mirrors an emitted event (see Events).
type Event = gnoshim.Event

// Emit records an event; attrs are key/value pairs.
func Emit(typ string, attrs ...string) {
	if len(attrs)%2 != 0 {
		panic("chain.Emit: odd number of attribute strings")
	}

	gnoshim.Ctx.Events = append(gnoshim.Ctx.Events, Event{Type: typ, Attrs: append([]string(nil), attrs...)})
}

// Events returns the events emitted so far (stub-only helper).
func Events() []Event { return gnoshim.Ctx.Events }

const subRealmSep = ":"

// PackageAddress derives a package's address like the GnoVM.
func PackageAddress(pkgPath string) address { return gnoshim.PackageAddress(pkgPath) }

// DerivePkgSubAddr derives a sub-realm address.
func DerivePkgSubAddr(pkgpath, subpath string) address {
	return PackageAddress(pkgpath + subRealmSep + subpath)
}

// SplitPkgSubPath splits "<pkg>:<sub>".
func SplitPkgSubPath(p string) (host, subpath string, ok bool) {
	return strings.Cut(p, subRealmSep)
}

// DeriveStorageDepositAddr is approximated (not the VM's derivation).
func DeriveStorageDepositAddr(pkgPath string) address {
	return gnoshim.PackageAddress("storage_deposit:" + pkgPath)
}

// CoinDenom is "/" + pkgPath + ":" + coinName, as in the VM.
func CoinDenom(pkgPath, coinName string) string { return "/" + pkgPath + ":" + coinName }

// Coin holds some amount of one currency.
type Coin struct {
	Denom  string `json:"denom"`
	Amount int64  `json:"amount"`
}

// NewCoin returns a coin (panics on a negative amount).
func NewCoin(denom string, amount int64) Coin {
	if amount < 0 {
		panic("negative coin amount: " + strconv.FormatInt(amount, 10))
	}

	return Coin{denom, amount}
}

func (c Coin) String() string      { return strconv.FormatInt(c.Amount, 10) + c.Denom }
func (c Coin) IsGTE(o Coin) bool   { must(c, o); return c.Amount >= o.Amount }
func (c Coin) IsLT(o Coin) bool    { must(c, o); return c.Amount < o.Amount }
func (c Coin) IsEqual(o Coin) bool { must(c, o); return c.Amount == o.Amount }
func (c Coin) IsPositive() bool    { return c.Amount > 0 }
func (c Coin) IsNegative() bool    { return c.Amount < 0 }
func (c Coin) IsZero() bool        { return c.Amount == 0 }
func (c Coin) Add(o Coin) Coin     { must(c, o); return Coin{c.Denom, addOver(c.Amount, o.Amount)} }
func (c Coin) Sub(o Coin) Coin     { must(c, o); return Coin{c.Denom, addOver(c.Amount, -o.Amount)} }

func must(a, b Coin) {
	if a.Denom != b.Denom {
		panic("incompatible coin denominations: " + a.Denom + ", " + b.Denom)
	}
}

func addOver(a, b int64) int64 {
	c := a + b
	if (c > a) != (b > 0) {
		panic("coin add overflow/underflow")
	}

	return c
}

// Coins is a set of coins.
type Coins []Coin

// NewCoins merges duplicate denoms and sorts.
func NewCoins(coins ...Coin) Coins {
	m := map[string]int64{}
	for _, c := range coins {
		m[c.Denom] = addOver(m[c.Denom], c.Amount)
	}

	out := make(Coins, 0, len(m))
	for d, a := range m {
		out = append(out, Coin{d, a})
	}

	sort.Slice(out, func(i, j int) bool { return out[i].Denom < out[j].Denom })

	return out
}

func (cz Coins) String() string {
	parts := make([]string, len(cz))
	for i, c := range cz {
		parts[i] = c.String()
	}

	return strings.Join(parts, ",")
}

// AmountOf returns the amount of denom.
func (cz Coins) AmountOf(denom string) int64 {
	for _, c := range cz {
		if c.Denom == denom {
			return c.Amount
		}
	}

	return 0
}

// Add merges b into cz.
func (cz Coins) Add(b Coins) Coins { return NewCoins(append(append(Coins{}, cz...), b...)...) }

// IsZero reports whether all amounts are zero.
func (cz Coins) IsZero() bool {
	for _, c := range cz {
		if c.Amount != 0 {
			return false
		}
	}

	return true
}
