# Coo 운영

[English](operations.md) | **한국어**

gno.land 체인에서 Coo를 운영할 때 보는 참고 문서다. 컨트랙트를 배포한 뒤 적용할 realm 설정, 키퍼 환경변수, 웹 빌드 변수를 다룬다. 특정 호스팅을 가정하지 않는다. 키퍼는 `COO_*` 환경변수로만 설정하는 Go 바이너리 하나이고, 웹은 정적 파일로 빌드된다.

`<keeper address>`, `https://keeper.example` 같은 자리 표시자는 직접 정한 값으로 바꿔 쓴다.

## 1. 컨트랙트 배포 뒤

패키지 여덟 개는 [architecture.ko.md](architecture.ko.md)("컨트랙트")에 있다. 패키지 경로는 코드에 적혀 있고(`scripts/paths.sh namespace`, `main`은 `nym-coogift777`) 적힌 그대로 배포한다. 다른 namespace로 배포하려면 먼저 `scripts/paths.sh set <ns>`로 코드를 옮긴다. 모든 패키지 경로, import, 테스트 서명 벡터가 함께 바뀐다. 키퍼의 `COO_REALM`과 웹의 `VITE_REALM`은 배포한 Coo realm(`gno.land/r/<ns>/coo`)을 가리켜야 한다. 경로는 체인마다 한 번만 올릴 수 있으므로 새 버전은 새 경로에 올린다.

체인 브랜치는 그 체인에 배포된 경로를 코드에 갖는다. `scripts/promote.sh chain/<이름>`이 `main` 커밋을 올린다. 경로를 브랜치의 namespace로 옮기고(컨트랙트가 바뀌었으면 배포된 경로에 새 코드를 올릴 수 없으므로 `--namespace`나 `--next`로 새 경로), 컨트랙트 테스트를 돌린 뒤 fast-forward로 push한다.

### 배포 직후 상태

| 설정 | 값 | 위치 |
| ---- | -- | ---- |
| Admin | access realm을 올린 계정(배포자) | access realm |
| Role `keeper`(1), `treasury_manager`(2), `governance`(3) | 비어 있음 | access realm |
| Role grantor | `keeper`: admin 또는 `governance` 멤버. `treasury_manager`, `governance`: admin만. 배포 때 고정된다. | access realm |
| `openCreation` | `true`: 누구나 캠페인을 만들 수 있다 | Coo realm |
| 생성자 허용 목록 | 비어 있음 | Coo realm |
| 서비스 수수료(`campaignFee`, `linkFee`) | `0`, `0` ugnot | Coo realm |
| `feeCollector` | treasury realm 주소 | Coo realm |
| `cardLen` | `400`자 | Coo realm |
| `claimFee` | `50,000` ugnot(0.05 GNOT) | Coo realm |
| `sharedClaimsPerHour` | `300` | Coo realm |
| `halted` | `false` | Coo realm |
| 키퍼 목록 | 비어 있음 | Coo realm |

Coo realm의 `ConfigJSON()`(`feeCollector`가 treasury의 `Address()`와 같아야 한다)과 access realm의 `IsAdmin(<deployer address>)`, `RoleSize(id)`, `RoleGrantor(id)`로 확인한다.

### 권장 순서

| 단계 | 호출 | 이유 |
| ---- | ---- | ---- |
| 1. 생성 닫기(선택) | `SetOpenCreation(false)`, 그다음 생성자마다 `AddCreator(<creator address>)` | 먼저 닫아야 그사이 허용 목록 밖의 계정이 만들지 못한다. admin과 `governance` 멤버는 언제나 만들 수 있다. |
| 2. 서비스 수수료(선택) | `SetFees(<campaign fee>, <per-gift fee>)` | 기본값은 서비스 수수료 없음이다. 수수료는 생성과 top-up 때 fee collector로 간다. |
| 3. 캠페인 기본값(선택) | `SetCardLength(n)`, `SetClaimFee(ugnot)`, `SetSharedClaimsPerHour(n)` | 기본값이 맞지 않을 때만 바꾼다. 이후 만드는 캠페인에 적용된다(`sharedClaimsPerHour`는 모든 shared 캠페인에 한꺼번에 적용된다). |
| 4. Treasury manager | access `GrantRole(2, <treasury manager address>)` | 서비스 수수료를 인출할 수 있는 유일한 role이다. admin이 아닌 다른 키를 쓴다. |
| 5. 키퍼 | access `GrantRole(1, <keeper address>)`, 그다음 `RegisterKeeper(<keeper address>, "https://keeper.example")` | role이 있어야 키퍼가 claim 수수료를 받고 shared QR 캠페인의 gatekeeper가 될 수 있다. 목록 등록은 URL을 공개한다(`KeeperURL`, `KeepersJSON`). role이 먼저 있어야 한다. |
| 6. Governance(선택) | access `GrantRole(3, <governance address>)` | admin 자리 없이 설정과 키퍼 관리를 함께 맡는 운영자(계정 또는 governance realm). |
| 7. Admin 자리 넘기기 | access `ProposeAdmin(<multisig or governance realm address>)`, 그다음 그 주소가 서명한 `AcceptAdmin()` | 배포 키가 모든 설정을 마치고 물러나도록 마지막에 한다. 넘긴 뒤 `IsAdmin(<deployer address>)`가 `false`인지 확인한다. |

