package domain

import (
	"errors"
	"fmt"
	"strings"
)

// Code is a stable, machine-readable error code returned by the API.
type Code string

const (
	CodeInvalid        Code = "invalid_argument"
	CodeBadSignature   Code = "bad_signature"
	CodeNotFound       Code = "not_found"
	CodeAlreadyClaimed Code = "already_claimed"
	CodeInProgress     Code = "claim_in_progress"
	CodeInactive       Code = "inactive"
	CodeFeeTooLow      Code = "fee_too_low"
	CodeHalted         Code = "halted"
	CodeRateLimited    Code = "rate_limited"
	CodeChain          Code = "chain_error"
	CodeUnavailable    Code = "unavailable"
	CodeInternal       Code = "internal"
	CodeUnauthorized   Code = "unauthorized"
	CodeChallenge      Code = "challenge_failed"
	CodeLowBalance     Code = "keeper_low_balance"
	// CodeAssetNotServed: the keeper does not relay claims of this asset
	// (COO_ASSET_ALLOWLIST); the recipient claims with their own wallet.
	CodeAssetNotServed Code = "asset_not_served"
	// CodeRelayPaused: too many claims failed on chain (for one campaign,
	// one creator, or overall), so the keeper relays none of them for a
	// while; the recipient claims with their own wallet or tries later.
	CodeRelayPaused Code = "relay_paused"
)

// Error is a coded error.
type Error struct {
	Code    Code
	Message string
}

func (e *Error) Error() string { return string(e.Code) + ": " + e.Message }

// Errorf builds a coded error.
func Errorf(code Code, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...)}
}

// CodeOf returns the code of err (CodeInternal for uncoded errors).
func CodeOf(err error) Code {
	var e *Error
	if errors.As(err, &e) {
		return e.Code
	}

	return CodeInternal
}

// FromRealmPanic maps a "coo: <code>: <detail>" realm panic message to a
// coded error. The bool is false when msg is not a Coo panic.
func FromRealmPanic(msg string) (*Error, bool) {
	i := strings.Index(msg, "coo: ")
	if i < 0 {
		return nil, false
	}

	rest := msg[i+len("coo: "):]
	if j := strings.IndexAny(rest, "\n\"\\"); j >= 0 {
		rest = rest[:j]
	}

	code, detail, _ := strings.Cut(rest, ": ")
	if detail == "" {
		detail = code
	}

	switch code {
	case "invalid_argument":
		return Errorf(CodeInvalid, "%s", detail), true
	case "not_found":
		return Errorf(CodeNotFound, "%s", detail), true
	case "already_claimed":
		return Errorf(CodeAlreadyClaimed, "%s", detail), true
	case "bad_signature":
		return Errorf(CodeBadSignature, "%s", detail), true
	case "inactive":
		return Errorf(CodeInactive, "%s", detail), true
	case "halted":
		return Errorf(CodeHalted, "%s", detail), true
	case "unauthorized":
		return Errorf(CodeUnauthorized, "%s", detail), true
	case "rate_limited":
		return Errorf(CodeRateLimited, "%s", detail), true
	}

	return Errorf(CodeChain, "%s", rest), true
}
