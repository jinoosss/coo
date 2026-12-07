package gno

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"time"

	"github.com/jinoosss/coo/keeper/internal/port"
)

// Blocks reads blocks and realm events for the indexer (tm2 JSON-RPC).
type Blocks struct{ rpc *RPC }

var (
	_ port.BlockSource = (*Blocks)(nil)
	_ port.BlockHasher = (*Blocks)(nil)
)

// NewBlocks creates a block source.
func NewBlocks(rpc *RPC) *Blocks { return &Blocks{rpc: rpc} }

// LatestHeight implements port.BlockSource.
func (b *Blocks) LatestHeight(ctx context.Context) (int64, error) {
	var r struct {
		SyncInfo struct {
			Height string `json:"latest_block_height"`
		} `json:"sync_info"`
	}
	if err := b.rpc.get(ctx, "status", nil, &r); err != nil {
		return 0, err
	}

	return strconv.ParseInt(r.SyncInfo.Height, 10, 64)
}

// BlockMetas implements port.BlockSource.
func (b *Blocks) BlockMetas(ctx context.Context, from, to int64) ([]port.BlockMeta, error) {
	var r struct {
		Metas []struct {
			Header struct {
				Height string    `json:"height"`
				Time   time.Time `json:"time"`
				NumTxs string    `json:"num_txs"`
			} `json:"header"`
		} `json:"block_metas"`
	}

	p := url.Values{"minHeight": {strconv.FormatInt(from, 10)}, "maxHeight": {strconv.FormatInt(to, 10)}}
	if err := b.rpc.get(ctx, "blockchain", p, &r); err != nil {
		return nil, err
	}

	out := make([]port.BlockMeta, 0, len(r.Metas))
	for _, m := range r.Metas {
		h, err1 := strconv.ParseInt(m.Header.Height, 10, 64)

		n, err2 := strconv.Atoi(m.Header.NumTxs)
		if err1 != nil || err2 != nil {
			return nil, fmt.Errorf("blockchain: bad header %+v", m.Header)
		}

		out = append(out, port.BlockMeta{Height: h, Time: m.Header.Time, NumTxs: n})
	}

	return out, nil
}

// BlockHash implements port.BlockHasher: the block id hash, hex ("" when
// the node does not have the block).
func (b *Blocks) BlockHash(ctx context.Context, height int64) (string, error) {
	var r struct {
		Metas []struct {
			BlockID struct {
				Hash []byte `json:"hash"` // base64 in tm2 JSON
			} `json:"block_id"`
			Header struct {
				Height string `json:"height"`
			} `json:"header"`
		} `json:"block_metas"`
	}

	h := strconv.FormatInt(height, 10)
	if err := b.rpc.get(ctx, "blockchain", url.Values{"minHeight": {h}, "maxHeight": {h}}, &r); err != nil {
		return "", err
	}

	for _, m := range r.Metas {
		if m.Header.Height == h && len(m.BlockID.Hash) > 0 {
			return hex.EncodeToString(m.BlockID.Hash), nil
		}
	}

	return "", nil
}

// RealmEvents implements port.BlockSource. Tx hashes are base64(sha256(tx)),
// the same encoding the submitter returns.
func (b *Blocks) RealmEvents(ctx context.Context, height int64, pkgPath string) ([]port.ChainEvent, error) {
	p := url.Values{"height": {strconv.FormatInt(height, 10)}}

	var blk struct {
		Block struct {
			Header struct {
				Time time.Time `json:"time"`
			} `json:"header"`
			Data struct {
				Txs [][]byte `json:"txs"`
			} `json:"data"`
		} `json:"block"`
	}
	if err := b.rpc.get(ctx, "block", p, &blk); err != nil {
		return nil, err
	}

	var res struct {
		Results struct {
			DeliverTx []struct {
				ResponseBase struct {
					Error  json.RawMessage   `json:"Error"`
					Events []json.RawMessage `json:"Events"`
				} `json:"ResponseBase"`
			} `json:"deliver_tx"`
		} `json:"results"`
	}
	if err := b.rpc.get(ctx, "block_results", p, &res); err != nil {
		return nil, err
	}
	// Results are matched to txs by index for the hashes.
	if n, m := len(res.Results.DeliverTx), len(blk.Block.Data.Txs); n != m {
		return nil, fmt.Errorf("block %d: %d tx results for %d txs", height, n, m)
	}

	var out []port.ChainEvent

	for i, tx := range res.Results.DeliverTx {
		if e := tx.ResponseBase.Error; len(e) > 0 && string(e) != jsonNull {
			continue // failed txs are reverted, their events too
		}

		sum := sha256.Sum256(blk.Block.Data.Txs[i])
		hash := base64.StdEncoding.EncodeToString(sum[:])

		for _, raw := range tx.ResponseBase.Events {
			var ev struct {
				Type    string `json:"@type"`
				Name    string `json:"type"`
				PkgPath string `json:"pkg_path"`
				Attrs   []struct {
					Key   string `json:"key"`
					Value string `json:"value"`
				} `json:"attrs"`
			}
			if json.Unmarshal(raw, &ev) != nil || ev.Type != "/tm.Event" || ev.PkgPath != pkgPath {
				continue
			}

			attrs := make(map[string]string, len(ev.Attrs))
			for _, a := range ev.Attrs {
				attrs[a.Key] = a.Value
			}

			out = append(out, port.ChainEvent{
				Height: height, Time: blk.Block.Header.Time, TxHash: hash, Type: ev.Name, Attrs: attrs,
			})
		}
	}

	return out, nil
}