### 함수 참고

Coo realm(`gno.land/r/<ns>/coo`):

| 함수 | 호출 권한 | 기본값과 범위 | 참고 |
| ---- | --------- | ------------- | ---- |
| `SetOpenCreation(open)` | admin 또는 governance | `true` | `false`면 허용 목록, admin, `governance` 멤버만 만들 수 있다. |
| `AddCreator(addr)` / `RemoveCreator(addr)` | admin 또는 governance | 비어 있음 | 생성자를 빼도 그 캠페인은 그대로다. |
| `SetFees(campaignFee, linkFee)` | admin 또는 governance | `0`, `0`. 음수 불가, `campaignFee + 10,000 × linkFee`가 넘치면 안 된다 | 서비스 수수료 = `campaignFee + maxClaims × linkFee` ugnot(TopUp: `addClaims × linkFee`). |
| `SetFeeCollector(addr)` | **admin만** | treasury realm | 앞으로의 서비스 수수료가 갈 곳을 바꾼다. Coo realm 자신은 안 된다. |
| `SetCardLength(n)` | admin 또는 governance | `400`. `0`–`4096`(`0`: 카드 없음) | 링크당 생성자의 storage deposit을 정한다(바이트당 100 ugnot이면 글자당 약 100 ugnot). 1회용 claim은 카드 몫을 그 claim의 서명자에게 환불한다. 새 캠페인에만 적용된다. |
| `SetClaimFee(ugnot)` | admin 또는 governance | `50,000`. `0`–`1,000,000` | 키퍼 role을 가진 제출자에게 claim마다 준다. 캠페인은 만들 때의 수수료를 계속 쓴다. |
| `SetSharedClaimsPerHour(n)` | admin 또는 governance | `300`. `1`–`10,000` | shared 캠페인 하나가 한 시간 구간에 받는 claim 수. 모든 shared 캠페인에 한꺼번에 적용된다. 탈취된 gatekeeper가 생성자가 캠페인을 멈추거나 옮기기 전까지 내줄 수 있는 양을 제한한다. |
| `SetHalted(halted)` | admin 또는 governance | `false` | 비상 정지. claim, `AddLinks`, `TopUp`, `CreateCampaign`을 멈춘다. `Close`, `Purge`, `RevokeLink`, `Extend`, `SetPaused`, `SetGatekeeper`, `Sweep`은 계속 된다. |
| `RegisterKeeper(addr, url)` / `UnregisterKeeper(addr)` | admin 또는 governance | 비어 있음 | `addr`가 먼저 키퍼 role을 가져야 한다. `url`은 `http://` 또는 `https://`, 출력 가능한 문자 256자 이하(`""`면 URL 없이 등록). 다시 등록하면 URL만 바뀐다. 목록에서 빼도 role은 남는다. |
| `Sweep(asset, to, amount)` | **admin만** | — | realm이 가진 `asset` 중 준비금을 넘는 부분(직접 보낸 코인, 발행자가 넣은 토큰)만 보낸다. `amount ≤ 0`이면 전부. 선물과 미지급 claim 수수료에는 손대지 못한다. |

Access realm(`gno.land/r/<ns>/coo/access`):

| 함수 | 호출 권한 | 참고 |
| ---- | --------- | ---- |
| `ProposeAdmin(addr)` | admin | 다음 admin을 지정한다. 새 제안이 이전 제안을 대신하고, `""`는 취소한다. 제안은 만료되지 않는다. |
| `AcceptAdmin()` | 제안된 주소 | 자리를 넘겨받는다. 이전 admin은 권한을 잃는다. |
| `GrantRole(id, addr)` / `RevokeRole(id, addr)` | admin, 또는 그 role의 grantor 멤버 | `1` keeper(admin 또는 governance), `2` treasury_manager(admin), `3` governance(admin). |
| `RenounceRole(id, addr)` | role 보유자 | `addr`는 자기 주소다. |
| `AddRole(label)` / `SetRoleLabel(id, label)` | admin | admin만 부여하는 role을 추가하거나 이름을 바꾼다. |

Treasury realm(`gno.land/r/<ns>/coo/treasury`): `Withdraw(to, amount, memo)`, `WithdrawToken(tokenKey, to, amount, memo)`. `treasury_manager` 멤버만 호출한다.

주소 인자는 모두 소문자 bech32여야 한다.

### 권장 사항

- **Admin은 multisig나 governance realm에 둔다.** admin 키가 새면 스스로 `treasury_manager`를 받아 인출할 수 있다. manager role을 따로 두는 것은 manager 키 유출만 막는다.
- **Governance는 권한을 빼앗을 수 없다.** 멤버는 설정을 함께 바꾸고 키퍼 role을 부여·회수하지만, admin 자리를 옮기거나, governance 멤버를 늘리거나, `treasury_manager`를 부여하거나, fee collector를 바꾸거나, sweep할 수 없다. 유출된 governance 키는 admin이 `RevokeRole(3, <address>)`로 회수한다.
- **키퍼를 내릴 때는 `RevokeRole(1, <keeper address>)`.** role을 회수하면 claim 수수료와 shared QR gatekeeping이 바로 멈춘다. `UnregisterKeeper`는 목록에서만 뺀다. 생성자는 `SetGatekeeper`로 shared 캠페인을 다른 키퍼로 옮긴다.
- **수수료와 카드 크기를 바꿔도 생성자는 안전하다.** 웹은 생성자에게 보여 준 카드 길이와 claim 수수료(`expectedCardLen`, `expectedClaimFee`)를 함께 보내므로, 그사이 바뀌면 비용이 오르는 대신 생성이 실패한다.
- **Admin도 governance도 캠페인 자금에는 손대지 못한다.** 캠페인을 닫고 환불받는 것은 그 캠페인의 생성자뿐이다.

