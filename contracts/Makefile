# Coo contracts (Gno). See ../README.md.
SHELL := /bin/bash
export PATH := $(HOME)/go/bin:$(PATH)

ROOT         := $(abspath ..)
DATA         := $(ROOT)/.data
GNOROOT      ?= $(shell gno env GNOROOT 2>/dev/null | sed -e 's/^GNOROOT=//' -e 's/"//g')
# Project-local module cache seeded from $(GNOROOT)/examples (hermetic tests,
# same dependency sources as gnodev).
TEST_GNOHOME ?= $(DATA)/gnohome

.PHONY: seed test test-v lint fmt gocheck gocover

seed:
	@scripts/seed-gnohome.sh $(TEST_GNOHOME) $(GNOROOT)

## test: unit tests + filetests
test: seed
	GNOHOME=$(TEST_GNOHOME) gno test ./...

test-v: seed
	GNOHOME=$(TEST_GNOHOME) gno test -v ./...

lint: seed
	GNOHOME=$(TEST_GNOHOME) gno lint ./...

fmt: seed
	GNOHOME=$(TEST_GNOHOME) gno fmt -w ./...

## gocheck: golangci-lint (strict Go style) over Go copies of the packages.
## gocover: Go coverage per package/function; fails if a p/ package < 100%.
## Optional: DIRS="p/<namespace>/access/v0 ..." GOCOVER_FLAGS=--no-fail
DIRS ?=
gocheck:
	scripts/gocheck/run.sh lint $(DIRS)

gocover:
	scripts/gocheck/run.sh cover $(GOCOVER_FLAGS) $(DIRS)
