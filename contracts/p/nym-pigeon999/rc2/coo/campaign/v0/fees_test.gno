package campaign

import (
	"testing"

	"gno.land/p/nym-pigeon999/rc2/coo/fault/v0"
)

func TestValidateClaimFee(t *testing.T) {
	expectNoError(t, ValidateClaimFee(0))
	expectNoError(t, ValidateClaimFee(MaxClaimFee))
	expectError(t, ValidateClaimFee(-1), fault.CodeInvalidArgument, "claim fee must be 0..1000000 ugnot")
	expectError(t, ValidateClaimFee(MaxClaimFee+1), fault.CodeInvalidArgument, "claim fee must be 0..1000000 ugnot")
}

func TestClaimFees(t *testing.T) {
	params := newParams(ModeFixed, 10, 2)
	params.ClaimFee = 7

	created := mustNew(t, params)
	expectInt(t, 7, created.ClaimFee)
	expectInt(t, 14, created.FeeReserve)
	expectInt(t, 21, created.ClaimFees(3))
	expectPanic(t, "claim count out of range", func() { created.ClaimFees(-1) })
	expectPanic(t, "claim count out of range", func() { created.ClaimFees(MaxLinksPerCampaign + 1) })

	params.ClaimFee = MaxClaimFee + 1
	_, err := New(params, startTime)
	expectError(t, err, fault.CodeInvalidArgument, "claim fee must be")

	// Top-ups deposit the campaign's fee for every added gift.
	created.ApplyTopUp(1, 5, startTime)
	expectInt(t, 21, created.FeeReserve)

	created.RecordFeePaid()
	expectInt(t, 14, created.FeeReserve)

	// Close releases the unpaid fees as a refund.
	created.RecordClose(startTime, 0)
	expectInt(t, 14, created.RefundedFee)
	expectInt(t, 0, created.FeeReserve)
	expectPanic(t, "claim fee exceeds the fee reserve", created.RecordFeePaid)

	free := mustNew(t, newParams(ModeFixed, 10, 2))
	expectInt(t, 0, free.FeeReserve)
	expectPanic(t, "claim fee exceeds the fee reserve", free.RecordFeePaid)
}

func TestClaimWindow(t *testing.T) {
	shared := mustNew(t, newParams(ModeShared, 10, 10))

	expectNoError(t, shared.CheckClaimWindow(startTime, 2))
	shared.RecordWindowClaim(startTime)
	shared.RecordWindowClaim(startTime + 10)
	expectInt(t, startTime, shared.WindowStart)
	expectInt(t, 2, shared.WindowClaims)

	expectError(t, shared.CheckClaimWindow(startTime+ClaimWindowSeconds-1, 2), fault.CodeRateLimited,
		"this shared link took its 2 claims of the hour")
	expectNoError(t, shared.CheckClaimWindow(startTime+ClaimWindowSeconds-1, 3))
	expectPanic(t, "claim limit must be positive", func() { shared.CheckClaimWindow(startTime, 0) })

	// An hour after the window started, a new one opens at the next claim.
	expectNoError(t, shared.CheckClaimWindow(startTime+ClaimWindowSeconds, 2))
	shared.RecordWindowClaim(startTime + ClaimWindowSeconds)
	expectInt(t, startTime+ClaimWindowSeconds, shared.WindowStart)
	expectInt(t, 1, shared.WindowClaims)

	// Other modes have no window.
	fixed := mustNew(t, newParams(ModeFixed, 10, 2))
	expectNoError(t, fixed.CheckClaimWindow(startTime, 0))
	fixed.RecordWindowClaim(startTime)
	expectInt(t, 0, fixed.WindowClaims)
}