## 2. 키퍼 설정

키퍼는 환경변수만 읽는다(`keeper/internal/config/config.go`). 기본값은 로컬 `dev` 체인에 맞춰져 있고, 다른 chain id에서는 아래 안전 검사가 켜진다.

### 체인과 계정

| 변수 | 기본값 | 의미 | 운영 |
| ---- | ------ | ---- | ---- |
| `COO_CHAIN_ID` | `dev` | chain id. realm이 다른 값을 알려 주면 시작하지 않는다. `COO_KEEPER_MNEMONIC`을 설정하면 반드시 직접 설정해야 한다. dev가 아닌 체인에서는 realm이 응답할 때까지 아무것도 받지 않는다(1초에서 두 배씩, 최대 30초 간격으로 다시 확인). | 설정한다. |
| `COO_RPC_URL` | `http://127.0.0.1:26657` | 조회, 시뮬레이션, claim 전송에 쓰는 gno.land RPC. | 그 체인의 `https://` 엔드포인트. |
| `COO_REALM` | 코드의 realm (`main`은 `gno.land/r/nym-coogift777/coo`) | Coo realm 경로. 모든 claim 서명에 들어가므로 웹의 `VITE_REALM`과 같아야 한다. | 배포한 realm 경로. |
| `COO_KEEPER_MNEMONIC` | dev 체인에서만 dev `keeper` 키 | 키퍼 계정의 니모닉. dev가 아닌 체인에서는 필수이고, `config/dev-accounts.json`의 공개 니모닉은 거부한다. | 이 키퍼만 쓰는 새 키에 GNOT를 조금 넣어 쓴다. 키퍼만 읽을 수 있는 파일에서 환경변수로 넘기고, 명령줄이나 저장소에는 절대 두지 않는다. |

키 하나에 키퍼 프로세스는 하나만 띄운다. 계정 sequence, 처리 중인 claim, rate limit, shared QR 검사가 그 프로세스 안에 있다.

### 배치와 클라이언트

| 변수 | 기본값 | 의미 | 운영 |
| ---- | ------ | ---- | ---- |
| `COO_KEEPER_ADDR` | `:8095` | 받을 주소(`:8095`는 모든 인터페이스). dev가 아닌 체인에서 loopback이 아니면 알림을 남긴다. | HTTPS 리버스 프록시 뒤에서 `127.0.0.1:8095`. |
| `COO_CORS_ORIGINS` | `*` | 허용할 브라우저 origin(쉼표 구분). `COO_TURNSTILE_HOSTNAMES`의 기본값이기도 하다. | 웹의 `https://` origin만. `*`는 쓰지 않는다. |
| `COO_TRUST_PROXY` | `false` | 프록시가 전달한 클라이언트 주소를 쓴다(기본은 `X-Forwarded-For`의 마지막 hop). IPv6 클라이언트는 /64와 /48 단위로 센다. | 프록시 뒤라면 `true`. |
| `COO_TRUSTED_PROXIES` | (없음: 직접 연결한 상대 모두) | 프록시 IP·CIDR(쉼표 구분). 여기서 온 요청만 전달 주소를 믿고, `X-Forwarded-For`를 오른쪽부터 읽으며 이 hop을 건너뛴다. 프록시가 두 단계면 둘 다 넣는다. | 프록시 주소(같은 호스트의 프록시면 `127.0.0.1/32,::1/128`). |
| `COO_CLIENT_IP_HEADER` | (없음: `X-Forwarded-For`) | 신뢰하는 프록시가 클라이언트 주소를 넣는 헤더. `COO_TRUST_PROXY=true`일 때만 쓴다. | 신뢰하는 프록시만 키퍼에 닿을 수 있을 때만. |
| `COO_RATE_LIMIT_PER_MIN` | `30` | 클라이언트마다 분당 `GET /v1/challenge`와 `POST /v1/claims` 수(토큰 버킷, `0`: 끔). `make keeper`는 600으로 띄운다. | 기본값. |
| `COO_READ_RATE_LIMIT_PER_MIN` | `300` | 클라이언트마다 분당 이벤트 조회와 스트림 연결 수(토큰 버킷, `0`: 끔). 제한기마다 클라이언트를 최대 100,000개까지 둔다. 다 차면 새 클라이언트는 자기 네트워크(IPv4 /24, IPv6 /32)와 한도의 4배를 함께 나눠 쓴다. | 기본값. |
| `COO_MAX_STREAMS` / `COO_MAX_STREAMS_PER_IP` | `2000` / `4` | 동시 이벤트 스트림(SSE)의 전체 상한과 클라이언트당 상한. `0`이면 기본값. | 기본값. |
| `COO_IPV6_48_FACTOR` | `8` | IPv6 /48 하나에 속한 /64들은 합쳐서 클라이언트당 한도(요청, shared claim, 스트림)의 이 배수까지 쓴다. `0`이면 /48 단계를 끈다. | 기본값. |
| `COO_CLAIM_TIMEOUT` | `90s` | claim 요청 하나의 전체 시간(체인 조회, 큐, 전송). tx 하나는 큐에서 나온 때부터 따로 60초 제한이 있다. | 기본값. |
| `COO_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`(잘못된 값이면 `info`). | `info`. |

