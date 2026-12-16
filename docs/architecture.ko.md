# 아키텍처

[English](architecture.md) | **한국어**

Coo는 하나의 약속을 함께 지키는 세 부분으로 이루어진다.

- **컨트랙트**(`contracts/`): gno.land의 Gno 패키지와 realm. 자금, 링크 공개키, 모든 규칙을 가진다.
- **키퍼**(`keeper/`): 수령인 대신 claim을 제출하고, shared QR 캠페인의 gatekeeper 역할을 하고, realm 이벤트를 인덱싱하는 Go 서버.
- **웹**(`web/`): 생성자와 수령인이 쓰는 React + Vite 단일 페이지 앱. 브라우저에서 링크 키를 유도하고 claim에 서명한다.

진실의 원천은 체인이다. 키퍼와 웹은 자금에 대한 권한이 없다. realm이 모든 서명과 모든 호출자를 직접 확인한다. 세 부분이 공유하는 형식(링크 URL, 키 유도, 서명 메시지, realm 호출, 키퍼 API)은 [interfaces.ko.md](interfaces.ko.md)에 정리했다. 그중 하나를 바꾸면 세 부분을 모두 바꿔야 한다.

## 시스템 개요

```mermaid
flowchart LR
  subgraph Browser
    C["생성자<br/>웹 앱 + Adena"]
    R["수령인<br/>claim 페이지"]
  end
  subgraph Keeper["Keeper (Go)"]
    API[HTTP API]
    SUB["claim 제출기<br/>묶음 전송"]
    IDX["이벤트 인덱서"]
    DB[(pebble<br/>COO_DATA_DIR)]
  end
  subgraph Chain["gno.land"]
    COO[r/&lt;ns&gt;/coo]
    ACC[r/&lt;ns&gt;/coo/access]
    TRE[r/&lt;ns&gt;/coo/treasury]
    TOK["GRC20 토큰 realm"]
  end
  TXI["tx-indexer<br/>GraphQL, 선택"]

  C -- "CreateCampaign / AddLinks / Close / Purge (지갑 서명)" --> COO
  C -- "vm/qeval, simulate" --> COO
  R -- "POST /v1/claims (링크 키 서명)" --> API
  R -. "자기 지갑으로 self-claim" .-> COO
  API --> SUB -- "Claim (키퍼 tx)" --> COO
  COO -- "IsAdmin / IsAuthority / HasRole" --> ACC
  COO -- "서비스 수수료" --> TRE
  COO -- "TransferFrom / Transfer" --> TOK
  COO -- "이벤트" --> IDX
  TXI -. "이벤트" .-> IDX
  IDX --> DB
  API -- "이벤트, SSE" --> C
```

```
creator ──CreateCampaign(+deposit)──▶  realm  ◀──Claim(signed)── keeper ◀── POST /v1/claims ── recipient (browser)
        ──AddLinks(public keys)────▶     │                          │
                                         └── events ──▶ indexer ──SSE──▶ dashboard (live alerts, chart)
```

## 컨트랙트

패키지 여덟 개를 이 순서로 배포한다. `<ns>`는 코드에 적힌 namespace다. `main`과 `chain/mainnet`은 `nym-coogift777`이고, 테스트 체인의 `chain/*` 브랜치는 그 체인에 배포된 경로를 갖는다(`scripts/paths.sh namespace`로 확인). 컨트랙트는 코드에 적힌 경로 그대로 배포한다. `scripts/paths.sh set <ns>`가 코드를 다른 namespace로 옮기고, `scripts/promote.sh`가 `main`을 체인 브랜치로 올릴 때 이것을 한다.

