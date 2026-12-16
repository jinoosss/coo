package campaign

import (
	"strings"
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/fault/v0"
)

const (
	alice = address("g1g5x3w5gkkt8tuhuv4s9cqhwdwz9yrk95zedvjh")
	bob   = address("g1xhfpu0kgcqf549pufg9r6apx5fxyzmjrkp7mgq")
	carol = address("g1mny27n0npx8glqd5gphvp7fan0y0ypzs0kzy8f")

	// upperBob is bob in all caps: valid bech32, refused.
	upperBob = address("G1XHFPU0KGCQF549PUFG9R6APX5FXYZMJRKP7MGQ")

	startTime int64 = 1_000_000
	tokenKey        = "gno.land/r/demo/defi/foo20.FOO"
)

// expectError fails unless err is a fault error with code whose detail contains detail.
func expectError(t *testing.T, err error, code, detail string) {
	t.Helper()

	if err == nil {
		t.Fatalf("expected %s: %s, got no error", code, detail)
	}

	coded, ok := err.(*fault.Error)
	if !ok || coded.Code != code || !strings.Contains(coded.Detail, detail) {
		t.Fatalf("got %q, want %s: ...%s...", err.Error(), code, detail)
	}
}

// expectNoError fails when err is not nil.
func expectNoError(t *testing.T, err error) {
	t.Helper()

	if err != nil {
		t.Fatalf("unexpected error: %s", err.Error())
	}
}

// expectPanic fails unless run panics with a message containing detail.
func expectPanic(t *testing.T, detail string, run func()) {
	t.Helper()

	defer func() {
		recovered := recover()
		message, _ := recovered.(string)

		if recovered == nil || !strings.Contains(message, detail) {
			t.Fatalf("panic %v, want ...%s...", recovered, detail)
		}
	}()

	run()
}

// expectInt fails unless got equals want.
func expectInt(t *testing.T, want, got int64) {
	t.Helper()

	if got != want {
		t.Fatalf("got %d, want %d", got, want)
	}
}

// expectString fails unless got equals want.
func expectString(t *testing.T, want, got string) {
	t.Helper()

	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

// expectTrue fails unless condition holds.
func expectTrue(t *testing.T, condition bool, what string) {
	t.Helper()

	if !condition {
		t.Fatalf("expected %s", what)
	}
}

// newParams returns valid params of a campaign of mode with message cards of 4 chars,
// ending an hour after startTime.
func newParams(mode Mode, pot, maxClaims int64) Params {
	params := Params{
		Creator:    alice,
		Title:      "Gifts",
		Asset:      NativeDenom,
		Mode:       mode.String(),
		Pot:        pot,
		MaxClaims:  maxClaims,
		ClaimEnd:   startTime + 3600,
		CardLength: MinCardLength,
	}

	if mode == ModeShared {
		params.Gatekeeper = bob
	}

	return params
}

// mustNew creates a campaign from params at startTime.
func mustNew(t *testing.T, params Params) *Campaign {
	t.Helper()

	created, err := New(params, startTime)
	expectNoError(t, err)

	return created
}

// publicKey is a 64 char key: first, then rest repeated.
func publicKey(first, rest string) string {
	return first + strings.Repeat(rest, 63)
}

func TestNewRejectsBadParams(t *testing.T) {
	cases := []struct {
		name   string
		edit   func(params *Params)
		detail string
	}{
		{"empty creator", func(params *Params) { params.Creator = "" }, "invalid creator address"},
		{"bad creator", func(params *Params) { params.Creator = "g1nope" }, "invalid creator address"},
		{"uppercase creator", func(params *Params) { params.Creator = upperBob }, "creator address must be lowercase"},
		{"blank title", func(params *Params) { params.Title = "   " }, "title must be 1..80 bytes"},
		{"long title", func(params *Params) { params.Title = strings.Repeat("a", 81) }, "title must be 1..80 bytes"},
		{"empty asset", func(params *Params) { params.Asset = "" }, "asset must be ugnot"},
		{"bad options", func(params *Params) { params.Options = "PIN" }, "options may only contain"},
		{"no claims", func(params *Params) { params.MaxClaims = 0 }, "maxClaims must be between 1 and 10000"},
		{"negative claims", func(params *Params) { params.MaxClaims = -1 }, "maxClaims must be between 1 and 10000"},
		{"too many claims", func(params *Params) { params.MaxClaims = 10_001 }, "maxClaims must be between"},
		{"zero pot", func(params *Params) { params.Pot = 0 }, "pot must be positive"},
		{"negative pot", func(params *Params) { params.Pot = -10 }, "pot must be positive"},
		{"claim end now", func(params *Params) { params.ClaimEnd = startTime }, "claimEnd must be between"},
		{"negative card", func(params *Params) { params.CardLength = -1 }, "card length must be 0 or 40..4096"},
		{"long card", func(params *Params) { params.CardLength = 4097 }, "card length must be 0 or 40..4096"},
		{"short card", func(params *Params) { params.CardLength = MinCardLength - 1 }, "card length must be 0 or 40..4096"},
		{"unknown mode", func(params *Params) { params.Mode = "lottery" }, "mode must be fixed, sealed or shared"},
		{"uneven pot", func(params *Params) { params.Pot = 11 }, "pot must be a multiple of maxClaims in fixed mode"},
		{"gatekeeper outside shared", func(params *Params) { params.Gatekeeper = bob }, "only used in shared mode"},
	}

	for _, testCase := range cases {
		params := newParams(ModeFixed, 10, 2)
		testCase.edit(&params)

		_, err := New(params, startTime)
		if err == nil {
			t.Fatalf("%s: expected an error", testCase.name)
		}

		expectError(t, err, fault.CodeInvalidArgument, testCase.detail)
	}
}

func TestNewMaxClaimsBounds(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 1, 1))
	expectInt(t, 1, created.MaxClaims)
	expectInt(t, 1, created.AmountPerClaim)

	created = mustNew(t, newParams(ModeFixed, 10_000, 10_000))
	expectInt(t, 10_000, created.MaxClaims)

	_, err := New(newParams(ModeFixed, 10_001, 10_001), startTime)
	expectError(t, err, fault.CodeInvalidArgument, "maxClaims must be between 1 and 10000")

	_, err = New(newParams(ModeFixed, 1, 0), startTime)
	expectError(t, err, fault.CodeInvalidArgument, "maxClaims must be between 1 and 10000")
}