프록시는 클라이언트 주소를 `X-Forwarded-For`(또는 `COO_CLIENT_IP_HEADER`로 정한 헤더)에 넘겨야 하고, 이벤트 스트림을 버퍼링하거나 일찍 끊으면 안 된다(키퍼는 스트림에 `X-Accel-Buffering: no`를 보낸다).

### Shared QR gatekeeper

| 변수 | 기본값 | 의미 | 운영 |
| ---- | ------ | ---- | ---- |
| `COO_SHARED` | `true` | 이 키퍼를 지정한 shared QR 캠페인의 gatekeeper를 맡는다. | Turnstile과 `COO_DATA_DIR`을 갖춘 `true`, 아니면 `false`. |
| `COO_TURNSTILE_SECRET` / `COO_TURNSTILE_SITEKEY` | (없음) | Cloudflare Turnstile 키. 둘 다 설정하거나 둘 다 비운다. dev가 아닌 체인에서 `COO_SHARED=true`면 필수다. | 둘 다 설정한다. secret은 니모닉과 같이 다룬다. |
| `COO_TURNSTILE_HOSTNAMES` | `COO_CORS_ORIGINS`의 호스트 | Turnstile 토큰을 받을 사이트 호스트. `*`(또는 이 값 없이 `COO_CORS_ORIGINS=*`)면 검사를 끄고, dev가 아닌 체인에서는 거부한다. | `COO_CORS_ORIGINS`를 명시하고 비워 둔다. |
| `COO_SHARED_ALLOW_NO_CAPTCHA` | `false` | dev가 아닌 체인에서 Turnstile 없이 shared 캠페인을 받는다. | 설정하지 않는다. 테스트 전용. |
| `COO_CHALLENGE_SECRET` | `COO_DATA_DIR`에 저장된 값, 없으면 시작마다 무작위 | 챌린지의 HMAC 키. 설정하면 32바이트 이상이어야 한다. | `COO_DATA_DIR`과 함께 비워 두거나(한 번 만들어 보관), 32바이트 이상의 무작위 값(예: hex 64자). |
| `COO_CHALLENGE_BIND_IP` | `false` | 챌린지를 받아 간 클라이언트 네트워크에 묶는다. 네트워크를 옮기는 휴대폰은 처음부터 다시 한다. | 선택. |
| `COO_POW_BITS` | `18` | proof-of-work 난이도(비트, `0`이면 18, 32 초과는 거부). | 기본값. |
| `COO_SHARED_PER_IP` / `COO_SHARED_IP_WINDOW` | `3` / `24h` | 기간 안에 캠페인당 클라이언트마다 허용하는 shared claim 수(`0`: 제한 없음). | 기본값. |
| `COO_DATA_DIR` | (없음: 메모리만) | 인덱싱한 이벤트와 커서, 사용한 챌린지, 클라이언트별 claim 수, 챌린지 secret을 두는 pebble 저장소. dev가 아닌 체인에서 `COO_SHARED=true`면 필수다. 디렉터리 하나에 키퍼 하나. 지우면 백필 구간을 다시 인덱싱할 뿐이다. 시작할 때 디렉터리(안의 디렉터리 포함)를 0700, 파일을 0600으로 바꾸고, 새로 만드는 파일도 0600으로 만든다. dev가 아닌 체인에서 디렉터리가 다른 사용자에게 열려 있으면 시작하지 않는다. | 키퍼만 읽을 수 있는 영구 저장소에 둔다. |

### Claim 비용과 전달

