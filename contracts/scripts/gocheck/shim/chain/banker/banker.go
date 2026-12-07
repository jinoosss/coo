// Package banker is a Go stub of Gno's chain/banker over gnoshim balances.
package banker

import (
	"gno.land/zgnoshim"
	"gno.land/zgnoshim/chain"
)

type (
	address = gnoshim.Address
	realm   = gnoshim.Realm
)

// BankerType mirrors the VM banker types.
type BankerType uint8

const (
	BankerTypeReadonly BankerType = iota
	BankerTypeOriginSend
	BankerTypeRealmSend
	BankerTypeRealmIssue
)

func (b BankerType) String() string {
	return [...]string{"Readonly", "OriginSend", "RealmSend", "RealmIssue"}[b]
}

// Banker mirrors the VM banker interface.
type Banker interface {
	GetCoins(addr address) (dst chain.Coins)
	GetCoin(addr address, denom string) int64
	SendCoins(from, to address, amt chain.Coins)
	TotalCoin(denom string) int64
	IssueCoin(addr address, denom string, amount int64)
	RemoveCoin(addr address, denom string, amount int64)
}

type banker struct {
	bt    BankerType
	owner address
}

// NewReadonlyBanker returns a read-only banker.
func NewReadonlyBanker() Banker { return banker{bt: BankerTypeReadonly} }

// NewBanker returns a banker acting for rlm.
func NewBanker(bt BankerType, rlm realm) Banker {
	if bt != BankerTypeReadonly && (rlm == nil || !rlm.IsCurrent()) {
		panic("banker: realm argument must be the current realm")
	}

	b := banker{bt: bt}
	if rlm != nil {
		b.owner = rlm.Address()
	}

	return b
}

// IsCanonical reports whether b is a stub banker.
func IsCanonical(b Banker) bool { _, ok := b.(banker); return ok }

func (b banker) GetCoins(addr address) chain.Coins {
	var out chain.Coins
	for d, a := range gnoshim.Ctx.Balances[addr] {
		out = append(out, chain.Coin{Denom: d, Amount: a})
	}

	return chain.NewCoins(out...)
}

func (b banker) GetCoin(addr address, denom string) int64 { return gnoshim.Balance(addr, denom) }

func (b banker) SendCoins(from, to address, amt chain.Coins) {
	if b.bt == BankerTypeReadonly {
		panic("banker: readonly banker cannot send coins")
	}

	if b.bt == BankerTypeRealmSend && from != b.owner {
		panic("banker: can only send coins from realm that created banker " +
			string(b.owner) + ", not " + string(from))
	}

	for _, c := range amt {
		gnoshim.AddBalance(from, c.Denom, -c.Amount)
		gnoshim.AddBalance(to, c.Denom, c.Amount)
	}
}

func (b banker) TotalCoin(denom string) int64 {
	var t int64
	for _, m := range gnoshim.Ctx.Balances {
		t += m[denom]
	}

	return t
}

func (b banker) IssueCoin(addr address, denom string, amount int64) {
	if b.bt != BankerTypeRealmIssue {
		panic("banker: cannot issue coins")
	}

	gnoshim.AddBalance(addr, denom, amount)
}

func (b banker) RemoveCoin(addr address, denom string, amount int64) {
	if b.bt != BankerTypeRealmIssue {
		panic("banker: cannot remove coins")
	}

	gnoshim.AddBalance(addr, denom, -amount)
}