| 패키지 | 종류 | 책임 |
| ------ | ---- | ---- |
| `gno.land/p/<ns>/access/v0` | pure | `access.Manager`: `ownable.Ownable`에 담긴 admin(2단계 이전)과 번호가 붙은 role. role은 admin이나 그 role의 grantor role 멤버가 부여한다. |
| `gno.land/p/<ns>/coo/fault/v0` | pure | 오류 코드. realm은 `coo: <code>: <detail>`로 panic한다. |
| `gno.land/p/<ns>/coo/linkkey/v0` | pure | 링크 키 암호: 공개키 정규화, claim 메시지와 ed25519 검증, 봉인 금액 커밋(`SealCommit`). |
| `gno.land/p/<ns>/coo/campaign/v0` | pure | 도메인 모델: `Campaign`과 `Link`, 규칙(`Check*`), 상태 전이, 수수료, 입력 검증, `AddLinks` 항목 파싱. |
| `gno.land/p/<ns>/coo/v0` | pure | 저장(`storage`로 import): 캠페인과 인덱스, 압축한 링크·카드·수령인, 자산별 예치 합계. |
| `gno.land/r/<ns>/coo/access` | realm | Coo realm과 treasury의 권한: admin, `keeper`(1)·`treasury_manager`(2)·`governance`(3) role. |
| `gno.land/r/<ns>/coo/treasury` | realm | 서비스 수수료를 받는다. treasury manager가 인출한다. |
| `gno.land/r/<ns>/coo` | realm | 공개 API: 인증, 자산 이동(ugnot과 GRC20을 `Asset` 인터페이스 하나로), 키퍼 목록, 이벤트, JSON 조회, `Render`. |

### Coo realm 내부 계층

```mermaid
flowchart TB
  API["r/coo — crossing 함수<br/>호출자 식별(cur.Previous), 결제, 자산, 이벤트, JSON"]
  RULES["p/coo/campaign/v0 — 규칙과 상태 전이"]
  STORE["p/coo/v0 — 압축 저장"]
  KEY["p/coo/linkkey/v0 — 서명, 봉인"]
  FAULT["p/coo/fault/v0 — 오류 코드"]
  ACCESS["r/coo/access — admin, role"]
  API --> RULES --> FAULT
  API --> STORE --> RULES
  API --> KEY --> FAULT
  API -- "읽기 전용" --> ACCESS
```

- realm은 **누가** 할 수 있는지(`cur.Previous()`로 본 트랜잭션 서명자 또는 호출한 realm) 정하고 **자금을 옮긴다**. `campaign` 패키지는 작업이 허용되는지 **여부**를 정한다. `storage` 패키지는 상태 전이를 적용하고 자금을 지키는 조건을 다시 확인한다. 조건이 깨지면 `invariant`로 panic한다.
- 모든 claim은 "effects before interactions"를 따른다. 선물을 보내기 전에 저장소를 먼저 고친다.
- access realm을 별도 realm으로 둔 것은 admin 자리와 role을 Coo realm과 treasury가 함께 쓰기 위해서다. 두 realm은 읽기만 한다(`IsAdmin`, `IsAuthority`, `HasRole`).
- 배포된 패키지는 고칠 수 없다. 새 버전은 새 경로(예: 새 namespace나 `.../v1`)로 배포한다.

### Realm 파일 구성

세 realm(`coo`, `coo/access`, `coo/treasury`)은 코드를 같은 방식으로 나눈다. 도메인 진입점은 각자 파일에 둔다(`campaign.gno`, `claim.gno`, `admin.gno`, `keepers.gno`, `assets.gno`, `funds.gno`). 나머지는 공통 구성을 따른다.

| 파일 | 내용 |
| --- | --- |
| `init.gno` | 패키지 문서, `init`, 초기 상태 |
| `states.gno` | 상태 변수, 그 타입, 상태를 읽는 helper |
| `query.gno` | 단일 값을 돌려주는 읽기 전용 조회 |
| `json.gno` | JSON 인코딩과 JSON을 돌려주는 조회 |
| `render.gno` | `Render` |
| `asserts.gno` | `assert*`, `must*`, 입력 검사 |
| `emits.gno` | 이벤트 타입과 `emit*` 함수 |
| `utils.gno` | 작은 helper: 자기 주소, 오류 형식, 시간, 페이지 |

파일마다 같은 이름의 `_test.gno`가 있다. 어떤 realm도 자기 경로나 주소를 코드에 박아 두지 않는다. `init`이 `cur.PkgPath()`와 `cur.Address()`에서 읽는다.

### 체인 상태