| 변수 | 기본값 | 의미 | 운영 |
| ---- | ------ | ---- | ---- |
| `COO_GAS_FEE` | `auto` | `auto`는 tx마다 체인 gas price × 1.2로 계산하고 `COO_MAX_GAS_PRICE`를 지킨다. 고정 금액(`50000ugnot`)은 gas와 상관없이 tx마다 내고, `COO_MAX_GAS_PRICE`를 보지 않으며, 가득 찬 묶음 tx에 대한 체인 최소값도 넘어야 한다. | `auto`. |
| `COO_MAX_GAS_PRICE` | `5` | 키퍼가 보내는 최고 체인 gas price. 단위는 1000 gas당 ugnot(`3`, `2.5`)이고, `0`이면 상한이 없다. 키퍼는 `COO_GAS_PRICE_INTERVAL`마다 gas price를 읽는다. 상한을 넘으면 새 claim은 `relay_paused`(이유 `gas_price_high`)를 받고, 큐의 claim은 가격이 상한 이하로 돌아오거나 요청 시간이 다 될 때까지 기다린다. 그동안 수령인은 자기 지갑으로 받을 수 있다. | 혼자 나가는 claim의 비용(gasWanted × gas price × 1.2, 1회용 ugnot claim은 약 27M gas)이 버는 돈, 즉 전달하는 캠페인의 claim 수수료와 1회용 링크의 카드 환불의 합보다 작게 정한다. |
| `COO_MIN_CLAIM_FEE` | `0`(수수료 무관) | `claimFee`(ugnot)가 이보다 낮은 캠페인을 `fee_too_low`로 거절한다. 수령인은 자기 지갑으로 받는다. | `COO_MAX_GAS_PRICE`에서 혼자 나가는 claim을 메울 수 있는 가장 낮은 claim 수수료. |
| `COO_ASSET_ALLOWLIST` | (없음: 모든 자산) | 이 키퍼가 전달할 GRC20 토큰 키(쉼표 구분). ugnot은 언제나 전달한다. 그 밖의 토큰은 `asset_not_served`. | 보유자에게 귀한 토큰만 넣는다. faucet이 있거나 공급이 싼 토큰은 넣지 않는다("수지" 참고). |
| `COO_BATCH_MAX` | `2` | tx 하나에 묶는 claim 수(1–50, `1`: 묶지 않음). claim 여러 개를 담은 tx가 시뮬레이션이나 체인에서 실패하면, 그 claim들을 tx 하나에 하나씩 다시 보낸다. 그 tx마다 보내기 전에 전달 상태, 실패 예산, claim 종료 여유 시간을 다시 확인한다. | 기본값. |
| `COO_MAX_DEPOSIT` | (없음: 체인 기본값) | claim 메시지 하나의 storage deposit 상한. 양수 ugnot 금액(`1000000ugnot`)이고, 다른 값이면 키퍼가 멈춘다. 정하지 않으면 claim 메시지에 상한을 싣지 않고 체인의 기본 deposit 한도가 적용된다. | 배포를 어떻게 운영하는지에 따라 정하는 운영 설정이다. 어떤 자산을 전달하는지, claim 하나에 키퍼가 storage deposit을 얼마까지 낼지에 따라 정한다. 예를 들어 GRC20 토큰을 처음 받는 주소가 있으면 키퍼가 토큰 realm에 약 0.2 GNOT를 맡긴다. |
| `COO_CLAIM_END_MARGIN` | `30s` | claim 기간이 이 시간 안에 끝나는 캠페인의 claim은 들어올 때와 큐에서 나올 때 `inactive`로 거절한다. 그렇게 늦게 보낸 claim은 시뮬레이션을 통과하고도 끝난 뒤의 블록에 들어갈 수 있다. `0s`면 끈다. | 기본값. |
| `COO_GAS_WANTED` / `COO_GAS_WANTED_GRC20` | `40000000` / `50000000` | ugnot / GRC20 claim 하나의 gas 상한이고, claim 비용이 아니다. 키퍼는 이 상한 안에서 시뮬레이션 gas + 20% + 0.5M을 요청하고, 체인은 실제로 쓴 양과 상관없이 요청한 gas 전체의 수수료를 받는다. | 기본값. |

### 체인 실패 예산

| 변수 | 기본값 | 의미 |
| ---- | ------ | ---- |
| `COO_FAIL_PER_CAMPAIGN` / `COO_FAIL_PER_CREATOR` | `3` / `5` | `COO_FAIL_WINDOW` 안에 체인에서 이만큼 실패한 캠페인 / 생성자는 `COO_FAIL_COOLDOWN` 동안 전달하지 않는다(`relay_paused`). `0`이면 끈다. |
| `COO_FAIL_WINDOW` / `COO_FAIL_COOLDOWN` | `1h` / `1h` | 세는 기간과 멈추는 기간. 0보다 커야 한다. |
| `COO_BREAKER_FAILURES` | `10` | `COO_BREAKER_WINDOW` 안에 체인에서 실패한 claim이 이만큼이고 블록에 들어간 claim의 `COO_BREAKER_RATIO` 이상이면, `COO_BREAKER_PAUSE` 동안 모든 claim을 거절하고 webhook으로 알린다. `0`이면 끈다. |
| `COO_BREAKER_WINDOW` / `COO_BREAKER_RATIO` / `COO_BREAKER_PAUSE` | `10m` / `0.25` / `5m` | 차단기의 기간, 비율(0 초과 1 이하), 멈춤 시간. |

기본값이 운영에 맞다. 수는 메모리에만 있고 재시작하면 처음부터 센다. [interfaces.ko.md](interfaces.ko.md)("체인 실패 예산")를 본다.

### 잔고와 알림

