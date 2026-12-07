package domain

import (
	"strings"
	"testing"
)

func TestValidCard(t *testing.T) {
	for _, ok := range []string{"", "QUJDREVG", "a-b_c....", strings.Repeat("A", MaxCardLen)} {
		if !ValidCard(ok) {
			t.Errorf("%q refused", ok)
		}
	}

	for _, bad := range []string{"QUJD=", "a b", "<script>", "\xff", "\"x\"", "é", strings.Repeat("A", MaxCardLen+1)} {
		if ValidCard(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
}