- **캠페인**: 생성자, 제목, 자산, 모드, pot, claim당 금액, 최대 claim 수, 마감, gatekeeper, 옵션, 카드 길이, claim 수수료, 카운터(링크, 철회, claim, claim된 금액), 선물 예치금, 지급되지 않은 claim 수수료(수수료 예치금), shared 캠페인의 시간당 claim 구간, 상태.
- **링크 버킷**: 링크마다 객체를 하나씩 두지 않고, 캠페인의 링크를 몇 개의 트리 노드 안에 고정 폭 문자열로 압축한다. 정렬된 공개키, 상태 플래그(`0` 열림, `1` claim됨, `r` 철회됨), 봉인과 지급 금액(sealed 모드), 90자 claim 기록(수령인, 키퍼, 시각)이 들어간다. claim은 버킷 전체를 다시 쓰므로 버킷을 작게 유지한다. 선물이 128개 이하면 버킷 하나, 2,048개 이하면 공개키 첫 16진 글자로 16개, 그보다 많으면 첫 16진 두 글자로 256개 버킷에 나눈다(TopUp으로 기준을 넘기면 링크를 옮긴다). 버킷 하나에는 취소한 키를 포함해 키가 최대 256개 들어간다.
- **claim 기록은 미리 할당한다**: 링크를 등록할 때 빈칸으로 만들어 두므로 storage deposit은 생성자가 내고, claim은 그 칸을 덮어쓰기만 한다. 키퍼는 deposit을 거의 내지 않고(고정 링크 claim이면 약 24바이트로, 같은 claim이 지우는 카드보다 훨씬 작다), Purge하는 생성자는 자기가 낸 deposit만 돌려받는다.
- **메시지 카드**: 링크마다 고정 크기 암호화 카드(base64url 텍스트 뒤를 `.`로 채운 형태, AddLinks가 다른 값은 거부한다)가 하나씩 있고, 노드 하나에 카드 16개가 들어간다. 1회용 링크(fixed, sealed)의 claim은 카드를 지우고, 체인은 카드의 storage deposit을 트랜잭션 서명자에게 환불한다. 키퍼라면 claim 수수료에 더해 받고, self-claim이면 수령인이 받는다. shared 링크는 모든 수령인이 카드 하나를 같이 쓰고 그 카드는 `Purge`까지 남으며, 생성 때 shared 선물마다 저장하는 것은 없다. `RevokeLink`가 카드를 지우고, 종료 뒤 `Purge`가 나머지를 지운다. 둘 다 생성자만 부르므로 그 deposit은 생성자에게 돌아간다.
- **shared 수령인**: 정렬된 주소 집합(선물 128개 초과면 주소 끝 글자로 32개로 나눔)이다. 생성자가 생성 때 미리 할당하므로 claim은 40바이트만 더한다(약 4,000 ugnot. gatekeeper가 내고 `Purge` 때 생성자에게 돌아간다).
- **claim 수수료**: 캠페인마다 만들 때의 `claimFee`와 아직 지급되지 않은 수수료의 예치금을 가진다. 키퍼 role을 가진 계정이 (자신이 아닌 수령인의) claim을 중계하면 수수료 하나를 꺼내 그 계정에 준다. self-claim이나 role이 없는 계정이 제출한 claim은 수수료를 주지 않는다. `Close`는 남은 수수료를 생성자에게 환불한다(`refundedFee`).
- **shared claim 구간**: shared 캠페인은 claim을 한 시간 구간으로 센다. 구간은 이전 구간이 끝난 뒤 첫 claim에서 시작한다(`windowStart`, `windowClaims`). 구간에 claim이 `sharedClaimsPerHour`개 쌓이면 구간이 끝날 때까지 다음 claim은 `rate_limited`로 실패한다. 구간은 고정 구간이라, 연이은 두 구간에 걸치면 한 시간 안에 한도의 두 배까지 받을 수 있다.
- **예치 합계**: 열린 캠페인 선물의 자산별 합계이고, 지급되지 않은 claim 수수료는 ugnot에 더해 센다. `Sweep`은 realm이 가진 것 중 이를 넘는 몫만 옮길 수 있다. `IsSolvent`와 `ReservesJSON`이 이 값을 알려 준다.

바이트 단위 세부와 측정 비용: [interfaces.ko.md](interfaces.ko.md), "저장 구조와 비용".

