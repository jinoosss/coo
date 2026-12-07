# Coo (link mode) — contracts, keeper and web.
#
#   make chain       # terminal 1: gnodev (RPC 26657, gnoweb 8898)
#   make bootstrap   # once per fresh chain: allow the dev creator (alice)
#   make keeper     # terminal 2: keeper API (8095)
#   make web         # terminal 3: web app (5175)
#   make test        # realm + keeper + web unit tests
#   make e2e         # library e2e against the running chain + keeper
#
SHELL := /bin/bash
# nvm Node for the web targets: newest 22.x >= 22.12, else newest >= 24
# (scripts/node-bin.sh). Empty = the Node already on PATH.
NODE_BIN := $(shell scripts/node-bin.sh)
export PATH := $(if $(NODE_BIN),$(NODE_BIN):,)$(HOME)/go/bin:$(PATH)

.PHONY: chain bootstrap smoke keeper web web-install node-check test test-contracts test-keeper test-web lint e2e build

chain:
	NO_WATCH=$${NO_WATCH:-1} scripts/dev-chain.sh

bootstrap:
	scripts/bootstrap.sh

## smoke: gnokey-only smoke test (needs a fresh chain: campaign id 1)
smoke:
	scripts/smoke.sh

# Local dev: a generous per-IP limit so e2e runs back to back.
keeper:
	cd keeper && COO_RATE_LIMIT_PER_MIN=$${COO_RATE_LIMIT_PER_MIN:-600} go run ./cmd/coo-keeper

web-install: node-check
	cd web && pnpm install --frozen-lockfile

# vite 8 / rolldown need node ^20.19 || >=22.12. Fail early: an older Node
# makes pnpm skip rolldown's native binding and `vite` dies later.
# (Explicit path: make 3.81 execs a quote-only recipe without a shell, using
# its own PATH rather than the exported one.)
node-check:
	@$(if $(NODE_BIN),$(NODE_BIN)/,)node -e 'const [a,b]=process.versions.node.split(".").map(Number); \
	  if (!((a===20&&b>=19)||(a===22&&b>=12)||a>22)) { \
	    console.error("Node "+process.version+" is too old for the web app (need ^20.19 || >=22.12)."); \
	    console.error("Install one with: nvm install 22   (then: rm -rf web/node_modules && make web)"); \
	    process.exit(1) }'

web: web-install
	cd web && pnpm dev

test: test-contracts test-keeper test-web

test-contracts:
	$(MAKE) -C contracts test

test-keeper:
	cd keeper && go vet ./... && go test ./...

test-web: web-install
	cd web && pnpm typecheck && pnpm test

lint:
	$(MAKE) -C contracts lint
	cd keeper && golangci-lint run ./...
	cd contracts/scripts/vectors && golangci-lint run ./...

e2e: web-install
	cd web && pnpm e2e

build: web-install
	mkdir -p .data/bin
	cd keeper && go build -o ../.data/bin/coo-keeper ./cmd/coo-keeper
	cd web && pnpm build
