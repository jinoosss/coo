package treasury

import (
	"chain"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

func TestBalance(t *testing.T) {
	before := Balance()

	testing.IssueCoins(Address(), chain.Coins{ugnot(3), atom(9)})
	uassert.Equal(t, before+3, Balance())
}