func TestNewPotBoundaries(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, maxInt64, 1))
	expectInt(t, maxInt64, created.AmountPerClaim)
	expectInt(t, maxInt64, created.GiftReserve)

	// MaxInt64 is odd but a multiple of 7.
	created = mustNew(t, newParams(ModeShared, maxInt64, 7))
	expectInt(t, maxInt64/7, created.AmountPerClaim)

	_, err := New(newParams(ModeFixed, maxInt64, 2), startTime)
	expectError(t, err, fault.CodeInvalidArgument, "multiple of maxClaims in fixed mode")

	_, err = New(newParams(ModeShared, 9, 2), startTime)
	expectError(t, err, fault.CodeInvalidArgument, "multiple of maxClaims in shared mode")

	created = mustNew(t, newParams(ModeSealed, 3, 3))
	expectInt(t, 0, created.AmountPerClaim)

	created = mustNew(t, newParams(ModeSealed, 10, 3))
	expectInt(t, 0, created.AmountPerClaim)

	_, err = New(newParams(ModeSealed, 2, 3), startTime)
	expectError(t, err, fault.CodeInvalidArgument, "at least 1 per link in sealed mode")
}

func TestNewSharedGatekeeper(t *testing.T) {
	params := newParams(ModeShared, 4, 4)
	params.Gatekeeper = ""

	_, err := New(params, startTime)
	expectError(t, err, fault.CodeInvalidArgument, "shared mode needs a gatekeeper")

	params.Gatekeeper = "g1nope"

	_, err = New(params, startTime)
	expectError(t, err, fault.CodeInvalidArgument, "shared mode needs a gatekeeper")

	params.Gatekeeper = upperBob

	_, err = New(params, startTime)
	expectError(t, err, fault.CodeInvalidArgument, "gatekeeper address must be lowercase")

	params.Gatekeeper = bob
	created := mustNew(t, params)
	expectString(t, bob.String(), created.Gatekeeper.String())
}

func TestNewBuildsCampaign(t *testing.T) {
	params := newParams(ModeFixed, 10, 2)
	params.Title = "  Hi \t\n"
	params.Options = "pin"
	params.Asset = tokenKey
	params.CardLength = 0

	created := mustNew(t, params)
	expectInt(t, 0, int64(created.ID))
	expectString(t, alice.String(), created.Creator.String())
	expectString(t, "Hi", created.Title)
	expectString(t, tokenKey, created.Asset)
	expectString(t, ModeFixed.String(), created.Mode.String())
	expectString(t, "pin", created.Options)
	expectInt(t, 10, created.Pot)
	expectInt(t, 5, created.AmountPerClaim)
	expectInt(t, 2, created.MaxClaims)
	expectInt(t, 0, int64(created.CardLength))
	expectInt(t, 10, created.GiftReserve)
	expectInt(t, startTime, created.CreatedAt)
	expectInt(t, startTime+3600, created.ClaimEnd)
	expectTrue(t, created.ShardDepth == 0 && !created.Paused && !created.Closed && !created.Purged, "a fresh campaign")
	expectInt(t, 0, created.LinkCount+created.RevokedCount+created.ClaimedCount+created.ClaimedAmount)
}