| 변수 | 기본값 | 의미 | 운영 |
| ---- | ------ | ---- | ---- |
| `COO_MIN_BALANCE` | `1000000`(1 GNOT) | 잔고가 이보다 적으면 claim은 `relay_paused`(이유 `low_balance`)가 되고 `/readyz`는 503을 준다(`/healthz`는 200 그대로). `0`이면 끈다. | 기본값 이상. 바쁜 한 시간의 gas를 메울 만큼 올린다. |
| `COO_BALANCE_INTERVAL` | `30s` | 잔고를 확인하는 간격. | 기본값. |
| `COO_BALANCE_FAILURES` | `3` | 연속으로 이만큼 잔고 확인이 실패하면 잔고를 알 수 없는 것으로 본다(1–100). dev가 아닌 체인에서는 확인이 다시 성공할 때까지 claim이 `relay_paused`(이유 `balance_unknown`)를 받고 `/readyz`는 503(`status: balance_unknown`)을 준다. dev 체인에서는 경고만 남긴다. 잔고로는 네이티브 `ugnot` 코인만 센다. | 기본값. |
| `COO_ROLE_INTERVAL` | `60s` | 키퍼 계정에 키퍼 role이 있는지(`IsKeeper`) 확인하는 간격. role이 없으면 새 claim은 `relay_paused`(이유 `no_keeper_role`)를 받고, 큐의 claim은 role이 돌아올 때까지 기다린다. 0보다 커야 한다. | 기본값. |
| `COO_GAS_PRICE_INTERVAL` | `10s` | `COO_MAX_GAS_PRICE`와 비교할 체인 gas price를 읽는 간격. 0보다 커야 한다. | 기본값. |
| `COO_ALERT_WEBHOOK_URL` | (없음) | 잔고 부족, 잔고를 읽지 못함, 회복, 차단기 열림, 키퍼 role을 잃거나 되찾음을 알리는 webhook(본문 `{"text","content"}`: Slack과 Discord 형식). 잔고 부족이나 잔고를 읽지 못하는 상태가 이어지면 6시간마다 다시 알린다. | 설정한다. 비밀값으로 다룬다. |

### 이벤트 인덱서

| 변수 | 기본값 | 의미 | 운영 |
| ---- | ------ | ---- | ---- |
| `COO_INDEXER` | `true` | Coo 이벤트를 인덱싱해 내준다(`/events`, SSE). | `true`. 대시보드가 쓴다. |
| `COO_INDEX_SOURCE` | `rpc` | `rpc`는 `COO_RPC_URL`로 블록을 훑고, `txindexer`는 gnolang tx-indexer의 GraphQL API에서 Coo tx를 구간 단위로 읽는다. 두 소스의 이벤트와 `txHash`는 같다. 조회와 claim은 언제나 RPC를 쓴다. | 체인에 tx-indexer가 있으면 `txindexer`(RPC 부담이 적다), 없으면 `rpc`. |
| `COO_TX_INDEXER_URL` | (없음) | `txindexer`일 때 필수. GraphQL 엔드포인트(`https://indexer.example/graphql/query`)나 base URL(`/graphql/query`를 붙인다). chain id가 `COO_CHAIN_ID`와 같아야 한다. | 같은 체인의 `https://` 엔드포인트. |
| `COO_INDEX_INTERVAL` | `2s` | 폴링 간격. | 기본값. |
| `COO_INDEX_BACKFILL` | `2000` | 저장소가 비었을 때 훑는 최근 블록 수(`COO_DATA_DIR`에 커서가 있으면 무시). | 기본값. |
| `COO_INDEX_RESET_AFTER` | `5m` | 블록 hash로 판단할 수 없을 때, 소스가 인덱싱한 높이보다 낮은 상태가 이만큼 이어지면 리셋된 체인으로 보고 저장된 이벤트를 지운다. 블록 hash가 바뀌면 바로 지운다. | 기본값. |
| `COO_EVENT_RETENTION` | `4320h`(180일) | 이보다 오래된 이벤트를 한 시간마다 지운다(`0`: 영원히 둔다). | 기본값. |

### 시작 검사와 값 형식

dev가 아닌 체인에서 키퍼는 다음 경우 시작하지 않는다.

- `COO_KEEPER_MNEMONIC`이 비었거나 `config/dev-accounts.json`의 키일 때
- `COO_SHARED=true`인데 Turnstile이나 `COO_DATA_DIR`이 없을 때(테스트 전용 `COO_SHARED_ALLOW_NO_CAPTCHA=true`면 둘 다 통과한다)
- Turnstile을 켰는데 사이트 호스트를 알 수 없을 때(`COO_TURNSTILE_HOSTNAMES=*`, 또는 이 값 없이 `COO_CORS_ORIGINS=*`)
- `COO_CHALLENGE_SECRET`이 32바이트보다 짧을 때
- `COO_DATA_DIR`을 키퍼 사용자 전용(디렉터리 0700, 파일 0600)으로 만들 수 없을 때
- `COO_KEEPER_ADDR`가 loopback이 아닌데 `COO_TRUSTED_PROXIES` 없이 `COO_TRUST_PROXY=true`이거나 `COO_CLIENT_IP_HEADER`를 설정했을 때

dev 체인은 이를 허용한다(일부는 경고를 남긴다). 어느 체인이든 `COO_CHAIN_ID`를 직접 정하지 않고 니모닉을 주면 키퍼가 멈춘다.

- 참·거짓 값(`COO_TRUST_PROXY`, `COO_INDEXER`, `COO_SHARED`, `COO_CHALLENGE_BIND_IP`, `COO_SHARED_ALLOW_NO_CAPTCHA`)은 Go의 `strconv.ParseBool` 형식(`true`/`false`, `1`/`0`, …)이다. 그 밖의 값이면 키퍼가 멈춘다. 비우면 기본값이다.
- 개수나 기간이 음수이거나, gas 상한이 0 이하면 키퍼가 멈춘다. `COO_MAX_DEPOSIT`이 양수 ugnot 금액이 아니어도 멈춘다.
- `COO_CLOSE_INTERVAL`, `COO_CLOSE_GRACE`, `COO_GAS_WANTED_CLOSE`, `COO_MIN_CARD_LEN`은 더 읽지 않는다. 설정돼 있으면 알림을 남기고 무시한다.