## 키퍼

키퍼는 Go 바이너리 하나(`keeper/cmd/coo-keeper`)이고 ports-and-adapters 구조다.

| 디렉터리 | 내용 |
| -------- | ---- |
| `internal/domain` | claim, 캠페인, 카드, 오류, 클라이언트 IP 키, URL 가림 처리. I/O 없음. |
| `internal/port` | 서비스가 쓰는 인터페이스: `ChainReader`, `Submitter`, `BlockSource`, `RangeEventSource`, `EventStore`, `GuardStore`, `CaptchaVerifier`, `Alerter`. |
| `internal/service` | 유스케이스: claim(사전 검사, shared QR 방어), 체인 실패 예산과 실패 차단기, 잔고 감시, 이벤트 인덱서, 메모리 이벤트 저장소. |
| `internal/adapter/gno` | RPC 클라이언트, `vm/qeval` 조회, claim 제출(simulate, 서명, broadcast, 묶음), gas price, 블록. |
| `internal/adapter/txindexer` | gnolang tx-indexer(GraphQL)를 쓰는 이벤트 소스. |
| `internal/adapter/httpapi` | HTTP API, CORS, rate limit, 클라이언트 IP 판별, SSE. |
| `internal/adapter/store` | 이벤트, 커서, 사용한 챌린지, IP별 카운터, 챌린지 secret을 담는 pebble 저장소. |
| `internal/adapter/turnstile`, `alert` | Cloudflare Turnstile 검증, webhook 알림(Slack/Discord 형식). |
| `internal/config`, `bootstrap` | 시작 시 안전 검사를 포함한 `COO_*` 환경변수 파싱, 조립. |

### claim 전달

```mermaid
sequenceDiagram
  participant B as 수령인 브라우저
  participant K as 키퍼
  participant C as 체인 (r/coo)
  B->>B: 링크의 #k= secret을 읽고 링크 키 유도<br/>(PIN: scrypt)
  B->>B: coo:claim:v1|chain|realm|id|recipient|keeper 서명
  B->>K: POST /v1/claims
  K->>K: 형식, 잔고 게이트, 실패 예산,<br/>로컬 서명 확인, PoW 챌린지
  K->>C: vm/qeval 캠페인, 링크 (claim됨? 철회됨? 봉인?)
  K->>K: 대기열 (COO_BATCH_MAX까지 묶음)
  K->>C: simulate
  K->>C: broadcast_tx_sync (Claim × n)
  K->>C: tx 결과 polling
  C-->>K: Claimed 이벤트
  K-->>B: {txHash, height, amount}
```