func TestNewModes(t *testing.T) {
	for _, mode := range []Mode{ModeFixed, ModeSealed, ModeShared} {
		created := mustNew(t, newParams(mode, 12, 4))
		expectString(t, mode.String(), created.Mode.String())
	}

	for _, name := range []string{"", "Fixed", "SEALED", " shared", "shared ", "lottery"} {
		params := newParams(ModeFixed, 12, 4)
		params.Mode = name

		_, err := New(params, startTime)
		expectError(t, err, fault.CodeInvalidArgument, "mode must be fixed, sealed or shared")
	}
}

func TestCheckMode(t *testing.T) {
	fixed := &Campaign{Mode: ModeFixed, Pot: 12, MaxClaims: 4}
	expectNoError(t, fixed.checkMode())

	fixed.Pot = 13
	expectError(t, fixed.checkMode(), fault.CodeInvalidArgument, "multiple of maxClaims in fixed mode")

	shared := &Campaign{Mode: ModeShared, Pot: 12, MaxClaims: 4, Gatekeeper: bob}
	expectNoError(t, shared.checkMode())

	shared.Pot = 13
	expectError(t, shared.checkMode(), fault.CodeInvalidArgument, "multiple of maxClaims in shared mode")

	sealed := &Campaign{Mode: ModeSealed, Pot: 4, MaxClaims: 4}
	expectNoError(t, sealed.checkMode())

	sealed.Pot = 3
	expectError(t, sealed.checkMode(), fault.CodeInvalidArgument, "at least 1 per link")

	unknown := &Campaign{Mode: "lottery", Pot: 12, MaxClaims: 4}
	expectError(t, unknown.checkMode(), fault.CodeInvalidArgument, "mode must be fixed, sealed or shared")
}

func TestCheckModeGatekeeper(t *testing.T) {
	expectNoError(t, (&Campaign{Mode: ModeShared, Pot: 1, MaxClaims: 1, Gatekeeper: bob}).checkMode())
	expectNoError(t, (&Campaign{Mode: ModeFixed, Pot: 1, MaxClaims: 1}).checkMode())
	expectNoError(t, (&Campaign{Mode: ModeSealed, Pot: 1, MaxClaims: 1}).checkMode())
	expectError(t, (&Campaign{Mode: ModeShared, Pot: 1, MaxClaims: 1}).checkMode(), fault.CodeInvalidArgument,
		"needs a gatekeeper")
	expectError(t, (&Campaign{Mode: ModeShared, Pot: 1, MaxClaims: 1, Gatekeeper: "g1nope"}).checkMode(),
		fault.CodeInvalidArgument, "needs a gatekeeper")
	expectError(t, (&Campaign{Mode: ModeSealed, Pot: 1, MaxClaims: 1, Gatekeeper: bob}).checkMode(),
		fault.CodeInvalidArgument, "only used in shared mode")
	expectError(t, (&Campaign{Mode: ModeFixed, Pot: 1, MaxClaims: 1, Gatekeeper: "g1nope"}).checkMode(),
		fault.CodeInvalidArgument, "only used in shared mode")
}

func TestModeString(t *testing.T) {
	expectString(t, "fixed", ModeFixed.String())
	expectString(t, "sealed", ModeSealed.String())
	expectString(t, "shared", ModeShared.String())
}

func TestStatusString(t *testing.T) {
	expectString(t, "active", StatusActive.String())
	expectString(t, "paused", StatusPaused.String())
	expectString(t, "expired", StatusExpired.String())
	expectString(t, "closed", StatusClosed.String())
}

func TestStatusTransitions(t *testing.T) {
	created := mustNew(t, newParams(ModeFixed, 10, 2))
	claimEnd := created.ClaimEnd

	expectString(t, "active", created.Status(startTime).String())
	expectString(t, "active", created.Status(claimEnd-1).String())
	expectString(t, "expired", created.Status(claimEnd).String())
	expectString(t, "expired", created.Status(maxInt64).String())

	created.Paused = true
	expectString(t, "paused", created.Status(claimEnd-1).String())
	expectString(t, "expired", created.Status(claimEnd).String())

	created.Closed = true
	expectString(t, "closed", created.Status(claimEnd-1).String())
	expectString(t, "closed", created.Status(claimEnd).String())
}