### 키퍼 role

키퍼 계정은 키퍼 role을 가져야 한다(`GrantRole(1, <keeper address>)`, 1장). 없으면 realm이 claim 수수료를 주지 않고 shared 캠페인의 gatekeeper도 될 수 없으므로, 키퍼는 claim을 전달하지 않는다. 시작할 때와 `COO_ROLE_INTERVAL`마다 role을 확인하고, role을 다시 받을 때까지 새 claim은 `relay_paused`(이유 `no_keeper_role`)로 응답하고 큐의 claim은 붙잡아 두며, role을 잃은 때와 되찾은 때 알린다. 지금 상태는 `GET /v1/status`로 본다. 클라이언트가 찾을 수 있게 `RegisterKeeper`로 URL을 등록하고, `https://keeper.example/v1/config`가 같은 `realm`과 `keeper` 주소를 알려 주는지 확인한다.

### 수지

- 키퍼는 제출하는 모든 claim의 gas를 낸다. realm은 캠페인의 claim 수수료로 이를 갚는다. 생성자가 선물마다 미리 넣는 이 수수료는 키퍼 계정이 키퍼 role을 가진 동안만 지급된다. 1회용 링크(fixed, sealed)의 claim은 링크의 메시지 카드도 지우고, VM이 그 storage deposit을 서명자에게 환불한다.
- claim 비용: 키퍼는 gasWanted = 시뮬레이션 사용량 + 20% + 0.5M을 요청하고, 체인은 실제로 쓴 양과 상관없이 gasWanted 전체의 수수료를 받는다. `COO_GAS_FEE=auto`이면 수수료는 gasWanted × gas price × 1.2다. 1회용 ugnot claim은 로컬 gnodev에서 약 27M gas를 쓰므로([interfaces.ko.md](interfaces.ko.md) "저장 구조와 비용"), 1,000 gas당 1 ugnot이면 약 40,000 ugnot이 든다.
- claim 수입: claim 수수료(기본 50,000 ugnot)와 카드 환불(카드 글자당 약 100 ugnot, 기본 400자 카드에서 37,500 ugnot 측정)이다. shared claim은 카드 환불이 없고 수령인 주소의 storage deposit(약 4,000 ugnot)을 내므로, 기본 수수료에서는 거의 남지 않는다. 묶음 claim은 claim당 gas가 더 적다.
- 수령인이 자기 지갑으로 받으면 gas를 직접 내고 카드 환불을 받으며, 수수료는 지급되지 않는다. 생성자는 닫을 때 그 수수료를 돌려받는다.
- storage 환불을 보류하는 체인(ugnot이 restricted denom인 체인)에서는 키퍼가 claim 수수료만 받는다.
- 토큰을 처음 받는 주소로 가는 GRC20 선물은 토큰 realm에 약 0.17 GNOT의 storage deposit을 키퍼가 낸다. 수령인은 잔고를 비워 이를 돌려받을 수 있다. `COO_ASSET_ALLOWLIST`에는 귀한 토큰만 둔다.
- 키퍼는 캠페인을 닫거나 purge하지 않는다. claim 수수료와 카드 환불이 유일한 수입이다. 잔고(`COO_MIN_BALANCE`, `COO_ALERT_WEBHOOK_URL`)를 지켜보고 채운다.

## 3. 웹 빌드 변수

웹은 정적 SPA다. 설정은 빌드할 때 읽어 번들에 넣으므로 모두 공개값이고, 바꾸려면 다시 빌드해야 한다. `web/.env.example`에 목록이 있다. `make web`(개발 서버)은 `web/.env.development`(로컬 gnodev)를 읽고, `web/.env.local`이 있으면 그 값이 우선한다.

| 변수 | 필수 | 기본값(개발 서버) | 의미 | 권장 |
| ---- | ---- | ----------------- | ---- | ---- |
| `VITE_CHAIN_ID` | 예 | `dev` | 앱이 서명하는 chain id. | 그 체인의 id. |
| `VITE_RPC_URL` | 예 | `http://127.0.0.1:26657` | 조회, 시뮬레이션, tx 대기에 쓰는 RPC. Content-Security-Policy에서도 허용된다. | `https://` 엔드포인트. |
| `VITE_KEEPER_URL` | 예 | `http://127.0.0.1:8095` | 키퍼 API. Content-Security-Policy에서도 허용된다. | `https://keeper.example`. 사이트 origin을 키퍼의 `COO_CORS_ORIGINS`에 넣는다. |
| `VITE_REALM` | 아니요 | 코드의 realm (`main`은 `gno.land/r/nym-coogift777/coo`) | Coo realm 경로. 키퍼의 `COO_REALM`과 같아야 한다. GRC20 `Approve`의 spender를 여기서 유도하고, `ConfigJSON().address`가 다르면 생성과 top-up을 거절한다. | realm을 다른 경로에 배포했다면 반드시 설정한다. |
| `VITE_SITE_ORIGIN` | 아니요 | (페이지를 내준 origin) | 사이트의 정식 origin(scheme과 host만). 링크 URL과 링크 키 메시지에 이 값을 쓰고, 다른 origin에서는 링크 생성·등록·복구를 막는다. | 설정한다(예: `https://coo.example`). 없으면 다른 주소(스테이징 사이트)에서 만든 링크를 실제 도메인에서 복구할 수 없다. |
| `VITE_SITE_URL` | 아니요 | `VITE_SITE_ORIGIN` | 링크 미리보기 이미지(`og:image`)의 절대 URL 기준. `https://` URL이며 경로는 붙여도 되지만 인증 정보, query, fragment는 넣지 않는다. 둘 다 없으면 상대 URL이 되어 일부 크롤러는 이미지를 보여 주지 않는다. | `VITE_SITE_ORIGIN`을 설정했다면 비워 둔다. |
| `VITE_MAX_GAS_PRICE` | 아니요(없으면 빌드가 경고) | (상한 없음) | 앱이 지갑 tx를 보내는 최고 체인 gas price. 단위는 1000 gas당 ugnot(`3`, `2.5`. 소수점 6자리 이하). | 설정한다. |
| `VITE_DEV_WALLET` | 아니요 | `.env.development`에서 `true` | `true`면 dev 지갑(공개 니모닉)을 번들한다. `dev`가 아닌 체인에서는 빌드가 거부한다. | `false`. |