- **싼 사전 검사부터**: 형식, 잔고, 실패 예산, 서명은 로컬에서 확인한다. shared QR 봇 검사는 링크를 조회하기 전에 한다. 이번 시간의 claim을 다 받은 shared 캠페인의 claim은 사람 확인 전에 `rate_limited`로 거절한다.
- **broadcast 전에 simulate**: 확정된 상태에서 실패하는 claim은 키퍼의 gas를 쓰지 않는다. 그 링크(shared 캠페인은 수령인)는 30초 동안 붙잡아 두므로, 같은 실패 claim을 계속 시뮬레이션하게 만들 수 없다.
- **묶음 전송(group commit)**: 송신자 하나가 계정 sequence 하나를 쓴다. 트랜잭션이 처리 중이면 새 claim은 대기열에 쌓였다가 다음 트랜잭션에 함께 나간다(기본 최대 2개). 한가한 키퍼는 claim을 바로 보낸다. claim 여러 개를 담은 트랜잭션이 실패하면, 그 claim들을 트랜잭션 하나에 하나씩 다시 보낸다. claim은 대기열에서 나올 때와, 묶음이 실패한 뒤 혼자 보내기 전에 다시 확인한다(전달 상태, 실패 예산, claim 종료 여유 시간).
- **전달 상태**: 키퍼는 주기적으로 자기 키퍼 role과 체인 gas price를 확인한다. role이 없거나 gas price가 `COO_MAX_GAS_PRICE`보다 높으면 새 claim은 `relay_paused`로 거절하고 대기열의 claim은 기다린다. 잔고도 주기적으로 확인한다. `COO_MIN_BALANCE`보다 적거나, (dev가 아닌 체인에서) `COO_BALANCE_FAILURES`번 연속으로 읽지 못하면 새 claim을 `relay_paused`로 거절한다. `GET /v1/status`와 `GET /v1/config`의 `relay` 객체가 그 상태와 이유를 알려 준다.
- **실패 예산**: simulate를 통과한 claim도 체인에서 실패할 수 있고(같은 블록 안의 경합), 그때도 수수료는 전부 낸다. 실패가 반복되면 그 캠페인이나 생성자를 멈추고, 실패 차단기가 모든 전달을 멈추고 알린다. 결과는 전송 작업자가 직접 세므로, 연결을 끊어도 실패를 숨길 수 없다. 실패한 묶음은 한 번 세고, 그 묶음에 있던 캠페인의 claim은 한동안 tx 하나에 하나씩 보낸다.
- **self-claim 대안**: 일반 링크는 키퍼에 의존하지 않는다. 수령인이 `keeper = recipient`로 서명해 자기 지갑으로 제출할 수 있다(gas는 수령인이 내고 카드 환불을 받으며, claim 수수료는 지급되지 않는다).
- **키퍼 보수**: realm은 제출한 쪽이 키퍼 role을 가지고 다른 수령인의 claim을 중계할 때만 캠페인의 claim 수수료를 준다. 1회용 링크의 claim은 role과 상관없이 카드의 storage deposit도 서명자에게 환불한다. 키퍼는 자기 계정에 role이 없는 동안 아무것도 전달하지 않고, `COO_MIN_CLAIM_FEE`를 정하면 그보다 적게 주는 캠페인을 거절한다(`fee_too_low`).

### 이벤트 인덱서

- RPC 블록(`COO_INDEX_SOURCE=rpc`)이나 tx-indexer(`txindexer`)에서 Coo 이벤트를 읽고, 단조 증가하는 `seq`를 붙여 저장한다.
- 인덱싱한 높이보다 약 64블록 아래 블록의 hash를 기억해 체인 리셋을 감지한다.
- `GET /v1/campaigns/{id}/events`와 SSE 스트림(`/stream`, `Last-Event-ID`로 이어 받기 가능)을 제공한다. 대시보드는 이것으로 토스트, 알림, claim 차트를 만든다.
- `COO_DATA_DIR`가 없으면 모두 메모리에 두고, 재시작하면 백필 구간을 다시 인덱싱한다. 저장소를 잃어도 자금에는 영향이 없다.

## 웹

| 디렉터리 | 내용 |
| -------- | ---- |
| `src/pages` | 홈, 생성(`/new`), 캠페인 목록, 공개 캠페인 페이지, 관리 페이지, 인쇄 페이지, claim 페이지(`/c/:id#k=…`). |
| `src/lib` | 링크 키(`linkKeys.ts`, `masterKey.ts`), 카드(`card.ts`), 봉인 금액(`seal.ts`), 링크 캐시(`linkStore.ts`), 트랜잭션과 simulate, 키퍼 클라이언트, Adena 모바일 연동(`adenaMobile.ts`), CSP 생성기, 생성자 세션. |
| `src/wallet` | 지갑 연결(Adena, dev 체인에서만 dev 지갑), Adena 설치 안내, 지갑 메뉴, 생성자 세션 hook. |
| `src/i18n` | 영어, 한국어, 일본어, 중국어, 스페인어. |

