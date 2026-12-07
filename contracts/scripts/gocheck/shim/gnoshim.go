// Package gnoshim provides Go stand-ins for the Gno builtins (address,
// realm, cross, revive, istypednil) and the in-memory chain state behind the
// chain/... and testing stubs. It is copied into the temporary Go module
// built by gocheck.py and is never linted or reported on.
package gnoshim

import (
	"crypto/sha256"
	"reflect"
	"runtime"
	"strings"
)

// Address mirrors Gno's builtin address type.
type Address string

// String returns the bech32 string.
func (a Address) String() string { return string(a) }

// IsValid reports whether a is a bech32 address with prefix "g" and a
// 20-byte payload (same rule as the GnoVM's native address.IsValid).
func (a Address) IsValid() bool {
	hrp, data, ok := bech32Decode(string(a))

	return ok && hrp == "g" && len(data) == 20
}

// Realm mirrors Gno's builtin realm interface.
type Realm interface {
	Address() Address
	PkgPath() string
	Previous() Realm
	IsCode() bool
	IsUser() bool
	IsUserCall() bool
	IsUserRun() bool
	IsEphemeral() bool
	IsCurrent() bool
	Sub(subpath string) Realm
	Subpath() string
	String() string
}

// Frame is the concrete realm value handed to crossing functions.
type Frame struct {
	Addr Address
	Path string
	Prev Realm
	test bool
	// For cross(): the callee is resolved lazily from the call stack.
	depth int
}

func (f *Frame) resolve() {
	if f.depth == 0 {
		return
	}

	depth := f.depth
	f.depth = 0

	frames := stack(2)
	// frames[len-depth] is the function that evaluated cross(...); the
	// crossing function it called sits right above it.
	if i := len(frames) - depth - 1; i >= 0 && i < len(frames) {
		if p := funcPkg(frames[i]); p != "" {
			f.Path, f.Addr = p, PackageAddress(p)
		}
	}
}

func (f *Frame) Address() Address { f.resolve(); return f.Addr }
func (f *Frame) PkgPath() string  { f.resolve(); return f.Path }

func (f *Frame) Previous() Realm {
	if f.Prev == nil {
		return &Frame{}
	}

	return f.Prev
}

func (f *Frame) IsCode() bool      { return f.PkgPath() != "" }
func (f *Frame) IsUser() bool      { return f.PkgPath() == "" }
func (f *Frame) IsUserCall() bool  { return f.PkgPath() == "" }
func (f *Frame) IsUserRun() bool   { return false }
func (f *Frame) IsEphemeral() bool { return false }
func (f *Frame) IsCurrent() bool   { return true }
func (f *Frame) Subpath() string   { return "" }

func (f *Frame) Sub(subpath string) Realm {
	p := f.PkgPath() + ":" + subpath

	return &Frame{Addr: PackageAddress(p), Path: p, Prev: f.Prev}
}

func (f *Frame) String() string {
	f.resolve()

	if f.Path == "" {
		return "UserRealm{ " + string(f.Addr) + " }"
	}

	return "CodeRealm{ " + string(f.Addr) + ", " + f.Path + " }"
}

// State is the simulated chain context shared by the stubs.
type State struct {
	Caller     *Frame // set by testing.SetRealm; nil = the test realm
	OriginSend map[string]int64
	SendOrder  []string
	Height     int64
	Time       int64 // unix seconds
	ChainID    string
	Balances   map[Address]map[string]int64
	Events     []Event
}

// Event is one chain.Emit call.
type Event struct {
	Type  string
	Attrs []string
}

// Ctx is the global simulated context (defaults match `gno test`).
var Ctx = &State{Height: 123, Time: 1234567890, ChainID: "dev", Balances: map[Address]map[string]int64{}}

// PackageAddress derives a package's address like the GnoVM.
func PackageAddress(pkgPath string) Address {
	sum := sha256.Sum256([]byte("pkgPath:" + pkgPath))

	return Address(bech32Encode("g", sum[:20]))
}

// UserRealm is an end-user (EOA) realm.
func UserRealm(addr Address) *Frame { return &Frame{Addr: addr} }

// CodeRealm is a package realm.
func CodeRealm(pkgPath string) *Frame {
	return &Frame{Addr: PackageAddress(pkgPath), Path: pkgPath}
}

// TestRealm is the `cur` given to `func TestX(cur realm, t *testing.T)`.
func TestRealm(pkgPath string) Realm {
	return &Frame{Addr: PackageAddress(pkgPath), Path: pkgPath, Prev: UserRealm(""), test: true}
}

// InitRealm is the `cur` given to `func init(cur realm)`: the deployer is
// empty, as under `gno test`.
func InitRealm(pkgPath string) Realm {
	return &Frame{Addr: PackageAddress(pkgPath), Path: pkgPath, Prev: UserRealm("")}
}

// Cross models cross(cur) and a bare `cross` argument (rewritten to
// cross(nil)) written in package pkgPath. The callee realm is the function
// that receives the value: it is found from the call stack on first use
// (pkgPath is the fallback). From a test realm the previous realm is the one
// set by testing.SetRealm; from realm code it is the calling realm.
func Cross(r Realm, pkgPath string) Realm {
	prev := r

	switch f, ok := r.(*Frame); {
	case r == nil:
		prev = CodeRealm(pkgPath)
	case ok && f.test && Ctx.Caller != nil:
		prev = Ctx.Caller
	}

	return &Frame{Addr: PackageAddress(pkgPath), Path: pkgPath, Prev: prev, depth: len(stack(3))}
}

func stack(skip int) []string {
	pcs := make([]uintptr, 256)
	n := runtime.Callers(skip+1, pcs)
	it := runtime.CallersFrames(pcs[:n])

	var out []string

	for {
		fr, more := it.Next()
		out = append(out, fr.Function)

		if !more {
			return out
		}
	}
}

// funcPkg returns the import path of a runtime function name such as
// "gno.land/r/demo/foo20.(*T).Transfer.func1".
func funcPkg(fn string) string {
	slash := strings.LastIndexByte(fn, '/')
	if dot := strings.IndexByte(fn[slash+1:], '.'); dot >= 0 {
		return fn[:slash+1+dot]
	}

	return ""
}

// Revive runs f and returns the value it panicked with (nil if none).
func Revive(f func()) (r any) {
	defer func() { r = recover() }()

	f()

	return nil
}

// IsTypedNil reports whether x is a non-nil interface holding a nil pointer.
func IsTypedNil(x any) bool {
	if x == nil {
		return false
	}

	v := reflect.ValueOf(x)
	switch v.Kind() {
	case reflect.Ptr, reflect.Map, reflect.Slice, reflect.Func, reflect.Chan, reflect.Interface:
		return v.IsNil()
	default:
		return false
	}
}

// Balance returns addr's balance of denom.
func Balance(addr Address, denom string) int64 { return Ctx.Balances[addr][denom] }

// AddBalance adds delta (may be negative; panics below zero).
func AddBalance(addr Address, denom string, delta int64) {
	m := Ctx.Balances[addr]
	if m == nil {
		m = map[string]int64{}
		Ctx.Balances[addr] = m
	}

	if m[denom]+delta < 0 {
		panic("insufficient coins error")
	}

	m[denom] += delta
}