func TestLimits(t *testing.T) {
	expectInt(t, 10_000, MaxLinksPerCampaign)
	expectInt(t, 200, MaxLinksPerCall)
	expectInt(t, 80, MaxTitleLength)
	expectInt(t, 64, MaxOptionsLength)
	expectInt(t, 128, MaxAssetLength)
	expectInt(t, 60, MinClaimWindowSeconds)
	expectInt(t, 31_622_400, MaxClaimWindowSeconds)
	// Sequence numbers are stored as 6 hex chars.
	expectInt(t, 0xffffff, MaxSequence)
	expectTrue(t, MaxSequence+1 >= MaxLinksPerCampaign, "room for every gift's link")
	expectTrue(t, DefaultCardLength > 0 && DefaultCardLength <= MaxCardLength, "a valid default card length")
	expectNoError(t, ValidateCardLength(DefaultCardLength))
	expectNoError(t, ValidateAssetKey(NativeDenom))
}

// titleError is the error of a campaign titled title.
func titleError(title string) error {
	return (&Campaign{Title: title}).checkTitle()
}

// optionsError is the error of a campaign with options.
func optionsError(options string) error {
	return (&Campaign{Options: options}).checkOptions()
}

func TestCheckTitleLength(t *testing.T) {
	expectError(t, titleError(""), fault.CodeInvalidArgument, "title must be 1..80 bytes")
	expectNoError(t, titleError("a"))
	expectNoError(t, titleError(strings.Repeat("a", 80)))
	expectError(t, titleError(strings.Repeat("a", 81)), fault.CodeInvalidArgument, "title must be 1..80 bytes")
	// The bound is in bytes: 20 four-byte runes fit, 21 do not.
	expectNoError(t, titleError(strings.Repeat("👋", 20)))
	expectError(t, titleError(strings.Repeat("👋", 21)), fault.CodeInvalidArgument, "1..80 bytes")
}

func TestCheckTitleCharacters(t *testing.T) {
	expectNoError(t, titleError("Hi 👋 ~"))

	for _, title := range []string{"a\x00b", "a\tb", "a\nb", "a\x1fb", "a\x7fb", "a\u0080b", "a\u0085b", "a\u009fb"} {
		expectError(t, titleError(title), fault.CodeInvalidArgument, "must not contain control characters")
	}

	for _, title := range []string{"a\u202ab", "a\u202eb", "a\u2066b", "a\u2069b"} {
		expectError(t, titleError(title), fault.CodeInvalidArgument,
			"must not contain bidirectional control characters")
	}

	// Their neighbors are fine
	// (non-breaking space, LRM, narrow NBSP, invisible separator, inhibit symmetric swapping).
	for _, title := range []string{"a\u00a0b", "a\u200eb", "a\u202fb", "a\u2063b", "a\u206ab"} {
		expectNoError(t, titleError(title))
	}

	for _, title := range []string{"\xff", "a\xe2\x82", "\xc0\xaf"} {
		expectError(t, titleError(title), fault.CodeInvalidArgument, "title must be valid UTF-8")
	}
}

func TestCheckOptionsLength(t *testing.T) {
	expectNoError(t, optionsError(""))
	expectNoError(t, optionsError(strings.Repeat("a", 64)))
	expectError(t, optionsError(strings.Repeat("a", 65)), fault.CodeInvalidArgument, "at most 64 chars")
}

func TestCheckOptionsCharacters(t *testing.T) {
	expectNoError(t, optionsError("az09,=-"))
	expectNoError(t, optionsError("pin,x=1,mode-a"))

	// Neighbors of each allowed range, and other punctuation.
	for _, options := range []string{"`", "{", "/", ":", "A", "Z", " ", "_", ".", "+", "<", ">", "é", "\x00"} {
		expectError(t, optionsError(options), fault.CodeInvalidArgument, "options may only contain a-z 0-9 , = -")
	}
}

func TestValidateCardLength(t *testing.T) {
	expectError(t, ValidateCardLength(-1), fault.CodeInvalidArgument, "card length must be 0 or 40..4096")
	expectNoError(t, ValidateCardLength(0))
	expectError(t, ValidateCardLength(1), fault.CodeInvalidArgument, "card length must be 0 or 40..4096")
	expectError(t, ValidateCardLength(MinCardLength-1), fault.CodeInvalidArgument, "card length must be 0 or 40..4096")
	expectNoError(t, ValidateCardLength(MinCardLength))
	expectNoError(t, ValidateCardLength(4096))
	expectError(t, ValidateCardLength(4097), fault.CodeInvalidArgument, "card length must be 0 or 40..4096")
}