빌드에만 쓰는 설정(`web/vite.config.ts`가 읽고, 번들에 넣지 않는다):

| 변수 | 기본값 | 의미 | 권장 |
| ---- | ------ | ---- | ---- |
| `COO_CSP` | `enforce` | `report-only`는 정책을 `Content-Security-Policy-Report-Only`로 보낸다. `off`는 정책을 빼며, `COO_ALLOW_DEV_DEFAULTS` 없이는 거부한다. | `enforce`. `report-only`는 정책이 무엇을 막는지 찾을 때만. |
| `COO_HSTS_INCLUDE_SUBDOMAINS` | `false` | `true`면 `Strict-Transport-Security`에 `includeSubDomains`를 붙인다. 브라우저가 1년 동안 사이트 도메인의 모든 서브도메인에서 평문 HTTP를 거부한다. | 도메인 전체를 관리하고 모든 서브도메인이 HTTPS일 때만. |
| `COO_ALLOW_DEV_DEFAULTS` | (끔) | `1` 또는 `true`면 빌드가 로컬 기본값을 쓸 수 있다(CI, 로컬 확인). | 서비스할 빌드에는 쓰지 않는다. |
| `COO_WEB_PORT` | `5175` | 로컬 Vite 서버의 포트. | 로컬 전용. |
| `COO_WEB_HOST` | `localhost` | 로컬 Vite 서버(`make web`, `pnpm dev`, `pnpm preview`)가 받을 주소. 비워 두면 이 컴퓨터에서만 앱을 열 수 있다. `all`이면 모든 네트워크 인터페이스에서 받고(같은 네트워크의 휴대폰에서 열 때), 그 밖의 값은 바인드할 호스트 이름이나 IP 주소다. | 비워 둔다. `all`은 믿을 수 있는 네트워크에서 필요할 때만. |

`pnpm build`(`make build`도 실행한다)는 `VITE_SITE_ORIGIN`, `VITE_SITE_URL`, `VITE_MAX_GAS_PRICE` 중 하나라도 형식이 틀리거나 `dev`가 아닌 체인에서 `VITE_DEV_WALLET=true`면 실패하고, `COO_ALLOW_DEV_DEFAULTS`가 없으면 `VITE_CHAIN_ID`, `VITE_RPC_URL`, `VITE_KEEPER_URL` 중 하나라도 없을 때 실패한다.

### 빌드 결과

- `web/dist`에 정적 파일이 생긴다. `index.html`, `/assets` 아래의 내용 해시 파일, public 파일이다. source map은 만들지 않는다.
- `web/dist/_headers`에는 함께 내줄 응답 헤더가 있다. `web/public/_headers`에서 온 `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, `nosniff`, `no-referrer`, HSTS, `Permissions-Policy`, `/assets`의 긴 캐시, 그리고 빌드가 `VITE_RPC_URL`과 `VITE_KEEPER_URL`로 채우는 Content-Security-Policy(사이트용 하나, Cloudflare Turnstile도 허용하는 claim 화면 `/c/*`용 하나)다.
- 검색 엔진은 메인넷 빌드(`VITE_CHAIN_ID=gnoland-1`)만 색인한다. 다른 체인용 빌드는 `_headers`에서 모든 페이지에 `X-Robots-Tag: noindex, nofollow`를 더한다. 어느 체인에서든 claim 화면(`/c/*`)과 캠페인의 관리·인쇄 화면은 이 헤더와 함께 나간다. `web/dist/robots.txt`는 크롤링을 허용해 크롤러가 이 헤더를 읽게 한다. `VITE_SITE_ORIGIN`을 설정한 메인넷 빌드는 `web/dist/sitemap.xml`(홈 화면)도 만들고 robots.txt에 그 위치를 적는다.
- 모르는 경로(`/c/<id>` 같은 클라이언트 경로)에는 `index.html`을 내주고, `_headers`의 헤더를 함께 보낸다. `_headers` 형식을 읽지 않는 정적 호스트는 같은 헤더를 직접 설정해야 한다.
- 릴리스 뒤 claim 화면과 생성 화면을 열어 브라우저 콘솔에 Content-Security-Policy 오류가 없는지 확인한다.
