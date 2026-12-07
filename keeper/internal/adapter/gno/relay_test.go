package gno

import (
	"context"
	"math/big"
	"sync"
	"testing"
	"time"

	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
	"github.com/jinoosss/coo/keeper/internal/service"
)

// stepGas is a service.GasPrices whose price the test sets.
type stepGas struct {
	mu    sync.Mutex
	price *big.Rat
}

func (g *stepGas) GasPrice(context.Context) (*big.Rat, error) {
	g.mu.Lock()
	defer g.mu.Unlock()

	return g.price, nil
}

func (g *stepGas) set(num, den int64) {
	g.mu.Lock()
	defer g.mu.Unlock()

	g.price = big.NewRat(num, den)
}

// A claim queued while the chain gas price is above the cap is held, not
// sent and not answered; when the price drops back the relay wakes the
// submitter and the claim goes out.
func TestSubmitter_HeldWhileTheGasPriceIsHigh(t *testing.T) {
	gas := &stepGas{}
	relay := service.NewRelay(service.RelayOptions{Gas: gas, MaxGasPrice: big.NewRat(5, 1)})
	io := &fakeIO{}
	s := newGatedSubmitter(t, io, relay)

	relay.OnClear(s.Wake)

	gas.set(6, 1)
	relay.CheckGas(context.Background())

	res := make(chan error, 1)

	go func() {
		_, err := s.Claim(context.Background(), claimReq("waiting"), port.ClaimBudget{})
		res <- err
	}()

	waitQueued(t, s, 1)

	select {
	case err := <-res:
		t.Fatalf("answered while the gas price is high: %v", err)
	case <-time.After(50 * time.Millisecond):
	}

	io.mu.Lock()
	sims := io.sims
	io.mu.Unlock()

	if sims != 0 {
		t.Fatalf("%d simulations while held", sims)
	}

	gas.set(4, 1)
	relay.CheckGas(context.Background())

	if err := <-res; err != nil {
		t.Fatalf("after the price dropped: %v", err)
	}

	// A requester that gives up while the price is high gets the reason.
	gas.set(7, 1)
	relay.CheckGas(context.Background())

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()

	_, err := s.Claim(ctx, claimReq("timeout"), port.ClaimBudget{})
	if domain.CodeOf(err) != domain.CodeRelayPaused || reasonOf(err) != domain.ReasonGasPriceHigh {
		t.Fatalf("timed out while held: %v", err)
	}

	io.mu.Lock()
	defer io.mu.Unlock()

	if len(io.batches) != 1 || io.batches[0][0] != "waiting" {
		t.Fatalf("broadcasts %v", io.batches)
	}
}
