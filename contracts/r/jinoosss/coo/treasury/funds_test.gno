package treasury

import (
	"chain"
	"chain/banker"
	"math"
	"strings"
	"testing"

	"gno.land/p/nt/uassert/v0"
	"gno.land/r/demo/defi/foo20"
)

const fooKey = "gno.land/r/demo/defi/foo20.FOO"

func ugnotOf(account address) int64 {
	return banker.NewReadonlyBanker().GetCoin(account, Denom)
}

func TestDeposit(cur realm, t *testing.T) {
	testing.SetRealm(userSending(alice, chain.Coins{ugnot(1)}))
	uassert.NotAborts(t, cur, func() { Deposit(cross(cur), "") })
	testing.SetRealm(userSending(alice, chain.Coins{ugnot(50)}))
	uassert.NotAborts(t, cur, func() { Deposit(cross(cur), strings.Repeat("m", maxMemoLen)) })
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: memo is longer than 128 bytes", func() {
		Deposit(cross(cur), strings.Repeat("m", maxMemoLen+1))
	})

	testing.SetRealm(user(alice))
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: attach ugnot", func() { Deposit(cross(cur), "") })
	testing.SetRealm(userSending(alice, chain.Coins{atom(5)}))
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: only ugnot", func() { Deposit(cross(cur), "") })

	// A realm cannot record a deposit:
	// the coins attached to the outer call were not sent to the treasury.
	testing.SetRealm(codeRealmSending(callerRealmPath, chain.Coins{ugnot(5)}))
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: attach ugnot to a direct MsgCall", func() {
		Deposit(cross(cur), "")
	})
}

func TestWithdraw(cur realm, t *testing.T) {
	setManager(cur, deployer, true)
	defer setManager(cur, deployer, false)

	testing.IssueCoins(Address(), chain.Coins{ugnot(1_000)})

	balance := Balance()
	uassert.True(t, balance >= 1_000)

	testing.SetRealm(user(alice))
	uassert.AbortsContains(t, cur, "treasury: unauthorized: treasury manager only", func() {
		Withdraw(cross(cur), alice, 1, "")
	})

	testing.SetRealm(user(deployer))
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: amount must be positive", func() {
		Withdraw(cross(cur), alice, 0, "")
	})
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: amount must be positive", func() {
		Withdraw(cross(cur), alice, -1, "")
	})
	uassert.AbortsContains(t, cur, "treasury: insufficient_balance", func() {
		Withdraw(cross(cur), alice, balance+1, "")
	})
	uassert.AbortsContains(t, cur, "treasury: insufficient_balance", func() {
		Withdraw(cross(cur), alice, math.MaxInt64, "")
	})
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: memo is longer", func() {
		Withdraw(cross(cur), alice, 1, strings.Repeat("m", maxMemoLen+1))
	})
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: recipient address must be lowercase", func() {
		Withdraw(cross(cur), upperAlice, 1, "")
	})
	testing.SetRealm(userSending(deployer, chain.Coins{ugnot(1)}))
	uassert.AbortsContains(t, cur, "takes no coins", func() { Withdraw(cross(cur), alice, 1, "") })
	uassert.Equal(t, balance, Balance())

	testing.SetRealm(user(deployer))

	aliceBefore := ugnotOf(alice)
	Withdraw(cross(cur), alice, 1, strings.Repeat("m", maxMemoLen))
	uassert.Equal(t, balance-1, Balance())
	uassert.Equal(t, aliceBefore+1, ugnotOf(alice))

	// A manager may pay itself, down to the last coin.
	deployerBefore := ugnotOf(deployer)
	Withdraw(cross(cur), deployer, balance-1, "")
	uassert.Equal(t, int64(0), Balance())
	uassert.Equal(t, deployerBefore+balance-1, ugnotOf(deployer))
	uassert.AbortsContains(t, cur, "treasury: insufficient_balance: treasury holds 0 ugnot", func() {
		Withdraw(cross(cur), alice, 1, "")
	})
}

func TestWithdraw_AdminIsNotManager(cur realm, t *testing.T) {
	testing.IssueCoins(Address(), chain.Coins{ugnot(10)})

	// The access admin cannot withdraw without the manager role.
	setManager(cur, bob, true)
	testing.SetRealm(user(deployer))
	uassert.AbortsContains(t, cur, "treasury: unauthorized", func() { Withdraw(cross(cur), alice, 1, "") })

	testing.SetRealm(user(bob))
	Withdraw(cross(cur), bob, 10, "")

	// Revoking the role in the access realm stops it.
	setManager(cur, bob, false)
	testing.SetRealm(user(bob))
	uassert.AbortsContains(t, cur, "treasury: unauthorized", func() { Withdraw(cross(cur), bob, 1, "") })
}

func TestWithdrawToken(cur realm, t *testing.T) {
	setManager(cur, deployer, true)
	defer setManager(cur, deployer, false)

	testing.SetRealm(user(alice))
	foo20.Faucet(cross(cur))

	before := foo20.BalanceOf(Address())

	foo20.Transfer(cross(cur), Address(), 5_000)

	balance := foo20.BalanceOf(Address())
	uassert.Equal(t, before+5_000, balance)

	uassert.AbortsContains(t, cur, "treasury: unauthorized", func() { WithdrawToken(cross(cur), fooKey, alice, 1, "") })

	testing.SetRealm(user(deployer))
	uassert.AbortsContains(t, cur, `treasury: not_found: unknown GRC20 token "gno.land/r/x.NOPE"`, func() {
		WithdrawToken(cross(cur), "gno.land/r/x.NOPE", bob, 1, "")
	})
	uassert.AbortsContains(t, cur, "treasury: not_found", func() { WithdrawToken(cross(cur), "", bob, 1, "") })
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: amount must be positive", func() {
		WithdrawToken(cross(cur), fooKey, bob, 0, "")
	})
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: invalid recipient", func() {
		WithdrawToken(cross(cur), fooKey, invalidAddress, 1, "")
	})
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: recipient address must be lowercase", func() {
		WithdrawToken(cross(cur), fooKey, upperAlice, 1, "")
	})
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: the treasury cannot pay itself", func() {
		WithdrawToken(cross(cur), fooKey, Address(), 1, "")
	})
	uassert.AbortsContains(t, cur, "treasury: insufficient_balance", func() {
		WithdrawToken(cross(cur), fooKey, bob, balance+1, "")
	})
	testing.SetRealm(userSending(deployer, chain.Coins{ugnot(1)}))
	uassert.AbortsContains(t, cur, "takes no coins", func() { WithdrawToken(cross(cur), fooKey, bob, 1, "") })

	testing.SetRealm(user(deployer))

	bobBefore := foo20.BalanceOf(bob)
	WithdrawToken(cross(cur), fooKey, bob, 1, "ops")
	uassert.Equal(t, balance-1, foo20.BalanceOf(Address()))
	uassert.Equal(t, bobBefore+1, foo20.BalanceOf(bob))

	WithdrawToken(cross(cur), fooKey, deployer, balance-1, strings.Repeat("m", maxMemoLen))
	uassert.Equal(t, int64(0), foo20.BalanceOf(Address()))
	uassert.AbortsContains(t, cur, "treasury: insufficient_balance: treasury holds 0 "+fooKey, func() {
		WithdrawToken(cross(cur), fooKey, bob, 1, "")
	})
}
