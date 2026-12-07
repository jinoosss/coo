package treasury

import (
	"chain"
	"strings"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestCheckWithdrawal(cur realm, t *testing.T) {
	uassert.NotPanics(t, cur, func() { checkWithdrawal(alice, 1, "") })
	uassert.PanicsWithMessage(t, cur, "treasury: invalid_argument: invalid recipient", func() {
		checkWithdrawal(invalidAddress, 1, "")
	})
	uassert.PanicsWithMessage(t, cur, "treasury: invalid_argument: invalid recipient", func() {
		checkWithdrawal("", 1, "")
	})
	uassert.PanicsWithMessage(t, cur, "treasury: invalid_argument: recipient address must be lowercase", func() {
		checkWithdrawal(upperAlice, 1, "")
	})
	uassert.PanicsWithMessage(t, cur, "treasury: invalid_argument: the treasury cannot pay itself", func() {
		checkWithdrawal(Address(), 1, "")
	})
	uassert.PanicsWithMessage(t, cur, "treasury: invalid_argument: amount must be positive", func() {
		checkWithdrawal(alice, 0, "")
	})
	uassert.PanicsContains(t, cur, "memo is longer", func() {
		checkWithdrawal(alice, 1, strings.Repeat("m", maxMemoLen+1))
	})
}

func TestAssertManager(cur realm, t *testing.T) {
	setManager(cur, alice, true)
	uassert.NotPanics(t, cur, func() { assertManager(alice) })
	uassert.PanicsWithMessage(t, cur, "treasury: unauthorized: treasury manager only", func() { assertManager(bob) })
	uassert.PanicsWithMessage(t, cur, "treasury: unauthorized: treasury manager only", func() { assertManager("") })
	setManager(cur, alice, false)
	uassert.PanicsContains(t, cur, "treasury: unauthorized", func() { assertManager(alice) })
}

func TestAssertNoCoins(cur realm, t *testing.T) {
	// A user call with coins is refused: they would be absorbed silently.
	testing.SetRealm(userSending(alice, chain.Coins{ugnot(1)}))
	uassert.AbortsContains(t, cur, "treasury: invalid_argument: this call takes no coins", func() {
		Withdraw(cross(cur), alice, 1, "")
	})

	// Zero-amount coins count as none.
	testing.SetRealm(userSending(alice, chain.Coins{ugnot(0)}))
	uassert.AbortsContains(t, cur, "treasury: unauthorized", func() { Withdraw(cross(cur), alice, 1, "") })

	// A realm caller never attaches the user's coins to this call.
	testing.SetRealm(codeRealmSending(callerRealmPath, chain.Coins{ugnot(1)}))
	uassert.AbortsContains(t, cur, "treasury: unauthorized", func() { Withdraw(cross(cur), alice, 1, "") })
}

func TestCheckMemo(cur realm, t *testing.T) {
	uassert.NotPanics(t, cur, func() { checkMemo("") })
	uassert.NotPanics(t, cur, func() { checkMemo(strings.Repeat("m", maxMemoLen)) })
	uassert.PanicsWithMessage(t, cur, "treasury: invalid_argument: memo is longer than 128 bytes", func() {
		checkMemo(strings.Repeat("m", maxMemoLen+1))
	})
	// The limit is in bytes: 43 three-byte runes are 129 bytes.
	uassert.PanicsContains(t, cur, "memo is longer", func() { checkMemo(strings.Repeat("가", 43)) })
}