- 웹은 RPC로 체인과 직접 통신하고(`vm/qeval` 조회, gas는 `.app/simulate`), 트랜잭션 서명은 지갑에 맡긴다. 키퍼와는 claim, 키퍼 설정과 전달 상태, PoW 챌린지, 이벤트만 주고받는다.
- 링크 비밀값은 브라우저 밖으로 나가지 않는다. 생성자의 지갑 서명에서 유도하고, 생성자의 `localStorage`에 캐시하며, 수령인에게는 URL fragment로만 전달된다.
- 모든 지갑 트랜잭션(GRC20 `Approve`를 포함한 생성, 선물 추가, 링크 등록, 취소, 일시정지, 연장, 게이트키퍼 변경, QR 교체, 종료와 purge, 직접 받기)의 gas는 실제와 같은 메시지와 첨부 코인으로 simulate한 값에 여유분(+25% + 2M)을 더하며, 블록 gas 한도의 절반을 넘지 않는다. realm이 거부하거나 한도 안에서 gas가 모자라는 simulate 결과가 나오면 지갑에 묻기 전에 멈춘다. `AddLinks` 묶음은 캠페인 카드 길이와 한도로 크기를 정하고, 그래도 simulate에서 gas가 모자라면 절반으로 나눈다. 로컬 gnodev 측정값([interfaces.ko.md](interfaces.ko.md)의 "저장 구조와 비용")으로 정한, 크기에 맞춘 고정 대체값은 simulate할 수 없을 때(체인이 아직 공개키를 모르는 계정)만 쓴다. `VITE_MAX_GAS_PRICE`를 정하면 체인 gas 가격이 그보다 높은 동안에는 아무것도 보내지 않는다.
- 캠페인 준비는 지갑에 무엇이든 요청하기 전에 보여 주는 단계 목록이다(`src/lib/flowSteps.ts`, `components/FlowSteps.tsx`). 캠페인 만들기, 링크 키 서명, 링크 등록. 생성 때 선물마다 저장하는 것이 없으므로, shared QR을 포함해 어떤 크기의 캠페인도 `CreateCampaign` 트랜잭션 하나로 만든다. 생성 화면은 돈을 넣는 트랜잭션을, 관리 화면은 나머지를 진행하고, 멈춘 준비는 관리 화면이 체인에서 목록을 다시 만들어 이어 간다.
- 지갑 트랜잭션을 보낸 뒤에는 지갑이 다른 노드로 보냈을 수 있으므로, 앱의 RPC 노드가 그 블록을 가질 때까지 기다린 다음 다시 읽거나 다음 단계를 계획한다.
- 키퍼로 claim을 보내기 전(그리고 shared QR 생성 양식)에 앱은 키퍼의 전달 상태를 읽고, 직접 확인한 결과를 더한다. realm에서 키퍼의 역할(`IsKeeper`)과, 체인의 gas 가격을 키퍼의 한도와 비교한 결과다. 더 엄격한 쪽을 따르며, 키퍼가 전달하지 않는 동안 claim 화면은 이유를 알리고 직접 받기를 안내한다([interfaces.ko.md](interfaces.ko.md)의 "키퍼 전달 상태").
- `CreateCampaign`은 생성자에게 안내한 카드 길이(`ConfigJSON`의 `cardLen`, storage deposit과 메시지 한도를 정한다)와 claim 수수료(`claimFee`, 선물마다 예치한다)를 함께 보낸다. 그 사이 realm의 값 중 하나라도 바뀌었으면 realm이 캠페인을 거부하고, 생성 화면은 realm 설정을 다시 읽는다.

## 배포 구성

```mermaid
flowchart LR
  U["사용자"] --> W["정적 호스트<br/>web/dist + _headers/CSP"]
  U --> P["HTTPS 리버스 프록시"]
  P --> K["coo-keeper<br/>127.0.0.1"]
  K --> RPC[gno.land RPC]
  U -- "지갑 tx, qeval" --> RPC
```

- **웹**: 정적 빌드(`web/dist`). 모르는 경로에 `index.html`을 내주고 `_headers`의 응답 헤더를 보내는 정적 호스트라면 어디서든 내줄 수 있다. 빌드가 Content-Security-Policy를 `_headers`에 쓴다.
- **키퍼**: 체인과 키마다 프로세스 하나. `COO_*` 환경변수로만 설정하고, HTTPS를 내주는 리버스 프록시 뒤에서 `127.0.0.1`에 bind한다. 비밀값은 환경변수로 받고, 명령줄이나 저장소에는 두지 않는다.
- **Realm**: 위의 패키지 여덟 개를 올린 뒤 admin·governance 설정과 키퍼 role을 정한다.

컨트랙트 배포 뒤 할 설정, 키퍼 변수, 웹 빌드 변수는 모두 [operations.ko.md](operations.ko.md)에 있다.
