package gno

import (
	"context"
	"encoding/base64"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jinoosss/coo/keeper/internal/domain"
)

func TestParseString(t *testing.T) {
	cases := map[string]string{
		`("" string)`:                    "",
		`("{\"id\":\"1\"}" string)`:      `{"id":"1"}`,
		"(\"a \\\"(x)\\\" b\" string)\n": `a "(x)" b`,
		`("caf\xc3\xa9 é" string)`:       "café é",
	}
	for raw, want := range cases {
		got, err := ParseString(raw)
		if err != nil || got != want {
			t.Errorf("%s: got %q %v, want %q", raw, got, err, want)
		}
	}

	if _, err := ParseString(`(42 int64)`); err == nil {
		t.Error("int result must not parse as string")
	}
}

func TestParseInt(t *testing.T) {
	if n, err := ParseInt("(1000 int64)\n"); err != nil || n != 1000 {
		t.Fatalf("got %d %v", n, err)
	}
}

func TestGasFeeFor(t *testing.T) {
	for _, c := range []struct {
		wanted     int64
		gas, price string
		want       string
	}{
		{20_000_000, "1000", "1ugnot", "24000ugnot"},
		{1, "1000", "1ugnot", "1ugnot"},
		{50_000_000, "1", "1ugnot", "60000000ugnot"},
	} {
		got, err := gasFeeFor(c.wanted, c.gas, c.price)
		if err != nil || got != c.want {
			t.Errorf("%+v: got %s %v", c, got, err)
		}
	}

	if _, err := gasFeeFor(1, "0", "1ugnot"); err == nil {
		t.Error("zero gas must fail")
	}
}

func TestGasPriceCheck(t *testing.T) {
	price := GasPrice{Gas: "1000", Price: "3ugnot"}

	if err := price.check(nil); err != nil {
		t.Fatalf("no cap: %v", err)
	}

	if err := price.check(big.NewRat(3, 1)); err != nil {
		t.Fatalf("at the cap: %v", err)
	}

	err := price.check(big.NewRat(5, 2))
	if domain.CodeOf(err) != domain.CodeUnavailable || !strings.Contains(err.Error(), "3.000 ugnot per 1000 gas") {
		t.Fatalf("above the cap: %v", err)
	}

	// 1ugnot per 400 gas is 2.5 per 1000.
	if err := (GasPrice{Gas: "400", Price: "1ugnot"}).check(big.NewRat(5, 2)); err != nil {
		t.Fatalf("fractional: %v", err)
	}

	bad := []GasPrice{{Gas: "1000", Price: "1uatom"}, {Gas: "0", Price: "1ugnot"}, {Gas: "x", Price: "1ugnot"}}
	for _, bad := range bad {
		if err := bad.check(big.NewRat(1, 1)); err == nil {
			t.Errorf("%+v accepted", bad)
		}
	}
}

func TestGasPricePer1000(t *testing.T) {
	for _, tc := range []struct {
		p    GasPrice
		want string
	}{
		{GasPrice{Gas: "1000", Price: "3ugnot"}, "3"},
		{GasPrice{Gas: "400", Price: "1ugnot"}, "5/2"},
		{GasPrice{Gas: "1", Price: "1ugnot"}, "1000"},
	} {
		got, err := tc.p.Per1000()
		if err != nil || got.RatString() != tc.want {
			t.Errorf("%+v: %v %v", tc.p, got, err)
		}
	}

	if _, err := (GasPrice{Gas: "1000", Price: "1uatom"}).Per1000(); err == nil {
		t.Error("another denom accepted")
	}
}

func TestGnoIOFee_CapsTheAutoPrice(t *testing.T) {
	data := base64.StdEncoding.EncodeToString([]byte(`{"gas":"1000","price":"4ugnot"}`))

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeBody(t, w, `{"result":{"response":{"ResponseBase":{"Data":"`+data+`"}}}}`)
	}))
	defer srv.Close()

	io := &gnoIO{rpc: NewRPC(srv.URL), gasFee: "auto"}
	if fee, err := io.fee(context.Background(), 1_000_000); err != nil || fee != "4800ugnot" {
		t.Fatalf("no cap: %s %v", fee, err)
	}

	io.maxGasPrice = big.NewRat(3, 1)
	if _, err := io.fee(context.Background(), 1_000_000); domain.CodeOf(err) != domain.CodeUnavailable {
		t.Fatalf("capped: %v", err)
	}

	// A fixed fee is the operator's choice: no cap.
	io.gasFee = "9ugnot"
	if fee, err := io.fee(context.Background(), 1_000_000); err != nil || fee != "9ugnot" {
		t.Fatalf("fixed: %s %v", fee, err)
	}
}

func TestGasWithMargin(t *testing.T) {
	for _, c := range []struct{ used, limit, want int64 }{
		{10_000_000, 25_000_000, 12_500_000},
		{20_000_000, 25_000_000, 24_500_000},
		{24_000_000, 25_000_000, 25_000_000},
	} {
		if got := GasWithMargin(c.used, c.limit); got != c.want {
			t.Errorf("GasWithMargin(%d, %d) = %d, want %d", c.used, c.limit, got, c.want)
		}
	}
}
