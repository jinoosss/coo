# Coo 🐦✉️ — 링크로 보내는 선물

[English](README.md) | **한국어**

[![데스크톱의 Coo 홈 화면과 휴대폰의 선물 받기 화면](docs/images/coo-preview.png)](https://coo-onyx-1.coo-app.workers.dev)

> **라이브 데모**: <https://coo-onyx-1.coo-app.workers.dev> (gno.land 테스트넷 `onyx-1`)
>
> **선물 받아보기**: 테스트 링크를 열고 아무 `g1…` 주소를 입력하면(또는 Adena 연결) 잔고나 가스 없이 선물을 받는다.
>
> - [GNOT 선물](https://coo-onyx-1.coo-app.workers.dev/c/3#k=zlam7uqQEKtMVEMcJaRziaHtRnEfXcA-NzdsiderkBI)
> - [GNS 선물](https://coo-onyx-1.coo-app.workers.dev/c/5#k=Jek2k92SsVxRXKPWgzlhMd39dhHzF-acva2oEUb8Fak) (GRC20)
>
> 둘 다 테스트넷의 공용 QR 캠페인이다. 선물이 남아 있는 동안 주소마다 캠페인별로 한 번씩 받을 수 있다.

Coo는 gno.land 위의 **링크 선물** 서비스다.

- 생성자가 GNOT이나 GRC20 토큰을 예치하고, 선물 수만큼 비밀 링크(또는 공용 QR 하나)를 만든다.
- 링크를 연 사람은 지갑 잔고나 가스 없이 선물을 받는다.
- 받아가지 않은 선물은 캠페인을 종료할 때 생성자에게 환불된다.

링크 하나가 1회용 ed25519 키 하나다. 링크의 비밀값으로 서명하면 realm이 등록된 공개키로 검증하고 선물을 보낸다. claim은 키퍼 서버가 대신 제출하고 가스를 낸다. realm은 그 비용을 캠페인의 claim 수수료로 키퍼에게 갚는다. 이 수수료는 생성자가 선물마다 예치한다. 1회용 링크의 claim은 링크의 메시지 카드도 지우고, 체인은 그 storage deposit을 키퍼에게 환불한다. 받는 사람이 자기 지갑으로 보낸 claim은 수수료를 주지 않지만(그 수수료는 종료할 때 생성자에게 돌아간다), 받는 사람은 가스를 내고 카드 환불을 받는다.

```
생성자 ──CreateCampaign(+예치)──▶  realm  ◀──Claim(서명)── 키퍼 ◀── POST /v1/claims ── 받는 사람(브라우저)
        ──AddLinks(공개키들)───▶     │                           │
                                    └── 이벤트 ──▶ 인덱서 ──SSE──▶ 대시보드(실시간 알림·차트)
```

## 주요 기능

- **캠페인 모드 네 가지**: 같은 금액(Same gift), 행운 금액(Lucky gifts. 금액을 claim 전까지 체인에 봉인한다), 금액별 선물(Gifts by amount), 여러 사람이 쓰는 공용 QR 하나(Shared QR. 키퍼가 봇을 막는다).
- **GNOT과 GRC20** 선물(grc20reg에 등록된 토큰. `Approve`와 `CreateCampaign`을 한 트랜잭션으로 보낸다).
- **받는 사람은 가스가 필요 없다**: 키퍼가 claim을 대신 제출하고 묶어 보낸다. 받는 사람은 언제든 자기 지갑으로 직접 받을 수도 있다.
- **복구 가능한 링크**: 링크와 PIN은 모두 캠페인마다 지갑 서명 하나에서 유도한다. 브라우저 저장소를 잃어도 다시 서명하면 복구된다.
- **PIN 링크와 암호화된 메시지 카드**: 링크와 PIN은 따로 전달한다. 링크마다 생성자의 메시지가 들어 있고, 그 링크를 가진 사람만 읽을 수 있다.
- **생성자의 통제**: 링크 철회, 선물 추가, 기간 연장, 일시정지, shared QR 교체, 언제든 종료해 환불받기. 다른 누구도 캠페인을 닫거나 자금에 손댈 수 없다.
- **실시간 대시보드**: 이벤트 인덱서와 SSE로 토스트, 브라우저 알림, claim 차트를 보여 준다.

모든 기능과 비용은 [서비스 개요](docs/overview.ko.md)를 본다.

## 문서

| 문서 | 내용 |
| ---- | ---- |
| [서비스 개요](docs/overview.ko.md) ([English](docs/overview.md)) | 역할, 선물이 전달되는 과정, 기능, 캠페인 관리, 비용 |
| [아키텍처](docs/architecture.ko.md) ([English](docs/architecture.md)) | 컨트랙트·키퍼·웹, 체인 상태, claim 전달, 인덱서, 배포 구성 |
| [보안](docs/security.ko.md) ([English](docs/security.md)) | 링크를 만들고 보관하고 받고 관리하는 방식, 위협 모델 |
| [인터페이스](docs/interfaces.ko.md) ([English](docs/interfaces.md)) | 링크 형식, 키 유도, 서명 메시지, realm API, 이벤트, 키퍼 HTTP API, 저장 구조와 비용 |
| [운영](docs/operations.ko.md) ([English](docs/operations.md)) | 컨트랙트 배포 뒤 설정(admin, role, 수수료), 키퍼 환경변수, 웹 빌드 변수 |

모든 문서는 영문판과 한글판(`*.ko.md`)이 있다. 한쪽을 고치면 다른 쪽도 함께 맞춘다.

## 저장소 구성

| 디렉터리 | 내용 |
| -------- | ---- |
| `contracts/p/nym-coogift777/coo/*/v0` | pure 패키지. `fault`(오류 코드), `linkkey`(서명·봉인), `campaign`(도메인 규칙)과 각 단위 테스트가 있다. |
| `contracts/p/nym-coogift777/coo/v0` | pure 패키지. 압축 저장(`storage`라는 이름으로 import)과 단위 테스트가 있다. |
| `contracts/p/nym-coogift777/access/v0` | pure 패키지. 접근 관리자(admin, 역할). |
| `contracts/r/nym-coogift777/coo` | Coo realm(`gno.land/r/nym-coogift777/coo`). 인증, 예치·지급, 키퍼 등록부, 이벤트. filetest `z1`–`z5`. |
| `contracts/r/nym-coogift777/coo/access` | access realm. admin, 키퍼·treasury manager·governance 역할. |
| `contracts/r/nym-coogift777/coo/treasury` | treasury realm. 서비스 수수료를 모으고 treasury manager 역할이 인출한다. |
| `keeper/` | Go 키퍼. 사전 검증, 가스 대납(묶음 전송), shared QR gatekeeper, 잔고 감시, 인덱서, SSE를 맡는다. |
| `web/` | React + Vite 웹. 생성, 대시보드, 인쇄, 모바일 claim 화면이 있다. |
| `scripts/` | 로컬 개발용. gnodev(`dev-chain.sh`), `bootstrap.sh`, `smoke.sh`. 패키지 경로: `paths.sh`(코드의 namespace, `set`), `promote.sh`(main을 체인 브랜치로) |
| `config/` | `dev-accounts.json`: 로컬 dev 체인 전용 공개 키 |
| `docs/` | 위 문서들 |

## 빠르게 실행하기

필요 도구는 다음과 같다.

- `gno`, `gnodev`, `gnokey`(`~/go/bin`): gno `v1.9.0`으로 빌드한다(gno 저장소에서 `git checkout v1.9.0` 후 `make install`). 키퍼가 같은 gno 버전을 쓰므로, 더 오래된 gnodev는 키퍼의 트랜잭션을 거부한다.
- Go 1.26 이상
- Node `^20.19` 또는 `22.12` 이상(22 권장), pnpm. `make`가 nvm에 설치된 버전 중 조건에 맞는 것을 골라 쓰고, 없으면 `nvm install 22` 안내와 함께 멈춘다

### 로컬 체인, 키퍼, 웹

터미널 세 개에서 각각 실행한다.

```bash
make chain        # 1: gnodev (RPC 127.0.0.1:26657, gnoweb :8898)
make bootstrap    #    체인을 새로 띄울 때마다 한 번: dev 생성자 alice를 allowlist에 추가하고 dev 키퍼를 등록
make keeper      # 2: 키퍼 :8095 (이 PC에서는 http://127.0.0.1:8095, 휴대폰에서는 http://<LAN 주소>:8095)
make web          # 3: 웹 http://localhost:5175
```

`make keeper`는 일부러 모든 인터페이스(`:8095`)에서 받는다. 로컬에서 시험할 때 같은 LAN의 휴대폰으로 claim 링크를 열 수 있게 하려는 것이다. 실제 사용자를 받는 키퍼는 HTTPS 리버스 프록시 뒤에서 `127.0.0.1`에 바인드한다([docs/operations.ko.md](docs/operations.ko.md)).

브라우저에서 다음 순서로 확인한다.

1. `Connect wallet` → `alice`(dev 지갑)를 고른다.
2. `New campaign`에서 생성하고 예치한다.
3. 대시보드에서 `Generate & register`를 누른다. 이때 서명을 한 번 하면 링크가 유도된다.
4. 링크 하나를 시크릿 창에서 연다.
5. 아무 `g1…` 주소를 입력하고 claim한다.

GRC20을 시험하려면 dev 체인의 `gno.land/r/demo/defi/foo20.FOO`를 쓴다. 먼저 foo20 `Faucet`을 호출해 토큰을 받는다.

## 테스트

```bash
make test         # realm(gno test + filetest) + keeper(go test) + web(tsc, vitest)
make lint         # contracts(gno lint) + Go 모듈 golangci-lint (설정: keeper/.golangci.yaml)
make e2e          # 실행 중인 체인과 키퍼 대상 e2e (5개 시나리오)
make smoke        # gnokey만 쓰는 온체인 smoke (bootstrap 이후)

# 실제 tx-indexer 대상 읽기 전용 확인(선택): 최근 2000블록을 폴링한다. Coo 이벤트는 0개가 정상이다.
cd keeper && COO_LIVE_TX_INDEXER_URL=https://indexer.example COO_LIVE_CHAIN_ID=<chain id> \
  go test ./internal/adapter/txindexer -run TestLive -v -count=1
```

e2e는 다섯 시나리오를 검증한다.

1. **GNOT 고정 금액**
   - 유도한 링크로 새 주소에 키퍼 claim한다.
   - 재사용 요청이 거절되는지 확인한다.
   - 인덱서가 기록한 txHash가 claim 응답의 txHash와 같은지 확인한다.
   - realm의 현재 값과 다른 카드 길이나 claim 수수료로 만들면 거절된다.
   - 메시지 카드는 자기 링크로만 열리고, claim이 카드를 지우며 키퍼가 claim 수수료 하나를 받는지 확인한다.
   - 철회, self-claim(claim 수수료 없음), 일시정지, 제3자 종료 거절, 종료 시 지급되지 않은 claim 수수료 환불, 종료 시 데이터 삭제, 불변식을 확인한다.
2. **GRC20 Lucky gifts**
   - Approve와 Create를 한 트랜잭션으로 보낸다.
   - 봉인 없이 금액을 등록하면 거절된다. claim 전 `LinkJSON`에는 금액이 `0`이고 seal만 보인다.
   - 틀린 금액이나 salt 없는 claim은 거절된다.
   - 동시에 보낸 claim이 각자 맞는 금액을 받는다(키퍼 묶음 전송 경로).
   - TopUp, Extend, 종료 환불을 확인한다.
3. **Shared QR**
   - 증명 없이 보낸 claim이 거절된다.
   - PoW를 풀면 claim이 성공한다.
   - 같은 주소의 재claim이 거절된다.
   - gatekeeper가 아닌 주소가 직접 제출하면 거절된다.
   - 같은 IP의 4번째 요청은 429를 받는다.
4. **PIN**: PIN 없이 서명하면 거절되고, scrypt seed로 서명하면 성공한다.
5. **v2 링크 키**: 캠페인의 키 nonce가 options에 저장되고, 그 캠페인 전용 서명으로 링크를 복구한다.

## Coo 운영하기

gno.land 체인에서 Coo를 운영하려면 컨트랙트 패키지 여덟 개, 키퍼, 정적 웹 세 가지가 필요하다.

- **컨트랙트**: [docs/architecture.ko.md](docs/architecture.ko.md)("컨트랙트")의 순서대로 패키지를 올린다. 배포한 계정이 admin이 된다. 그다음 [docs/operations.ko.md](docs/operations.ko.md)에 따라 role, 키퍼, 수수료를 정한다.
- **키퍼**: 빌드하고(`make build`가 `.data/bin/coo-keeper`를 만든다) [docs/operations.ko.md](docs/operations.ko.md)("키퍼 설정")의 `COO_*` 변수로 실행한다.
- **웹**: [docs/operations.ko.md](docs/operations.ko.md)("웹 빌드 변수")의 `VITE_*` 변수로 빌드하고, `web/dist`를 `_headers`와 함께 아무 정적 호스트에서 내준다.

## 주의

- `config/dev-accounts.json`은 **로컬 개발 전용** 니모닉이다. 공개 네트워크에서 자금을 넣지 말 것. dev가 아닌 체인에서 키퍼에 이 니모닉 중 하나를 주면 키퍼가 시작하지 않는다.
- 니모닉 같은 비밀값은 `*.env.local` 파일에만 둔다(gitignore 대상). 커밋하는 것은 `.example` 파일뿐이다.
- CI가 push와 pull request에서 gitleaks(`.gitleaks.toml`)로 커밋된 비밀값을 찾는다. `config/dev-accounts.json`의 공개 dev 키는 allowlist에 들어 있다.
- 웹의 dev 지갑은 `VITE_DEV_WALLET=true`일 때만 번들되고, `dev` 체인에서만 쓸 수 있다(다른 체인으로 빌드하면 실패한다). `.env.development`에서 켜져 있고, 프로덕션 빌드에는 포함되지 않는다.
