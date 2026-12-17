# Coo 인터페이스

[English](interfaces.md) | **한국어**

컨트랙트, 키퍼, 웹이 함께 지키는 약속이다. 현재 구현 기준으로 정리했다. 아래 값을 바꿀 때는 세 컴포넌트를 같이 바꿔야 한다.

## 1. 링크 형식과 키

```
<web origin>/c/<campaignId>#k=<secret>
```

- `secret`은 32바이트를 base64url로 인코딩한 값이다(패딩 없이 43자).
  - fragment(`#` 뒤)는 브라우저가 서버로 보내지 않는다. 그래서 웹 서버, 키퍼, 체인 어디에도 남지 않는다.
- 체인에 등록하는 공개키는 ed25519 seed에서 만든 공개키이고, 소문자 hex 64자다. seed는 다음 중 하나다.
  - PIN이 없으면 `secret` 그대로.
  - PIN 캠페인(옵션 `pin`)이면 `scrypt(password=PIN, salt="coo:pin:v1|" ‖ secret, N=2^15, r=8, p=1, dkLen=32)`.
  - 여기서 `secret`은 base64url `#k=` 값의 43자 텍스트가 아니라 그것을 디코딩한 32바이트 원본이다. 카드와 seal의 HMAC 키도 같은 32바이트를 쓴다.
- 결정적 링크 키(웹 `src/lib/linkKeys.ts`):
  - 생성자 지갑이 아래 메시지에 Adena `SignArbitrary`로 서명한다. 서명은 RFC 6979라서 같은 키로 서명하면 결과가 항상 같다.
  - v4는 gno sign-data 형식(Adena 1.24 이상, tm2 `std.SignDataPayload`)으로 서명한다. 서명되는 `sign/MsgSignData`에는 텍스트 그대로, 지갑이 브라우저에서 읽은 요청 페이지의 origin, purpose `coo/link-keys`가 들어간다. v1~v3는 이전 문서(텍스트를 base64로, origin과 purpose 없음)에 서명하는데, Adena 1.24 이상은 이 문서에 서명하지 않는다. 지갑이 거절하면 v2·v3 캠페인은 같은 캠페인과 nonce의 v4 메시지에 sign-data로 서명해 v4 master로 대신 유도한다. 그래서 변경 전에 만든 캠페인도 링크를 만들 수 있고, 그 링크는 같은 방식으로 복구된다. 이전 서명으로 만든 링크와 v1 캠페인의 모든 링크는 그때 브라우저 저장소나 CSV 백업, 또는 이전 문서에 아직 서명하는 지갑으로만 복구된다.
  - **v4(캠페인별, 새 캠페인의 기본값)**: v3와 같되 옵션은 `k4=<hex 32자>`, 메시지는 아래 한 줄이다(sign-data 형식에서 Ledger가 줄바꿈에 서명하지 못하므로 한 줄로 쓴다). 지갑이 서명 문서에 페이지의 origin을 넣으므로, 다른 사이트가 요청해 받은 서명으로는 다른 링크가 유도된다.

    ```
    Coo link keys v4 for campaign #<campaignId> on <web origin> (chain <chainId>, realm <realm>, account <creator address>, nonce <k4 nonce>). Sign only on <web origin>: this signature unlocks the gift links of campaign #<campaignId>, so never sign it for another site. It is not a transaction and costs nothing.
    ```

  - **v3(캠페인별, `k3` 옵션이 있는 캠페인)**: 웹이 캠페인을 만들 때 128비트 랜덤 nonce를 옵션 `k3=<hex 32자>`에 넣는다. 그 캠페인의 링크는 아래 v2 메시지에서 첫 줄을 `Coo link keys v3`로 바꾼 메시지(`nonce: <k3 nonce>`)의 서명에서 유도한다. 서명 하나가 유출돼도 그 캠페인 하나만 노출된다. nonce는 캠페인이 생긴 뒤에야 알 수 있으므로, 피싱 사이트가 앞으로 만들 캠페인의 서명을 미리 받아 둘 수도 없다. 대신 캠페인마다 서명을 한 번씩 한다. v2와 달리, 지갑이 ECDSA 서명의 두 가지 유효한 형태 중 어느 것을 돌려줘도 master가 같다(아래 master 참고).
  - **v2(캠페인별, `k2` 옵션이 있는 캠페인)**: v3와 같되 옵션은 `k2=<hex 32자>`, 메시지는 아래와 같다. 이 방식으로 만든 캠페인은 계속 이 방식으로 유도한다.

    ```
    Coo link keys v2
    site: <웹 origin>
    chain: <chainId>
    realm: <realm>
    account: <생성자 주소>
    campaign: <campaignId>
    nonce: <k2 nonce>

    Sign only on <웹 origin>. This signature unlocks the gift links of campaign #<campaignId>: never sign this message for another site.
    It is not a transaction and costs nothing.
    ```

  - **v1(계정 전체, `k2`나 `k3` 옵션이 없는 기존 캠페인)**: 아래 메시지 서명 하나로 그 계정의 v1 캠페인 링크를 모두 유도한다. 기존 캠페인은 계속 이 방식으로 복구한다.

    ```
    Coo link keys v1
    site: <웹 origin>
    chain: <chainId>
    realm: <realm>
    account: <생성자 주소>

    Sign only on <웹 origin>. This signature unlocks every gift link of this account: never sign this message for another site.
    It is not a transaction and costs nothing.
    ```

  - 캠페인의 버전은 옵션에서 읽는다. `k4=`(v4)가 먼저, 다음은 `k3=`(v3), `k2=`(v2) 순이고, 모두 없으면 v1이다. 캠페인은 항상 만들어진 버전으로 유도하므로 기존 링크도 같은 방식으로 복구된다.
  - **v1 서명을 가진 사람은 그 계정의 모든 v1 링크와 PIN을 만들 수 있다**(v2~v4 서명은 그 캠페인 하나). 그래서 메시지에 사이트 origin을 넣고, 다른 사이트에서는 서명하지 말라고 경고한다. origin이 바뀌면 다른 링크가 유도된다. 도메인을 옮길 때는 옛 origin에서 링크를 CSV로 백업해 둔다.
  - 서명(64바이트 compact secp256k1 `r ‖ s`)에서 아래 값을 차례로 만든다.
    - v1, v2: `master = sha256(signature bytes)`. 지갑이 돌려준 바이트 그대로다.
    - v3, v4: `master = sha256("coo:master:v<N>|" ‖ r ‖ s')`. `<N>`은 버전(`3` 또는 `4`)이다. `s'`는 `s`의 low 형태다(`s > n/2`이면 `s' = n − s`, `n`은 secp256k1 위수). `(r, s)`와 `(r, n − s)`는 같은 메시지의 유효한 서명이므로, 지갑이 어느 쪽을 돌려줘도 같은 링크가 유도된다.
    - `secret_i = HMAC-SHA256(master, "coo:link:v1|<campaignId>|<i>")`
    - `pin_i = HMAC-SHA256(master, "coo:pin:v1|<campaignId>|<i>")`의 앞 8바이트를 정수로 읽어 `mod 10^6` 한 값(0으로 채운 6자리).
  - 브라우저 저장소를 잃어도 같은 지갑으로 다시 서명하면 `i = 0…linkCount+25` 범위를 유도해 체인의 공개키와 대조하고 링크를 복구한다.
  - master는 메모리에만 둔다. 링크 secret은 `localStorage`(`coo:links:v1:<chainId>:<realm>:<id>`)에 캐시하고 CSV로 내보낼 수 있다.

## 2. claim 서명 메시지

```
coo:claim:v1|<chainId>|<realmPath>|<campaignId>|<recipient>|<keeper>
```

- `<realmPath>`는 배포된 realm 경로다. 코드에 적힌 namespace로 `gno.land/r/<ns>/coo`이다(`main`에서는 `gno.land/r/nym-coogift777/coo`, `scripts/paths.sh realm`). realm이 init에서 읽은 자기 패키지 경로, 키퍼 `COO_REALM`, 웹 `VITE_REALM`이 모두 같아야 한다.

- 링크 키로 이 UTF-8 바이트열에 ed25519 서명을 하고, 결과를 hex 128자로 보낸다.
- 체인, realm, 캠페인, 수령인, 수수료 수령자(keeper)가 모두 서명에 묶인다. 그래서 중간에 가로챈 사람이 돈의 목적지를 바꿀 수 없다.
- realm은 **서명된 `keeper`가 claim을 제출한 쪽일 때만** claim을 받는다. 제출한 쪽은 realm을 부른 직전 realm의 주소다(사용자가 직접 부르면, 즉 MsgCall·MsgRun이면 tx 서명자). claim 수수료(제출한 쪽이 키퍼 role을 가졌을 때)와 1회용 claim의 카드 storage 환불은 제출한 쪽에 가므로, mempool에서 키퍼 tx를 복사해 먼저 제출해 이를 가로채는 front-run이 막힌다. 둘 다 언제나 링크 소유자가 고른 키퍼에게 간다.
- 직접 제출(self-claim)할 때는 `keeper = recipient`로 서명한다. 수령인이 gas를 내고, 키퍼 role이 있든 없든 claim 수수료는 받지 않는다. 그 수수료는 캠페인에 남는다. 메시지 카드의 storage 환불은 수령인이 받는다.
- 테스트 벡터는 `contracts/scripts/vectors`에 있다.

## 3. Realm `gno.land/r/nym-coogift777/coo` (`main`의 경로)

### 패키지 구성

| 패키지                              | 종류  | 내용                                                                                                                                          |
| ----------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `gno.land/p/nym-coogift777/access/v0`     | pure  | `access.Manager`: `gno.land/p/nt/ownable/v0`에 담긴 admin(2단계 이전 `ProposeAdmin`/`AcceptAdmin`)과 번호가 붙은 role(`AddRole`, `SetRoleGrantor`, `Grant`, `Revoke`, `Renounce`). role은 admin이나 그 role의 grantor role 멤버가 부여한다. 오류는 `*access.Error{Code, Detail}`로 돌려준다. |
| `gno.land/p/nym-coogift777/coo/fault/v0`  | pure  | 오류 코드와 `*fault.Error{Code, Detail}`. realm은 `coo: <code>: <detail>` 형식으로 panic한다.                                                   |
| `gno.land/p/nym-coogift777/coo/linkkey/v0`| pure  | 링크 키 암호: 공개키 정규화, claim 메시지와 서명 검증, 봉인 금액 커밋(`SealCommit`).                                                             |
| `gno.land/p/nym-coogift777/coo/campaign/v0`| pure | 도메인 모델: `Campaign`·`Link` 엔티티, 규칙(`Check*`), 상태 전이, `Fees`, 입력 검증, `AddLinks` 항목 파싱.                                         |
| `gno.land/p/nym-coogift777/coo/v0`        | pure  | 저장: 캠페인과 인덱스, 압축한 링크·카드·수령인, 자산별 예치 합계. `Store`가 상태 전이와 저장을 함께 적용한다.                                         |
| `gno.land/r/nym-coogift777/coo/access`    | realm | Coo realm과 treasury의 권한 저장소. admin, role `keeper`(1)·`treasury_manager`(2)·`governance`(3). 두 realm은 읽기만 한다(`IsAdmin`, `IsAuthority`, `HasRole`). 아래 "권한" 참고. |
| `gno.land/r/nym-coogift777/coo/treasury`  | realm | 서비스 수수료를 받는 금고. access realm의 `treasury_manager` role(id 2)이 `Withdraw`/`WithdrawToken`한다.                                                              |
| `gno.land/r/nym-coogift777/coo`           | realm | 공개 API. 권한, 자산 이동(`Asset` 인터페이스: ugnot·GRC20), 이벤트와 조회 JSON을 맡고 규칙은 `campaign/v0`, 저장은 `coo/v0`에 맡긴다.                                       |

- 위 경로는 `main` 기준이다. 체인 브랜치는 자기 namespace를 코드에 갖는다. `scripts/paths.sh set <ns>`가 모든 경로와 import를 바꾼다. [operations.ko.md](operations.ko.md) 참고.
- 버전을 올릴 때는 새 경로(`.../v2`)로 배포한다. 배포된 패키지는 고칠 수 없다.

### 캠페인 모드

| mode     | 링크              | 금액                                                                                           | 제출                                                         |
| -------- | ----------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `fixed`  | 1인 1링크         | `pot / maxClaims`로 모두 같음                                                                  | 서명된 keeper(서명이 권한, keeper = 직전 realm, 사용자 호출이면 tx 서명자)                                          |
| `sealed` | 1인 1링크         | 링크마다 따로 정함. **금액은 봉인(seal)해서 등록**하고 claim할 때 공개한다(아래 "봉인된 금액") | 서명된 keeper(fixed와 같음)                                  |
| `shared` | 활성 링크 1개(QR) | `pot / maxClaims`                                                                              | **gatekeeper만** 제출할 수 있고, gatekeeper가 키퍼 role을 잃으면 claim이 막힌다(생성자가 `SetGatekeeper`로 바꾼다). 같은 주소는 한 번만 받는다. |

- 선물 자산은 `ugnot` 또는 grc20reg에 등록된 GRC20 토큰 키(`<토큰 realm 경로>.<SYMBOL>`)다.
- 서비스 수수료는 항상 ugnot이고 fee collector(기본값 treasury 주소)로 바로 보낸다.
- **메시지 카드**: 캠페인 공통 메시지를 링크마다 봉인한 카드(`cardLen`자, 생성 시 `SetCardLength` 값으로 고정, 기본 400. 카드가 없으면 0, 있으면 40–4096이다. 40자가 빈 메시지를 봉인한 머리 부분의 길이다)다. 기본 카드는 base64url로 쓴 암호화 카드 300바이트다(nonce 12 + tag 16 + 길이 2 + 메시지 270바이트).
  - 생성자가 `AddLinks`할 때 카드 저장 공간의 storage deposit을 낸다(약 100ugnot/자).
  - 1회용 링크(fixed, sealed)의 claim은 카드를 지우고, VM은 그 deposit을 **claim tx의 서명자**에게 환불한다. 키퍼라면 claim 수수료에 더해 받고, self-claim이면 수령인이 받는다(400자 카드에서 37,500ugnot 측정). `Claimed` 이벤트에는 카드가 그대로 실린다.
  - shared 모드는 활성 링크 하나의 카드 하나를 모든 수령인이 읽으므로 claim이 카드를 지우지 않는다. 카드는 `Purge`까지 남는다.
  - `RevokeLink`가 카드를 지우고, 종료 뒤 `Purge`가 나머지를 지운다. 둘 다 생성자만 부르므로 그 deposit은 생성자에게 돌아간다.
- **claim 수수료**: claim을 제출한 키퍼에게 주는 선물당 ugnot(`claimFee`, 생성 시 `SetClaimFee` 값으로 고정, 기본 50,000 = 0.05 GNOT, 0–1,000,000)이다.
  - 생성자가 `CreateCampaign`에서 `maxClaims × claimFee`를, `TopUp`에서 `addClaims × claimFee`를 예치한다(아래 "예치").
  - `Claim`은 제출한 쪽(직전 realm, 사용자 호출이면 tx 서명자)이 access realm의 키퍼 role을 가지고 다른 사람의 claim을 중계할 때(`recipient != keeper`)만 수수료를 준다. self-claim(`recipient == keeper`)은 키퍼 role 계정이 보내도, role이 없는 계정이 보낸 claim과 마찬가지로 수수료를 주지 않고, 그 수수료는 캠페인의 `feeReserve`에 남는다.
  - `Close`는 지급되지 않은 수수료를 받지 않은 선물과 함께 생성자에게 환불한다(`refundedFee`). 지급되지 않은 수수료는 예치금으로 잡혀 있어서 `Sweep`이 가져갈 수 없고, `IsSolvent`가 센다.
  - 수수료는 키퍼 role 계정(governance나 admin이 부여)에만 간다. 그렇지 않으면 링크를 많이 가진 수령인이 메시지 여러 개짜리 트랜잭션 하나로 claim해 gas보다 많은 수수료를 챙길 수 있다.

### 트랜잭션 (crossing)

| 함수 | 권한 | 설명 |
| --- | --- | --- |
| `CreateCampaign(title, asset, mode, pot, maxClaims, claimEnd, gatekeeper, options, expectedCardLen, expectedClaimFee) uint64` | 누구나(기본). `openCreation`을 끄면 admin, governance 멤버, allowlist만 | 아래 "예치" 참고. `gatekeeper`는 shared 모드에서만 넣고 **키퍼 role을 가진 계정**(`IsKeeper`)이어야 한다. 다른 모드는 `""`. `options`는 클라이언트용 플래그(`pin` 등, `[a-z0-9,=-]`, 64자 이하). `expectedCardLen`은 현재 카드 길이(`ConfigJSON().cardLen`)와 같아야 한다. 캠페인은 그 길이를 쓰고 그 길이가 링크마다의 storage deposit을 정하므로, 생성자가 읽은 뒤에 값이 바뀌면 생성자 비용을 올리는 대신 `invalid_argument: card length changed: …`로 실패한다. `expectedClaimFee`는 현재 claim 수수료(`ConfigJSON().claimFee`)와 같아야 한다. 캠페인은 그 수수료를 끝까지 쓰므로, 생성자가 읽은 뒤 수수료가 바뀌면 `invalid_argument: claim fee changed: …`로 실패한다. `title`은 앞뒤 공백을 뺀 1–80바이트 UTF-8이고, 제어 문자(C0, DEL, C1)와 양방향 제어 문자(U+202A–U+202E, U+2066–U+2069)는 받지 않는다. |
| `AddLinks(id, entries) int64` | 생성자 | 링크를 한 번에 1–200개 등록한다. 형식은 아래 "링크 항목". 활성 링크 수 ≤ maxClaims. 취소한 링크 키도 저장소 버킷에 남아 등록 누계에 들어간다. 버킷 하나에는 키가 256개까지 들어가고, 버킷 수는 maxClaims가 정한다("저장 구조와 비용" 참고). maxClaims가 128 이하인(버킷 하나) 캠페인은 평생 256개, 129–2,048인 캠페인은 공개키 첫 16진 글자별로 256개씩(버킷 16개), 2,048을 넘는 캠페인은 첫 16진 두 글자별로 256개씩(버킷 256개) 등록할 수 있다. TopUp으로 128이나 2,048을 넘기면 그때 링크를 새 버킷으로 옮긴다. 한도를 넘는 키는 `invalid_argument`(`too many keys starting with <prefix>: …` 또는 `this campaign can register at most 256 link keys over its lifetime, revoked ones included`)로 실패한다. 카드는 base64url 텍스트여야 한다(아래 "링크 항목"). shared 모드는 활성 링크가 최대 1개다. 카드 storage deposit을 생성자가 낸다. |
| `RevokeLink(id, pubKey)` | 생성자 | 아직 claim되지 않은 링크를 무효화하고 카드를 지운다(deposit은 생성자에게 환불). 그 링크의 claim 수수료는 `Close`까지 수수료 예치금에 남는다. |
| `TopUp(id, addClaims, addPot) int64` | 생성자 | 선물 수와 pot을 늘린다. fixed/shared 모드는 `addPot = addClaims × amountPerClaim`이어야 한다. sealed 모드는 생성 때처럼 `pot + addPot ≥ maxClaims + addClaims`(링크당 최소 1)를 지켜야 한다. `addClaims ×` 캠페인의 `claimFee`도 함께 받는다("예치" 참고). 반환값은 늘어난 뒤의 maxClaims다. |
| `Extend(id, newClaimEnd)` | 생성자 | 마감을 늦춘다. 아직 종료하지 않은 만료 캠페인도 되살릴 수 있다. halt 중에도 된다(정지 동안 캠페인이 만료되지 않게). |
| `SetPaused(id, paused)` | 생성자 | 일시정지하거나 재개한다. halt 중에도 된다. |
| `SetGatekeeper(id, addr)` | 생성자 | shared 캠페인의 gatekeeper를 바꾼다(키 유출, 키퍼 이탈 대응). `addr`는 키퍼 role을 가져야 한다. halt 중에도 되고, 종료된 캠페인은 안 된다. |
| `Claim(id, pubKey, recipient, keeper, signature, amount, salt) int64` | 서명. shared 모드는 키퍼 role을 가진 gatekeeper만 | 수령인에게 선물을 보낸다. 1회용 링크는 카드를 지우고 그 storage deposit을 tx 서명자에게 환불한다. shared 링크는 카드를 남긴다(`Purge`까지). 제출한 쪽이 키퍼 role을 가지고 수령인이 아니며 캠페인의 `claimFee`가 0보다 크면 claim 수수료도 준다. shared 모드는 캠페인당 한 시간 구간에 `sharedClaimsPerHour`개까지만 받고(`SetSharedClaimsPerHour` 참고), 넘으면 `rate_limited`다. 실제로 보낸 선물 금액을 반환한다. `amount`·`salt`는 sealed 모드에서 봉인을 여는 값이고, 다른 모드는 `0`, `""`를 넣는다. `keeper`는 서명에 묶인 제출자 주소이고, 직전 realm의 주소(사용자 호출이면 tx 서명자)와 같아야 한다(`unauthorized`). `recipient`는 coo realm 주소일 수 없다. |
| `Close(id) int64` | **생성자만**(언제든, 만료 전후 모두) | 남은 선물과 지급되지 않은 claim 수수료를 **생성자에게** 환불하고 캠페인을 닫는다. 캠페인 크기와 상관없이 gas가 일정하다(약 14M). 링크·카드·수령인 데이터는 지우지 않는다(`Purge`). halt 중에도 된다. 선물 환불액을 반환한다(수수료 환불액은 `CampaignClosed` 이벤트의 `refundedFee`). 다른 계정(키퍼 포함)은 `unauthorized`다. **만료된 캠페인은 생성자가 닫을 때까지 그대로 남는다.** 남은 선물은 생성자 몫으로 realm에 예치된 채 있어서 잃는 것이 없고, 생성자는 언제든 닫아 돌려받거나 `Extend`로 되살릴 수 있다. |
| `Purge(id, maxEntries) bool` | **생성자만**, 닫힌 캠페인만 | 링크 키·수령인·카드를 호출당 최대 `maxEntries`개 지운다. `maxEntries`가 1–100이면 그 값을 쓰고, 그 밖의 값(`0`, 음수, 100보다 큰 값)은 오류 없이 100으로 바꾼다. 다 지우면 `true`를 반환하고 `purged`가 된다. 풀려난 storage deposit은 tx 서명자, 곧 **생성자**가 받는다(웹은 종료 직후 바로 Purge한다). 여기에는 shared 모드에서 claim마다 수령인 집합에 더한 주소(약 40B, gatekeeper가 deposit을 냄)의 deposit도 들어간다. 다른 계정(키퍼 포함)은 `unauthorized`다. 닫히지 않은 캠페인은 `invalid_argument`, 이미 지운 캠페인은 `inactive`. halt 중에도 된다. |
| `AddCreator / RemoveCreator / SetOpenCreation` | admin 또는 governance | 생성 allowlist. |
| `SetFees(campaignFee, linkFee)` | admin 또는 governance | 서비스 수수료(ugnot). `maxClaims = 10000`에서도 overflow가 나지 않아야 한다. |
| `SetFeeCollector(addr)` | **admin만** | 수수료 수령 주소. realm 자신은 안 된다. 앞으로 들어올 수수료의 행선지를 바꾸므로 governance는 호출할 수 없다. |
| `SetCardLength(n)` | admin 또는 governance | 새 캠페인의 카드 길이(0 또는 40–4096, 기본 400). 1–39는 거부한다(`card length must be 0 or 40..4096`). 생성자의 링크당 storage deposit과, 1회용 claim이 서명자에게 돌려주는 카드 환불을 정한다. |
| `SetClaimFee(fee)` | admin 또는 governance | 새 캠페인의 claim 수수료(ugnot, 0–1,000,000, 기본 50,000). 기존 캠페인은 만들 때의 수수료를 그대로 쓴다. |
| `SetSharedClaimsPerHour(n)` | admin 또는 governance | shared 캠페인 하나가 한 시간 구간에 받는 claim 수(1–10,000, 기본 300). 모든 shared 캠페인에 바로 적용된다. 구간은 움직이지 않는 고정 구간이다. 이전 구간이 끝난 뒤 첫 claim에서 시작해 한 시간 동안 이어지므로, 연이은 두 구간에 걸치면 한 시간 안에 한도의 두 배까지 들어올 수 있다. 탈취됐거나 부정직한 gatekeeper가 생성자가 캠페인을 멈추거나(`SetPaused`) 옮기기(`SetGatekeeper`) 전까지 내줄 수 있는 양을 제한한다. |
| `SetHalted(bool)` | admin 또는 governance | 비상 정지. claim, 링크 등록(`AddLinks`), `TopUp`, 캠페인 생성이 멈춘다. Close, Purge, RevokeLink, Extend, SetPaused, SetGatekeeper, Sweep은 계속 된다. |
| `Sweep(asset, to, amount) int64` | **admin만** | realm이 가진 `asset` 중 예치 합계를 넘는 몫(realm으로 직접 보낸 coin, 토큰 발행자가 넣어 준 토큰)만 `to`로 보낸다. `amount ≤ 0`이면 전부다. 캠페인 선물과 지급되지 않은 claim 수수료에는 손댈 수 없다. 넘는 몫이 없으면 `inactive`. halt 중에도 된다. `Swept` 이벤트. |
| `RegisterKeeper(addr, url) / UnregisterKeeper(addr)` | admin 또는 governance | 키퍼 URL 목록. `addr`가 access realm의 `keeper` role을 먼저 가져야 한다. 다시 등록하면 URL만 바뀐다. URL은 `http(s)://`, 256자 이하. 목록에서 지워도 role은 남는다(role 회수는 access realm). |

권한 (`gno.land/r/nym-coogift777/coo/access`):

| 함수 | 권한 | 내용 |
| --- | --- | --- |
| `ProposeAdmin(addr)` | admin만 | 다음 admin 후보를 정한다. 새 제안은 이전 제안을 대체하고 `""`이면 취소한다. 제안에는 만료가 없어서, 후보가 수락하지 않기로 했다면 `ProposeAdmin("")`로 직접 취소해 둔다. |
| `AcceptAdmin()` | 제안된 후보만 | admin 자리를 넘겨받는다. 이전 admin은 권한을 잃는다. |
| `AddRole(label) / SetRoleLabel(id, label)` | admin만 | role 추가(admin만 부여), 이름 변경. label은 `a-z`, `0-9`, `_`로 된 1–32자다. |
| `GrantRole(id, addr) / RevokeRole(id, addr)` | admin, 또는 그 role의 grantor 멤버 | role 부여, 회수. `1` keeper(grantor: governance), `2` treasury_manager(admin만), `3` governance(admin만). 모두 처음에는 비어 있다. |
| `RenounceRole(id, addr)` | role 보유자 | 자기 role을 내려놓는다(`addr`는 자기 주소). |

조회: `PendingAdmin()`, `IsAdmin(addr)`, `IsAuthority(addr)`(admin 또는 governance 멤버), `HasRole(id, addr)`, `RoleLabel(id)`, `RoleGrantor(id)`, `RoleSize(id)`.

- admin이 최상위 권한이다. governance 멤버는 admin이 지정한 운영자다. Coo 설정 권한(`IsAuthority`)을 함께 갖고 키퍼를 관리하지만, admin 자리 이전, governance 멤버 추가, role 생성, treasury manager role 부여, 자금 이동(`Sweep`, `SetFeeCollector`)은 할 수 없다. 물러날 때는 `RenounceRole(3, 자기 주소)`를 쓴다. governance realm을 최상위로 두려면 admin 자리를 넘긴다(`ProposeAdmin` 다음에 그 realm에서 `AcceptAdmin`).
- 관리자 함수는 캠페인 자금을 건드리지 못한다.
- 주소 인자(claim의 `recipient`·`keeper`, `gatekeeper`, 생성자 allowlist, 키퍼 목록, fee collector, `Sweep`과 treasury 인출의 `to`, access realm의 admin·role 주소)는 소문자 bech32만 받는다. 대문자(`G1…`)도 같은 계정을 가리키는 유효한 주소지만, realm은 주소를 문자열로 비교하고 저장하므로 `invalid_argument`(`… address must be lowercase`)로 거절한다.
- 링크 항목(`entries`): 쉼표로 구분하며 항목마다 고정 폭이다. `pubKey`(hex 64) [`:seal`(sealed 모드, hex 48)] [`:card`(정확히 `cardLen`자, `cardLen > 0`일 때)]. 웹은 메시지를 링크 비밀값으로 봉인해 카드로 만든다(`web/src/lib/card.ts`).
  - 카드는 base64url 텍스트(`A–Z a–z 0–9 - _`) 뒤를 `.`로 채운 형태여야 한다. `card.ts`가 만드는 형태다. 그 밖의 값은 `invalid_argument: a card must be base64url chars (A-Z a-z 0-9 - _) right-padded with "."`로 실패한다. 조회와 이벤트가 카드를 그대로 돌려주므로, 이 평문 텍스트만 저장한다.

### 예치

- 서비스 수수료: `serviceFee = campaignFee + maxClaims × linkFee`(TopUp은 `addClaims × linkFee`). 클라이언트가 `ConfigJSON` 값으로 계산한다.
- claim 수수료: `claimFees = maxClaims × claimFee`(TopUp은 `addClaims ×` 캠페인의 `claimFee`). 생성 때 `claimFee`는 `ConfigJSON().claimFee`이고 `expectedClaimFee`로도 넘긴다. TopUp은 캠페인 자신의 수수료(`CampaignJSON`)를 쓴다.
- ugnot 선물: `send = pot + serviceFee + claimFees`
- GRC20 선물: `send = serviceFee + claimFees`(ugnot).
  - pot은 realm이 `TransferFrom`으로 가져간다.
  - 그래서 같은 트랜잭션 앞쪽 메시지에서 토큰 realm의 `Approve(coo 주소, pot)`를 먼저 호출한다. 웹은 두 메시지를 한 트랜잭션으로 보낸다.
  - 토큰 realm이 `Approve(spender address, amount int64)`를 노출해야 한다(foo20 형태).
- TopUp도 같은 규칙을 따른다.
- 첨부한 금액이 정확하지 않으면 `payment` 오류가 난다. 예치할 것이 없으면 coin을 첨부하면 안 된다.

### 조회 (`vm/qeval`)

keeper와 웹이 `vm/qeval`로 읽는 레코드만 JSON으로 돌려주고, 단일 값은 그대로 반환한다. JSON 안의 정수는 모두 **문자열**이다. 조회 대상이 없으면 `""`(또는 `[]`)를 반환한다.

- `ConfigJSON()`
  - realm, address, chainId, denom, halted, openCreation, campaignFee, linkFee, cardLen, claimFee, sharedClaimsPerHour, feeCollector, campaigns, maxLinksPerCall, maxLinksPerCampaign, now
- `CampaignJSON(id)`
  - 기본: id, creator, title, asset, mode, options, gatekeeper
  - 금액: pot, amountPerClaim
  - 링크와 claim 수: maxClaims, linkCount, revoked, claimed, claimedAmount
  - 잔고와 환불: giftReserve, refundedGift
  - claim 수수료: claimFee(선물당, 생성 때 고정), feeReserve(아직 지급되지 않은 수수료), refundedFee(Close가 환불한 수수료)
  - shared claim 구간: windowStart(unix 초), windowClaims(그 구간에 센 claim 수)
  - 카드: cardLen
  - 시간: createdAt, claimEnd, closedAt
  - 상태: paused, closed, purged, status(`active|paused|expired|closed`)
- `CampaignsByCreatorJSON(creator, beforeId, limit≤100)`: 최신 캠페인부터 반환한다. `beforeId`가 `0`이면 가장 최신부터, 아니면 그 id보다 작은 캠페인부터다. 마지막 id를 넘겨 다음 페이지를 받는다.
- `LinkJSON(id, pubKey)` / `LinksJSON(id, after, limit≤100)`
  - 필드: pubKey, amount, sealed, claimed, revoked, shared, recipient, keeper, claimedAt
  - sealed 모드에서 `amount`는 claim 전에는 `"0"`이고 claim 후에 실제 지급액이 된다. `sealed`는 sealed 모드 링크의 seal(hex 48자), 다른 모드는 `""`다.
  - 공개키 순으로 정렬되고, `after`로 다음 페이지를 받는다.
- `HasClaimed(id, addr)`: shared 모드에서 그 주소가 이미 받았는지 알려준다.
- `LinkCard(id, pubKey)`: 링크의 봉인된 카드. 1회용 링크가 claim되거나, 링크가 철회되거나, 캠페인이 Purge되면 `""`(shared 링크는 `Purge`까지 카드를 유지한다).
- `IsKeeper(addr)`, `KeeperURL(addr)`: 키퍼 role 여부와 API 주소.
- `KeepersJSON(after, limit≤100)`: 등록된 키퍼 목록(주소 순). 필드: address, url, registeredAt, active(아직 키퍼 role이 있는지). 마지막 address를 `after`로 넘겨 다음 페이지를 받는다.
- `CanCreate(addr)`
- `TokenInfoJSON(asset, owner)`: GRC20 선물 토큰의 registry 기준 name, symbol, decimals와 owner의 balance, coo에 대한 allowance. `ugnot`(클라이언트가 이미 아는 기본 코인)과 모르는 토큰은 `""`.
- `IsSolvent()`: realm의 ugnot 잔고 ≥ 열린 캠페인의 ugnot 예치 합계(ugnot 선물과 지급되지 않은 claim 수수료)이면 `true`. GRC20은 보지 않는다. 토큰 발행자는 이 realm이 가진 자기 토큰 잔고를 옮길 수 있어서, 모든 자산을 합쳐 판단하면 아무 토큰 하나로 이 신호를 `false`로 만들 수 있기 때문이다. 토큰별 상태는 `ReservesJSON`으로 본다. Render의 `GNOT reserves covered`도 같은 값이다.
- `ReservesJSON(after, limit≤100)`: 예치가 있는 자산별 진단(자산 키 순). 필드: asset, reserve(열린 캠페인의 선물 합계, ugnot은 지급되지 않은 claim 수수료 포함), balance(realm 잔고, 등록이 풀린 토큰은 0), solvent. 어느 자산이 얼마나 부족한지 볼 때 쓴다.

### 봉인된 금액 (sealed 모드)

sealed 모드의 링크별 금액은 claim 전까지 체인에 드러나지 않는다. 체인에는 커밋과 암호문만 올라간다.

```
seal       = commit(hex 32) ‖ ciphertext(hex 16)
commit     = sha256("coo:seal:v1|<campaignId>|<pubKey>|<amount>|<salt>")의 앞 16바이트
ciphertext = uint64be(amount) XOR pad
salt ‖ pad = HMAC-SHA256(링크 비밀값, "coo:seal:v1|<campaignId>")의 [0:16](salt, hex 32자) ‖ [16:24](pad)
```

- 링크 비밀값은 URL `#k=`의 값이다. PIN 링크도 PIN이 아니라 URL 비밀값을 쓴다.
- **링크를 가진 사람**은 claim 전에 금액을 풀어 볼 수 있다(claim 화면에 표시). **생성자**는 지갑 서명으로 모든 링크 비밀값을 유도하므로 대시보드에서 모든 금액을 본다.
- **그 밖의 사람**은 claim 전에는 금액을 알 수 없다. salt가 링크 비밀값에서 나오므로 commit을 대입해 맞출 수 없다.
- claim할 때 `amount`와 `salt`를 공개하고, realm이 `SealCommit(id, pubKey, amount, salt)`(`gno.land/p/nym-coogift777/coo/linkkey/v0`)를 seal 앞 32자와 비교한다. 맞지 않으면 `bad_signature`다.
- claim 후에는 `Claimed` 이벤트와 `LinkJSON.amount`로 금액이 공개된다.
- 금액 분포 중 드러나는 것: 링크 수, pot 합계, 이미 claim된 링크의 금액. 남은 링크들의 합(=남은 pot)도 알 수 있다.
- **봉인 금액의 합**: claim은 `min(amount, 남은 pot)`을 보내고, 차이가 있으면 `Claimed` 이벤트의 `shortfall`에 남긴다. 웹은 봉인 금액의 합이 정확히 pot이 되도록 나눈다.
- 교차 구현 테스트 벡터: `SealCommit(1, "2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811", 600, "a"×32) = "a3c07631c1eb96fceffe9ebba7823af4"`

### 에러

형식은 `coo: <code>: <detail>`이다. code는 아래와 같다.

- `unauthorized`
- `invalid_argument`
- `not_found`
- `payment`
- `inactive`
- `already_claimed`
- `bad_signature`
- `halted`
- `rate_limited`: shared 캠페인이 현재 한 시간 구간에 이미 `sharedClaimsPerHour`개의 claim을 받았다(`this shared link took its N claims of the hour; try again after <unix>`)
- `invariant`

### 이벤트

- `CampaignCreated`: campaignId, creator, asset, mode, pot, amountPerClaim, maxClaims, claimEnd, gatekeeper, cardLen, claimFee, serviceFee
- `LinksAdded`: campaignId, added, linkCount
- `LinkRevoked`: campaignId, pubKey, revoked
- `Claimed`: campaignId, pubKey, asset, recipient, keeper, amount, claimed, maxClaims, shortfall, claimFee, card
  - `shortfall`: 봉인된 금액이 남은 pot보다 커서 덜 지급한 양이다. 보통 `0`이다.
  - `claimFee`: 제출한 쪽이 받은 수수료다(self-claim이거나 키퍼 role이 없으면 `0`).
  - `card`: 링크의 메시지 카드다. 1회용 claim은 카드를 저장소에서 지우므로, 이벤트가 카드를 그대로 싣는다.
- `CampaignToppedUp`: campaignId, addClaims, addPot, maxClaims, pot, serviceFee
- `CampaignExtended`: campaignId, claimEnd
- `CampaignPaused`: campaignId, paused
- `GatekeeperChanged`: campaignId, gatekeeper, previous
- `CampaignClosed`: campaignId, closedBy, refundedGift, refundedFee, claimed
- `CampaignPurged`: campaignId, purgedBy, deleted, done
  - `done=true`이면 캠페인 데이터가 모두 지워졌다(`purged`).
- `Swept`: asset, to, amount, sweptBy
- `CreatorAdded`, `CreatorRemoved`: creator
- `KeeperRegistered`, `KeeperUnregistered`: keeper, url
- `ConfigChanged`: 현재 설정. halted, openCreation, campaignFee, linkFee, cardLen, claimFee, sharedClaimsPerHour, feeCollector

### 저장 구조와 비용 (gnodev 측정, 100ugnot/byte)

- **링크 bucket**
  - 한 노드에 아래 값을 키 순서에 맞춰 고정 폭으로 묶어 저장한다.
    - 정렬한 공개키
    - 상태 플래그(`0` 열림, `1` claim됨, `r` 철회됨)
    - sealed 모드: seal(48 hex)과 지급액(16 hex, claim 전에는 0)
    - claim 기록 칸 90자(수령인 40 + 키퍼 40 + 시각 10)
  - **claim 기록 칸은 링크를 등록할 때 공백으로 미리 만든다.** 그래서 저장 비용을 생성자가 내고, claim은 그 칸을 덮어쓰기만 한다.
    - 키퍼가 내는 deposit이 거의 0이다(고정 링크 claim이면 약 24바이트). 같은 claim이 지우는 카드보다 훨씬 작다.
    - 생성자가 데이터를 지울 때 돌려받는 deposit은 생성자가 직접 낸 것뿐이다. 그래서 키퍼가 낸 deposit을 생성자가 가져가는 일이 생기지 않는다.
  - claim은 bucket 전체를 다시 쓰므로 gas가 bucket 크기에 따라 늘어난다. 로컬 gnodev에서 키 하나당 약 7.6k gas였다(링크 1개 캠페인 22.6M, 링크 500개가 bucket 하나에 모두 있을 때 26.4M. claim 수수료 전에 측정). 그래서 캠페인이 커질수록 링크를 더 많은 bucket에 나눠, 무작위 키라면 bucket 하나가 약 128개 이하로 유지된다.
    - `maxClaims ≤ 128`: bucket 하나.
    - `129–2,048`: 공개키의 첫 hex 문자로 16개 bucket.
    - `> 2,048`: 첫 hex 두 문자로 256개 bucket.
    - 이 판단은 캠페인의 `ShardDepth`(bucket을 정하는 앞쪽 hex 문자 수: 0, 1, 2)로 고정한다. 이 값은 늘어나기만 한다.
    - TopUp으로 128이나 2,048을 넘기면 기존 링크를 새 bucket으로 옮긴다(128을 넘길 때는 shared 모드의 수령인도 옮긴다).
    - 이제 claim은 캠페인 크기와 상관없이 약 26–27M gas다. 링크 1개 캠페인 26.0M, 500개 26.6M, 2,101개 27.0M(로컬 gnodev에서 `-simulate only`, 카드 400자, ugnot 고정 링크, role을 가진 키퍼가 제출해 claim 수수료가 지급되는 경우. claim이 카드를 남기던 때 측정). 카드를 지우는 1회용 claim은 약 27M이다.
  - bucket 하나에는 취소한 키를 포함해 최대 256개만 넣는다. 생성자가 키를 골라 한 bucket에 몰아넣는 것을 막기 위해서다.
- **shared 모드의 수령인 집합**
  - 정렬된 주소 문자열이다. 선물이 128개를 넘는 캠페인은 주소 끝 문자 기준으로 32개로 나눈다(bech32 문자마다 하나).
  - 노드(개당 약 2KB)는 캠페인을 만들 때 생성자의 tx에서 미리 만든다. claim은 주소 40바이트만 추가한다(storage deposit 약 4,000 ugnot, gatekeeper가 낸다).
- **메시지 카드**: 노드 하나에 16개씩 묶어 저장한다. 1회용 claim은 카드를 지우고, shared 링크의 카드는 `Purge`까지 남는다. 나머지는 `RevokeLink`와 `Purge`가 지운다. shared 캠페인은 크기와 상관없이 선물마다 저장하는 데이터가 없다(claim 슬롯 없음).
- deposit이 없는 호출(Claim, AddLinks, Close 등)에 붙인 coin은 체인이 거절한다. 첨부한 coin을 읽지 않은 호출은 실패한다("coins were sent but the called function never read them").
- deposit은 직접 MsgCall에서만 받는다. 트랜잭션에 붙인 coin은 처음 호출된 realm으로 가므로, 다른 realm이나 `MsgRun`을 거친 deposit은 `payment`로 거절한다.
- 서비스 수수료는 생성(과 TopUp) 때 fee collector로 바로 보내므로 Close에서 돌려주지 않는다.
- GRC20 Close는 realm의 토큰 잔고가 예치액보다 적으면(토큰 발행자가 realm 잔고를 옮긴 경우 등) 실패하지 않고 realm이 실제로 가진 만큼만 환불한다.
  - 같은 토큰의 캠페인들은 realm의 잔고 하나를 함께 쓴다. 그래서 잔고가 모자라면 먼저 닫는 캠페인이 남은 잔고에서 환불받는다(선착순). 늦게 닫는 캠페인은 덜 받거나 못 받는다.
  - Close는 그 캠페인의 예치를 장부에서 전부 내린다. 나중에 realm 잔고가 복구되어도 그 몫은 생성자에게 가지 않고, 예치 합계를 넘는 초과분이 되어 `Sweep`할 수 있다.

| 작업                                                    | storage deposit                         | gas                 |
| ------------------------------------------------------- | --------------------------------------- | ------------------- |
| 링크 200개 등록 (fixed)                                 | 31–34KB / 약 3.1–3.4 GNOT               | 430–457M            |
| 1 / 500 / 2,101개 캠페인에 claim 1회 (ugnot, 고정)      | 카드가 지워지고, 그 환불(400자 카드면 약 37,500 ugnot)은 서명자에게 간다 | 카드를 남길 때 약 26.0M / 26.6M / 27.0M, 카드를 지우면 약 27M |
| sealed(봉인) claim 1회 (ugnot)                          | 0–24B                                   | 약 16.3M            |
| sealed(봉인) claim 8개를 tx 하나로 (키퍼 묶음 전송) | 0–24B씩                                 | 58.4M, claim당 7.3M |
| shared claim 1회                                        | 수령인 주소 약 40B(약 4,000 ugnot)      | 약 27M (gno 4c8ca191a 기준) |
| GRC20 claim 1회, 토큰을 처음 받는 주소                  | 토큰 realm에 약 2KB(0.2 GNOT) + coo 24B | 약 20.4M            |
| 종료 (Close, 캠페인 크기와 무관)                        | 0. 단 GRC20 캠페인에서 생성자의 토큰 잔고 칸이 없으면(잔고가 0이 되어 지워진 경우 등) 환불 전송이 그 칸(약 2KB, 0.2 GNOT)을 다시 만들고, Close한 생성자가 낸다 | 약 14M              |
| 데이터 삭제 (Purge 1회, 2000링크 캠페인)                | 생성자(Purge 서명자)에게 환불(25개면 최대 약 48 GNOT) | 10개 약 24M, 25개 약 37M, 50개 약 59M, 100개 약 101M |

- 고정 claim 행은 claim 수수료가 들어간 뒤 400자 카드로 측정했다(크기별 gas는 claim이 카드를 남기던 때 값). 나머지 행은 그 전에 측정해서(행에 따라 지금의 bucket 구조, 카드 검사, claim 수수료 전) gas를 바로 비교할 수 없다. 링크 등록은 이제 카드 검사 비용도 낸다(아래 AddLinks 참고).

- VM은 저장 공간을 지운 tx의 호출자에게 deposit을 환불한다. 그래서 1회용 링크의 claim은 카드 환불을 그 서명자에게 준다. 키퍼라면 claim 수수료에 더해 받고, self-claim이면 수령인이 받는다. `RevokeLink`와 `Purge`는 생성자만 할 수 있으므로 남은 카드·링크 키·수령인의 deposit은 생성자가 돌려받는다. shared 모드에서 claim이 수령인 집합에 더한 주소(claim당 약 40B)는 gatekeeper가 deposit을 내지만, 그 환불도 Purge한 생성자가 받는다.
- 단, ugnot이 restricted denom인(전송이 잠긴) 체인에서는 VM이 이 환불을 서명자에게 주지 않고 보류한다(`StorageUnlockEvent.refund_withheld`). 이런 체인에서는 claim 서명자가 카드 환불을 받지 못하고, 생성자의 Purge도 deposit을 돌려받지 못한다. 그때 키퍼는 claim 수수료만 받는다.
- 링크 등록 비용(gnodev 측정, 이전 852자 카드): 링크 3개 0.86 GNOT, 10개 1.69 GNOT.
- claim 1회당 키퍼 손익: 키퍼는 gasWanted = 시뮬레이션 사용량 + 20% + 500k를 요청하고, 체인은 쓰든 안 쓰든 gasWanted 전체의 수수료를 받는다(`COO_GAS_FEE=auto`면 gasWanted × gas price × 1.2). 1회용 링크의 ugnot claim은 약 27M gas를 쓰므로 1,000 gas당 1 ugnot에서 약 40,000 ugnot이 들고, claim 수수료(기본 50,000 ugnot)와 카드 환불(400자 카드면 약 37,500 ugnot)을 받는다. shared claim은 카드 환불이 없고 claimant 항목의 deposit을 내므로, 기본 수수료면 남는 것이 거의 없다. GRC20 토큰을 처음 받는 주소의 claim은 키퍼가 토큰 realm에 storage deposit 약 0.17 GNOT를 더 낸다.
- 키퍼의 수입은 제출한 claim의 claim 수수료(계정이 키퍼 role을 가진 동안만 받는다)와 1회용 claim의 카드 환불이다. 키퍼는 캠페인을 닫거나 Purge하지 않는다.
- 키퍼는 claim마다 손익을 따지지 않는다. claim 수수료가 `COO_MIN_CLAIM_FEE`보다 적은 캠페인만 거절한다. GRC20 손해가 커지면 운영자는 `COO_ASSET_ALLOWLIST`로 전달할 토큰을 제한할 수 있다.
- 생성자 트랜잭션 가스. 로컬 gnodev(gno 71169cb6e로 빌드, 카드 852자, claim 수수료 전)에서 `.app/simulate`로 측정했다. 가스는 realm 상태와 gno 버전에 따라서도 달라진다.

| 생성자 트랜잭션                                       | gas                                            |
| ----------------------------------------------------- | ---------------------------------------------- |
| CreateCampaign 고정·sealed(크기 무관)                 | 15.4M                                          |
| GRC20 Approve + CreateCampaign                        | 23.4M                                          |
| TopUp 고정 400 → 500 / 400 → 600, 링크 400개          | 13.2M / 32.0M(뒤쪽은 이전 기준 500에서 링크를 다시 shard했다) |
| AddLinks 링크 100개                                   | 약 310–370M(카드 검사 포함, 검사 전에는 160M)  |
| RevokeLink / SetPaused / Extend / SetGatekeeper       | 19.0M / 10.3M / 10.7M / 13.0M                  |

- TopUp 행은 이전 구조(선물 500개 초과 시 링크 bucket 16개, 수령인 집합 8개)에서 측정했고 다시 측정하지 않았다. 지금은 TopUp이 선물 128개나 2,048개를 넘길 때 다시 shard하고, 선물이 128개를 넘는 shared 캠페인은 수령인 집합 32개를 미리 만든다.
- shared CreateCampaign과 TopUp은 이제 선물마다 claim 슬롯을 쓰지 않으므로, 이전 shared 측정값(선물당 약 75K gas)은 더 이상 맞지 않는다. 다시 측정하지 않았다.
- AddLinks는 카드의 글자마다 표 조회로 검사한다. 글자당 약 4.5k gas다. 검사 전에는 AddLinks 링크 1개와 200개가 16.6M, 307M이었다.

- storage deposit은 메시지마다 정산된다. `max_deposit`가 없는 메시지는 체인의 vm `default_deposit`(gno.land 100 GNOT, `storage_price` 100ugnot/byte에서 1MB)까지만 잠글 수 있다. shared 캠페인은 이제 선물마다 카드 크기의 claim 슬롯을 저장하지 않는다. CreateCampaign은 캠페인과 수령인 집합을 저장할 뿐 선물마다의 데이터는 저장하지 않는다. 그래서 어떤 크기의 shared QR 캠페인도 `CreateCampaign` 메시지 하나로 만들고, QR 선물 추가도 `TopUp` 하나다.

## 4. 키퍼 HTTP API (기본 `:8095`)

| 메서드·경로                                               | 설명                                                                                                                                                                                                                                  |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                                            | 프로세스가 요청을 받는 동안 항상 **200**이다(liveness). 본문 `{status: ok\|low_balance\|balance_unknown, keeper, balance, minBalance, checkedAt, balanceError?, indexedHeight}`에 잔고 상태를 담는다. 릴리스 뒤 상태 확인과 재시작 정책에는 이것을 쓴다. |
| `GET /readyz`                                             | 본문은 `/healthz`와 같다. 잔고가 `COO_MIN_BALANCE`보다 적거나(`status: low_balance`), dev가 아닌 체인에서 잔고를 `COO_BALANCE_FAILURES`번 연속으로 읽지 못하면(`status: balance_unknown`) **503**이다(claim을 받을 수 있는지). 로드밸런서가 claim 트래픽을 보낼지 정할 때 쓴다. |
| `GET /v1/config`                                          | `{chainId, realm, keeper, minClaimFee, assets?, shared:{enabled, powBits, captchaSiteKey?}, features:{events}, relay}`를 반환한다. `minClaimFee`는 `COO_MIN_CLAIM_FEE`다(ugnot, 문자열. `"0"`이면 claim 수수료와 상관없이 받는다). 이 키퍼는 `claimFee`가 이 값 이상인 캠페인만 전달한다. `assets`는 `COO_ASSET_ALLOWLIST`를 켰을 때만 있고, 이 키퍼가 전달하는 자산 목록이다(없으면 모든 자산). shared 캠페인의 gatekeeper는 이 `keeper` 주소여야 하고, 그 주소가 realm에 키퍼로 등록돼 있어야 한다. `relay`는 `GET /v1/status`의 전달 상태 객체다. |
| `GET /v1/status`                                          | 전달 상태 객체만 반환한다(아래 "전달 상태"). 이 키퍼가 지금 claim을 전달하는지, 아니라면 왜인지 알려 준다. 메모리에 있는 상태만 읽고, `Cache-Control: public, max-age=5`와 다른 엔드포인트와 같은 CORS 헤더를 붙여 보낸다. |
| `GET /v1/challenge?campaignId=N`                          | `{challenge, bits, expiresAt}`. shared claim에 쓰는 PoW 문제다.                                                                                                                                                                       |
| `POST /v1/claims`                                         | 본문은 `{campaignId, pubKey, recipient, signature, amount?, salt?, challenge?, nonce?, captcha?}`(sealed 모드는 `amount`·`salt`가 필수, 숫자는 문자열도 받는다), 응답은 `{txHash, height, asset, amount, recipient}`이다(숫자는 모두 문자열). |
| `GET /v1/campaigns/{id}/events?after=<seq>&limit=<n≤100>` | 인덱싱한 realm 이벤트를 `{events:[{seq,height,time,txHash,type,campaignId,attrs}], height}` 형태로 반환한다.                                                                                                                          |
| `GET /v1/campaigns/{id}/stream?after=<seq>`               | 이벤트를 Server-Sent Events로 흘려보낸다. 메시지마다 `id: seq`이고 data는 위 이벤트 JSON이다. `Last-Event-ID`로 이어 받을 수 있다. 동시 연결은 전체 `COO_MAX_STREAMS`(2000)개, 클라이언트 IP당 `COO_MAX_STREAMS_PER_IP`(4)개까지다. 스트림에 쓰는 동작마다 30초 제한이 있어서, 읽기를 멈춘 클라이언트는 스트림(과 그 자리)을 잃는다. 키퍼가 종료할 때 스트림을 바로 닫고, 클라이언트는 `Last-Event-ID`로 다시 연결한다. |

### claim 처리 순서

1. 형식을 검증한다. 수령인 주소의 bech32 checksum까지 확인한다. 수령인이 키퍼 자신이거나 coo realm 주소(realm 경로에서 gno와 같은 방식으로 유도)면 `invalid_argument`로 거절한다. realm은 자기 자신에게 선물을 보내지 않기 때문이다.
2. 키퍼가 지금 claim을 전달하는지 확인한다. 키퍼 계정에 키퍼 role이 있고, 체인 gas price가 `COO_MAX_GAS_PRICE` 이하이고, 잔고를 읽을 수 있고 `COO_MIN_BALANCE` 이상이고, 실패 차단기가 닫혀 있어야 한다. 아니면 `relay_paused`(503)와 그 이유로 거절한다(아래 "전달 상태"와 "체인 실패 예산").
3. 서명을 로컬에서 검증한다(keeper는 자기 주소).
4. challenge가 있으면 MAC, 만료, 이미 쓴 챌린지인지, PoW를 확인한다(체인 조회 없음).
5. qeval로 캠페인을 읽고 확인한다.
   - 캠페인이 `active`인지
   - 자산이 `COO_ASSET_ALLOWLIST`에 있는지(켰을 때만). 없으면 `asset_not_served`(422)로 거절하고, 사용자는 자기 지갑으로 직접 claim한다. 웹은 `/v1/config`의 `assets`를 보고 처음부터 직접 claim을 안내한다.
   - 캠페인의 `claimFee`가 `COO_MIN_CLAIM_FEE` 이상인지. 적으면 claim 수수료가 이 키퍼에게 필요한 만큼을 덮지 못하므로 `fee_too_low`(`this campaign pays N ugnot per claim, below the M ugnot this keeper needs to repay its gas; claim with your own wallet instead`)로 거절하고, 사용자는 자기 지갑으로 직접 claim할 수 있다.
   - 캠페인이나 그 생성자의 claim이 체인에서 너무 자주 실패해 잠시 막혔는지. 막혔으면 `relay_paused`(503), 이유 `paused`로 거절한다(아래 "체인 실패 예산").
   - 캠페인의 claim 기간(`claimEnd`)이 `COO_CLAIM_END_MARGIN`(기본 30초) 안에 끝나지 않는지. 그렇게 늦게 보낸 claim은 시뮬레이션을 통과하고도 끝난 뒤의 블록에 들어갈 수 있으므로 `inactive`(409)로 거절한다.
6. shared 캠페인이면, 링크와 수령인을 조회하기 **전에** 봇 검사를 한다. shared QR의 secret은 공개라서 누구나 서명을 만들 수 있기 때문이다.
   - 이 키퍼가 gatekeeper인지
   - 남은 수량이 있는지
   - challenge가 있는지(없으면 `challenge_failed`)
   - 캠페인의 시간당 구간이 차지 않았는지. 이미 claim을 `sharedClaimsPerHour`개 받았으면(`CampaignJSON`의 `windowClaims`와 `ConfigJSON` 비교) challenge 사용 처리, Turnstile 검사, IP별 슬롯보다 먼저 `rate_limited`(429)와 구간이 끝나는 시각으로 거절한다. realm 설정은 캠페인 조회처럼 캐시하고, simulate가 현재 한도를 적용한다.
   - challenge를 아직 쓰지 않았는지. 키퍼는 여기서 Turnstile 검사 전에 challenge를 사용 처리한다. 그래서 푼 challenge 하나로 Turnstile 검사는 한 번까지만 받고, 거절된 claim은 새 challenge가 필요하다
   - Turnstile 토큰이 유효한지(켰을 때)
7. 링크가 있고 철회되지 않았는지 확인한다.
8. 모드에 따라 확인한다.
   - fixed/sealed: 링크가 아직 claim되지 않았는지
   - sealed: `amount`·`salt`가 seal을 여는지. 아니면 `bad_signature`다. 다른 모드에서는 두 값을 무시한다.
   - shared: `HasClaimed`가 false인지 확인한 뒤 IP별 한도를 하나 쓴다(challenge는 6단계에서 이미 사용 처리했다).
9. 같은 링크(shared는 같은 수령인)에 동시에 들어온 요청은 거절한다.
10. **시뮬레이션한다.**
    - 한도는 gas 40M(ugnot 선물, `COO_GAS_WANTED`) 또는 50M(GRC20 선물, `COO_GAS_WANTED_GRC20`)이다.
    - `COO_MAX_DEPOSIT`을 정하면 메시지마다 그 값을 storage deposit 상한으로 싣는다. 정하지 않으면 메시지에 상한을 싣지 않고 체인의 기본 deposit 한도가 적용된다. (GRC20 토큰을 처음 받는 주소는 토큰 realm에 약 0.2 GNOT를 쓴다. 그 deposit은 키퍼가 내고, 받는 사람은 잔고를 비워 돌려받는다.)
    - 시뮬레이션이 실패하면 브로드캐스트하지 않는다. 그래서 **지금 커밋된 상태에서** 실패할 claim에는 키퍼가 gas를 쓰지 않는다. claim 자체의 이유(realm 오류, 이 키퍼의 상한을 넘는 deposit이나 gas)로 시뮬레이션에서 거절된 claim은 그 링크(shared 캠페인은 수령인)를 30초 동안 붙잡아 둔다. 그동안 다시 보낸 claim은 시뮬레이션 없이 같은 오류와 남은 초를 받는다. 시뮬레이션 요청 자체가 실패하거나 키퍼 자신의 트랜잭션이 거부된 경우(잔고, 수수료, sequence)에는 아무것도 붙잡지 않는다.
    - 시뮬레이션은 mempool을 보지 못한다. 그래서 시뮬레이션을 통과한 claim도 체인에서 실패할 수 있다(같은 블록의 다른 tx가 링크를 먼저 claim함, 생성자가 캠페인을 멈춤 등). 체인에서 실패한 tx도 수수료는 전부 낸다. 이런 실패를 반복시키지 못하도록 키퍼는 실패한 claim을 잠시 붙잡아 둔다(아래 묶음 전송).
11. 브로드캐스트한다. `gasWanted`는 시뮬레이션에서 쓴 gas + 20% + 0.5M이고, 한도를 넘지 않는다.
    - shared 모드의 IP별 사용 횟수는 claim이 확실히 실패했을 때만 되돌린다. 시간 초과처럼 결과를 모르는 경우에는 되돌리지 않는다.

### 묶음 전송 (group commit)

claim tx에는 메시지와 무관한 고정 비용(서명 검증, 계정 처리 등 약 11M gas)이 있다. 그래서 키퍼는 동시에 들어온 claim을 tx 하나에 여러 `Claim` 메시지로 묶어 보낸다.

- 전송 작업자는 하나이고, 한 번에 tx 하나만 보낸다(계정 sequence가 하나라서).
- tx가 나가 있는 동안 들어온 claim은 큐에 쌓이고, 다음 tx에 최대 `COO_BATCH_MAX`개(기본 2개)까지 함께 나간다. 한가할 때 들어온 claim은 기다리지 않고 바로 혼자 나간다. 그래서 지연이 늘지 않는다.
- claim이 큐에서 나올 때마다, 들어올 때 체인을 읽지 않고 확인한 것을 다시 확인한다. 전달 상태(키퍼 role, gas price, 잔고, 실패 차단기), 그 claim의 캠페인과 생성자의 실패 예산, claim 종료 여유 시간이다. 더는 통과하지 못하는 claim은 그 오류로 응답하고 보내지 않는다.
- 키퍼 role이 없거나 gas price가 `COO_MAX_GAS_PRICE`보다 높은 동안에는 큐의 claim을 붙잡아 둔다. 보내지도 응답하지도 않는다. 그 상태가 풀리면 나간다. 그 전에 요청의 `COO_CLAIM_TIMEOUT`이 다 되면 `relay_paused`와 그 이유로 응답하고, 그 claim은 보내지 않는다.
- 메시지마다 시뮬레이션 한도를 따로 잡고, `COO_MAX_DEPOSIT`을 정했으면 storage deposit 상한도 싣는다. 묶음 전체 한도는 그 합이다.
- claim 여러 개를 담은 tx가 실패하면(시뮬레이션에서, 또는 체인에서) 어느 claim 때문인지 tx가 알려 주지 않으므로, 그 claim들을 하나씩 따로 tx에 담아 보낸다. 그러면 claim마다 자기 결과를 받는다. 그 tx마다 보내기 전에 큐에서 나올 때의 확인(전달 상태, 실패 예산, claim 종료 여유 시간)을 다시 한다. 실패한 묶음이 차단기를 열었거나 캠페인의 실패 예산을 다 썼을 수 있기 때문이다. 더는 통과하지 못하는 claim은 그 오류로 응답하고 보내지 않는다. 체인에서 실패한 묶음 뒤라면, 이렇게 거절된 claim도 아래의 포기한 claim처럼 혼자 시뮬레이션하고 붙잡아 둔다.
- **체인에서 실패한 묶음**은 실패 차단기에 한 번 센다(그 수수료는 이미 냈다). 그리고 그 묶음에 있던 모든 캠페인의 claim을 10분 동안 tx 하나에 하나씩 보낸다. 그 뒤 혼자 보낸 claim 중 시뮬레이션에서 실패한 claim은 묶음 실패의 책임을 진다(그 캠페인과 생성자에 센다). 체인에서 실패한 claim은 자기 tx의 비용을 진다.
- 자기 tx가 나가기 전에 요청을 포기한(연결이 끊기거나 시간이 초과된) claim은 보내지 않는다. 다만 묶음이 체인에서 실패한 뒤에는 그런 claim도 혼자 시뮬레이션한다. 실패하는 claim은 다른 claim처럼 세고 붙잡아 두고, 나머지도 1분 동안 붙잡아 둔 뒤에 뺀다. 다시 확인할 때 체인에 닿지 못한 claim도 1분 동안 붙잡아 둔다. 연결을 끊는다고 실패한 묶음의 claim을 바로 다시 시도할 수 있게 되지는 않는다.
- **체인에서 실패한 claim**(DeliverTx 실패, 묶음이 체인에서 실패한 직후 혼자 시뮬레이션해도 실패한 claim)은 붙잡아 둔다.
  - 그 링크(shared 캠페인은 수령인. shared 캠페인의 모든 수령인은 링크 하나를 같이 쓰기 때문이다)는 1분 동안 `rate_limited`(429)로 거절한다.
  - 그 캠페인의 claim은 10분 동안 묶지 않고 tx 하나에 하나씩 보낸다. 그래서 링크 하나로 다른 claim의 묶음을 계속 되돌릴 수 없다.
- **결과를 모르는 claim**(보냈지만 60초 안에 결과를 못 받음)도 그 링크(shared는 수령인)를 1분 동안 `claim_in_progress`(409)로 거절한다. 그 tx가 아직 mempool에 있을 수 있어서, 그동안 다시 보낸 claim은 시뮬레이션을 통과하고 둘 중 하나가 체인에서 실패하기 때문이다. 이미 큐에 들어와 있던 같은 링크의 claim도 시뮬레이션하지 않고 같은 오류로 응답한다.
- 각 요청의 지급액은 그 tx의 `Claimed` 이벤트에서 `pubKey|recipient`로 찾는다. 같은 tx에 묶인 요청은 같은 `txHash`를 받는다.
- 요청이 취소되거나 시간이 초과돼도, 이미 보낸 tx는 끝까지 처리한다. 큐에서 아직 나가지 않은 요청만 빠진다.
- tx는 `broadcast_tx_sync`로 보낸다(CheckTx만 기다린다). 그다음 hash로 `tx` 결과를 0.5초마다 조회해 커밋을 확인한다. 시뮬레이션부터 결과 확인까지 tx 하나에 60초 제한이 걸린다. 이 60초는 claim이 큐에서 나와 tx에 실린 때부터 센다. 큐에서 기다리는 시간은 요청 전체 제한(`COO_CLAIM_TIMEOUT`, 기본 90초)에서만 빠진다. 제한 안에 결과가 안 나오면 "결과 모름"(`chain_error` 또는 `unavailable`)으로 응답한다. 이때 tx는 나중에 체인에 들어갈 수 있으므로, 웹은 체인에서 claim 여부를 다시 확인한다.
- 계정 sequence는 처음 한 번만 체인에서 읽고, 그 뒤로는 키퍼가 직접 센다. 결과를 모르는 tx도 sequence를 하나 차지한 것으로 친다. 그래서 다음 tx가 같은 sequence로 충돌하지 않는다. mempool에서 빠진 tx나 다른 프로세스가 같은 키를 써서 CheckTx가 서명 오류(unauthorized)로 거부하면, 계정을 다시 읽고 한 번만 다시 서명해 보낸다.

| claim 수 / tx | gas 합계   | claim당 gas | 단건 대비 |
| ------------- | ---------- | ----------- | --------- |
| 1             | 16.3–16.7M | 16.3–16.7M  | –         |
| 2             | 21.8M      | 10.9M       | −35%      |
| 4             | 32.8M      | 8.2M        | −51%      |
| 8             | 54.7–58.4M | 6.8–7.3M    | −55~59%   |

(gnodev 측정. 지금의 bucket 구조와 claim 수수료 전에 측정해서 지금의 합계가 아니라 묶음 전송으로 줄어드는 비율을 보여 준다. 지금 고정 claim 하나는 약 27M이다("저장 구조와 비용" 참고). 8개 행의 큰 값은 sealed(봉인) claim으로, seal 검증 때문에 claim당 약 0.5M 더 든다.)

### 체인 실패 예산

시뮬레이션을 통과한 claim도 체인에서 실패할 수 있고, 그 수수료는 전부 키퍼가 낸다. 링크를 가진 사람이 같은 링크를 자기 지갑으로 먼저 claim하거나, 생성자가 그 사이 캠페인을 멈추거나 링크를 철회하면 일부러 일으킬 수도 있다. 그래서 키퍼는 체인에서 실패한 claim(위 "체인에서 실패한 claim")을 센다.

- 결과는 전송 작업자가 직접 센다. 요청이 아직 연결되어 있는지와 상관없다. claim이 나간 뒤 연결을 끊어도 실패가 수치에서 빠지지 않는다.
- 한 캠페인의 claim이 `COO_FAIL_WINDOW`(1시간) 안에 `COO_FAIL_PER_CAMPAIGN`(3)번 실패하면, 그 캠페인의 claim을 `COO_FAIL_COOLDOWN`(1시간) 동안 `relay_paused`(503)로 거절한다.
- 한 생성자의 캠페인들이 합쳐서 `COO_FAIL_PER_CREATOR`(5)번 실패하면, 그 생성자의 모든 캠페인을 같은 시간 동안 거절한다. 캠페인을 바꿔 가며 실패시키는 경우를 막는다.
- 실패 차단기: `COO_BREAKER_WINDOW`(10분) 안에 체인에서 실패한 tx가 `COO_BREAKER_FAILURES`(10)개 이상이고, 그동안 블록에 들어간 claim의 `COO_BREAKER_RATIO`(0.25) 이상이면, 모든 claim을 `COO_BREAKER_PAUSE`(5분) 동안 `relay_paused`로 거절하고 `COO_ALERT_WEBHOOK_URL`로 알린다. 실패한 tx는 하나에 한 번 센다. claim 하나짜리 tx든, 누구 책임이든 묶음이든 같다. 실패한 묶음의 책임을 진 claim은 그 캠페인과 생성자에만 세므로, 묶음의 수수료를 두 번 세지 않는다. 비율 조건이 있어서, claim이 많은 때 드물게 생기는 경합 실패로는 열리지 않는다.
- 시뮬레이션에서 거절된 claim은 수수료가 들지 않으므로 세지 않는다. 결과를 모르는 claim도 세지 않는다.
- 거절(`relay_paused`, 이유 `paused`)은 링크를 조회하거나 Turnstile을 확인하기 전에 하고, 큐에 있던 claim이 큐에서 나올 때 다시 한다. 숫자를 `0`으로 두면 그 검사를 끈다.
- 수치는 키퍼 프로세스 메모리에만 있어 재시작하면 처음부터 센다.

### 전달 상태

`GET /v1/status`는 전달 상태 객체를 반환하고, `GET /v1/config`도 같은 객체를 `relay`로 담는다.

```json
{
  "ready": false,
  "reason": "gas_price_high",
  "keeperRole": true,
  "roleCheckedAt": "1800000000",
  "gasPrice": "5.5",
  "maxGasPrice": "5",
  "gasCheckedAt": "1800000010"
}
```

| 필드 | 뜻 |
| ---- | -- |
| `ready` | 키퍼가 지금 claim을 전달하면 `true`다. |
| `reason` | 전달할 때는 `""`다. 아니면 `no_keeper_role`, `gas_price_high`, `low_balance`, `balance_unknown`(잔고를 `COO_BALANCE_FAILURES`번 연속으로 읽지 못함), `paused`(실패 차단기가 열림) 중 먼저 해당하는 것이다. 지금 보낸 claim은 이 이유와 함께 `relay_paused`를 받는다. |
| `keeperRole` | 마지막 role 확인에서 키퍼 계정에 키퍼 role이 있었는지(첫 응답 전에는 `false`). |
| `roleCheckedAt` | 마지막으로 응답을 받은 role 확인 시각. unix 초, 문자열(`"0"`: 아직 없음). |
| `gasPrice` | 마지막으로 읽은 체인 gas price. 1000 gas당 ugnot, 10진 문자열(`"0"`: 아직 없음). |
| `maxGasPrice` | `COO_MAX_GAS_PRICE`, 10진 문자열. 상한이 없으면 `"0"`이다(`COO_GAS_FEE`가 고정 금액일 때도). |
| `gasCheckedAt` | 마지막으로 gas price를 읽은 시각. unix 초, 문자열(`"0"`: 아직 없음). |

- **키퍼 role**: 키퍼는 시작할 때와 `COO_ROLE_INTERVAL`(60초)마다 realm에 `IsKeeper(<keeper address>)`를 묻는다. role이 없으면 realm은 claim 수수료를 주지 않고 gatekeeper로도 받지 않으므로, role을 다시 받을 때까지 claim을 전달하지 않는다. 새 claim은 `relay_paused`(이유 `no_keeper_role`)를 받고, 큐의 claim은 붙잡아 둔다. role을 잃은 때와 다시 받은 때를 로그에 남기고 `COO_ALERT_WEBHOOK_URL`로 알린다.
- **gas price**: 키퍼는 시작할 때와 `COO_GAS_PRICE_INTERVAL`(10초)마다 체인 gas price를 읽는다. 이 값이 `COO_MAX_GAS_PRICE`(기본 1000 gas당 5 ugnot)보다 높은 동안 새 claim은 `relay_paused`(이유 `gas_price_high`)를 받고, 큐의 claim은 상한 이하로 돌아올 때까지 붙잡아 둔다. 각 tx의 수수료는 `COO_GAS_FEE=auto`에서 설명한 대로 상한을 적용해 계산한다.
- **잔고**: `COO_MIN_BALANCE`보다 적으면 새 claim은 `relay_paused`(이유 `low_balance`)를 받고, 큐의 claim도 큐에서 나올 때 같은 응답을 받는다. 키퍼는 `COO_BALANCE_INTERVAL`마다 잔고를 읽고, 네이티브 `ugnot` 코인만 센다(realm이 발행한 코인은 이름이 무엇이든 다른 denom이다). 확인이 `COO_BALANCE_FAILURES`번(기본 3번) 연속으로 실패하면 잔고를 알 수 없는 것으로 본다. dev가 아닌 체인에서는 확인이 다시 성공할 때까지 새 claim과 큐의 claim이 `relay_paused`(이유 `balance_unknown`)를 받고, `COO_ALERT_WEBHOOK_URL`로 알린다. dev 체인에서는 경고만 남긴다.
- 체인에 닿지 못한 role·gas price 확인은 마지막 응답을 그대로 둔다. 첫 응답 전에는 아무것도 붙잡지 않는다. 잔고 확인은 `COO_BALANCE_FAILURES`번 연속으로 실패할 때까지 마지막 응답을 그대로 둔다.

### shared QR 봇 방어

- **challenge**: `<campaignId>.<expiry>.<bits>.<random>.<mac>` 형식이다.
  - mac은 `HMAC-SHA256(COO_CHALLENGE_SECRET, "coo:challenge:v1|"+body)`의 앞 16바이트다. `COO_CHALLENGE_BIND_IP=true`면 `"coo:challenge:v2|"+<클라이언트 IP 키>+"|"+body`로 계산해, 챌린지를 받은 네트워크에서만 쓸 수 있다(기본은 꺼짐. 풀이 중에 Wi-Fi와 모바일 데이터를 오가면 다시 받아야 한다).
  - 서버에 상태를 저장하지 않는다. 5분 뒤 만료되고 한 번만 쓸 수 있다.
  - 키퍼는 체인을 조회하기 전에 MAC, 만료, 사용 여부, PoW부터 확인한다. 위조하거나 이미 쓴 챌린지를 다시 보낸 요청은 RPC와 Turnstile을 쓰지 않고 거절한다.
  - challenge가 없는 shared claim과 Turnstile을 통과하지 못한 claim은 캠페인 조회 한 번 뒤에 거절한다. 링크·수령인 조회(`LinkJSON`, `HasClaimed`)는 이 검사를 통과한 뒤에만 한다.
  - challenge는 Turnstile 검사 바로 전에 사용 처리하고, 그 뒤 claim이 어떻게 되든 되돌리지 않는다. 그래서 푼 challenge 하나로 Turnstile 검사는 한 번까지만 받고, 클라이언트는 시도마다 새 challenge를 쓴다. IP별 횟수는 그 뒤(`HasClaimed` 확인 뒤)에야 쓰고, claim이 확실히 실패했을 때만 되돌린다.
- **PoW**: `sha256("coo:pow:v1|<challenge>|<recipient>|<nonce>")`의 앞 `bits`개 비트가 0이 되는 nonce를 찾는다.
  - 기본 18비트로, 브라우저에서 1초 미만이 걸린다.
  - 수령인 주소에 묶여 있어서 푼 결과를 다른 주소에 재사용할 수 없다.
- **IP별 한도**: 캠페인당 IP마다 성공한 claim 수를 센다. 기본은 24시간에 3회다.
- **Turnstile**: `COO_TURNSTILE_SECRET`과 `COO_TURNSTILE_SITEKEY`를 설정하면 켜진다. dev가 아닌 체인에서 `COO_SHARED=true`면 **필수**이고, 없으면 키퍼가 시작하지 않는다. 테스트용으로 위험을 감수할 때만 `COO_SHARED_ALLOW_NO_CAPTCHA=true`로 끈다.
  - 토큰의 `action`이 `coo-claim`(웹 위젯이 넣는 값)이어야 하고, `hostname`이 `COO_TURNSTILE_HOSTNAMES`(기본: `COO_CORS_ORIGINS`의 호스트) 중 하나여야 한다. 대소문자는 구분하지 않는다. `COO_TURNSTILE_HOSTNAMES=*`이거나, 이 값 없이 `COO_CORS_ORIGINS=*`이면 hostname을 검사하지 않는다. 이 설정은 dev 체인에서만 허용한다.
  - 토큰은 Turnstile `cData`로 그 claim의 챌린지에 묶여야 한다. 웹은 위젯을 `cData` = 정확한 `challenge` 문자열(`GET /v1/challenge`에서 받아 `POST /v1/claims`의 `challenge`로 돌려주는 값)의 SHA-256을 소문자 hex로 쓴 64자로 렌더링한다. 키퍼는 siteverify가 돌려준 `cdata`가 `hex(sha256(challenge))`와 같아야 받는다. 이 값이 없거나 다른 챌린지로 푼 토큰은 다른 Turnstile 실패처럼 `challenge_failed`로 거절한다.
- **요청 형식**: `POST /v1/claims`는 `Content-Type: application/json`만 받는다(415). 브라우저가 preflight 없이 보내는 `text/plain`·form 요청을 막는다.
- realm은 gatekeeper가 제출한 claim만 받는다. 그래서 체인에 직접 제출해 이 검사를 우회할 수 없다.

### 에러

에러 본문은 `{"error":{"code","message","reason?"}}`다. `reason`은 `relay_paused`일 때만 있고, `no_keeper_role`, `gas_price_high`, `low_balance`, `balance_unknown`, `paused` 중 하나다.

| HTTP | code                                               |
| ---- | -------------------------------------------------- |
| 400  | `invalid_argument`                                 |
| 401  | `bad_signature`                                    |
| 403  | `unauthorized`, `challenge_failed`                 |
| 404  | `not_found`                                        |
| 409  | `already_claimed`, `claim_in_progress`, `inactive` |
| 422  | `fee_too_low`, `asset_not_served`                  |
| 429  | `rate_limited`                                     |
| 502  | `chain_error`                                      |
| 503  | `unavailable`, `halted`, `relay_paused`            |

`rate_limited`(429)는 IP별 요청 한도, shared 캠페인의 IP별 claim 한도, 체인에서 실패한 링크·수령인의 1분 대기, 그리고 이번 시간의 claim을 다 받은 shared 캠페인(realm의 `sharedClaimsPerHour`. realm이 claim을 `rate_limited`로 거부할 때도)에 쓴다. `claim_in_progress`(409)는 같은 링크의 claim이 처리 중이거나, 직전 claim의 결과를 아직 모를 때(1분) 쓴다. `relay_paused`(503)는 키퍼가 claim을 전달하지 않는 동안(이유 `no_keeper_role`, `gas_price_high`, `low_balance`, `balance_unknown`, 그리고 실패 차단기가 열린 동안 `paused`)과, 체인 실패 예산에 걸린 캠페인·생성자의 claim(이유 `paused`)에 쓴다. 오류 메시지는 자기 지갑으로 받으라고 안내한다(shared 캠페인은 나중에 다시 시도하라고 한다). `inactive`(409)는 claim 기간이 `COO_CLAIM_END_MARGIN` 안에 끝나는 캠페인에도 쓴다.

### 환경변수

키퍼는 `COO_*` 환경변수만 읽는다. 변수마다 기본값과 운영 권장값을 [operations.ko.md](operations.ko.md)("키퍼 설정")에 정리했다.

### 종료 (SIGTERM/SIGINT)

- 새 연결을 받지 않고, SSE 스트림은 바로 닫는다(웹은 `Last-Event-ID`로 다시 연결한다).
- 처리 중인 claim은 `COO_CLAIM_TIMEOUT`+1초(최대 30초)까지 기다린다. 그 뒤에도 남은 요청은 연결을 끊는다. 이미 보낸 tx는 체인에 들어갈 수 있고, 웹은 체인에서 claim 여부를 다시 확인한다. 이렇게 끝나도 종료 코드는 0이다.

## 5. 웹

| 경로                     | 화면                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| `/`                      | 소개, 진행 중인 캠페인, 내 캠페인과 할 일 목록                                             |
| `/new`                   | 캠페인 생성: 모드(고정, 행운, 금액별, shared QR), GNOT 또는 GRC20, PIN, 메시지, 기간       |
| `/campaigns`             | 모든 캠페인 목록(최신순, 페이지 단위)                                                      |
| `/campaigns/:id`         | 공개 화면: 진행 상황과 claim 차트. 수령인 주소는 보여 주지 않는다. 생성자에게는 관리 화면 링크 |
| `/campaigns/:id/manage`  | 생성자 관리 화면(`?tab=settings`, `overview`, `links`). 생성자 sign-in 필요               |
| `/campaigns/:id/print`   | QR 카드 인쇄. shared 모드는 포스터 한 장. 관리 화면과 같은 생성자 sign-in 필요            |
| `/c/:id#k=…`             | 받는 사람의 claim 화면                                                                     |

`:id`는 캠페인 ID를 그대로 쓴 10진수다(`1`, `42`). 부호, 공백, 앞자리 0, 다른 진법은 쓰지 않는다. 그 밖의 표기(`0x1`, `+1`, `01`)는 찾을 수 없는 페이지를 보여 준다.

지갑 트랜잭션:

- 모든 지갑 트랜잭션은 같은 메시지와 첨부 코인으로 `.app/simulate`를 돌려 가스를 정한다(+25% + 2M, 블록 가스 한도의 절반 이하). 시뮬레이션에서 realm이 거부하면 보내지 않는다. 계정 공개키를 모를 때만 규모를 반영한 고정 한도를 쓴다(`web/src/lib/coo.ts`, "저장 구조와 비용"의 측정값보다 약 1.5배 높게 잡았다).
- 그 한도 안에서 시뮬레이션이 gas 부족으로 끝나면 고정 한도로 대신하지 않는다. 트랜잭션을 보내지 않고, 트랜잭션 하나가 쓸 수 있는 것보다 많은 gas가 필요하다고 알린다.
- `AddLinks` 트랜잭션은 캠페인 카드 길이에 대한 추정치가 위 여유분을 더해 한도 안에 들어가는 만큼의 링크를 담는다. 최대 100개이고, 카드가 길면 더 적다(1.5B 한도에서 4,096자 카드는 약 78개). 그래도 시뮬레이션에서 gas가 모자라면 들어갈 때까지 절반으로 나누고, 링크 하나도 들어가지 않으면 등록을 멈춘다.
- `VITE_MAX_GAS_PRICE`를 정하면, 체인의 gas 가격(`auth/gasprice`)이 그보다 높은 동안에는 지갑 트랜잭션을 보내지 않고 나중에 다시 하라고 알린다.

캠페인 만들기(단계별):

- 지갑에 무엇이든 요청하기 전에, 생성 화면은 모든 단계를 순서대로 보여 주고, 단계마다 Adena에 무엇이 뜨는지(트랜잭션, 또는 무료 서명 요청), 비용(캠페인 만들기 단계), 짧은 설명을 적는다. 1) 캠페인 만들기(예치금, 서비스 수수료, claim 수수료. 모드와 크기에 상관없이 트랜잭션 하나), 2) 링크 키 메시지 서명(무료, 트랜잭션 아님. 이 캠페인의 링크를 여는 열쇠라서 어느 기기에서든 링크를 다시 만들 수 있다. 메시지에 적힌 사이트에서만 서명한다), 3) 링크 등록(위 "지갑 트랜잭션"처럼 정한 링크 묶음마다 트랜잭션 하나, 최대 100개, QR은 하나), 4) 공유 또는 인쇄. 시작 버튼에는 Adena 승인 횟수가 적혀 있다.
- 한 번 누르면 단계가 차례로 진행된다. 단계마다 지갑에 요청하기 전에 상태를 보여 준다(준비 중, "Adena를 확인하세요: 트랜잭션/서명 요청을 승인해 주세요", 트랜잭션 해시와 함께 블록 대기, 완료, 이유와 함께 멈춤). 상태는 스크린 리더에도 알린다.
- 비용 요약은 총 비용, 선물, 서비스 수수료(realm이 받을 때의 캠페인 수수료와 선물마다의 링크 수수료. 돌려받지 않는다), 받기 수수료(claim 수수료가 있을 때 선물마다의 claim 수수료), 링크 등록 비용, 링크당 수수료(claim 수수료와 링크 수수료. shared QR은 받기 1회당)를 보여 준다. 링크 등록 비용은 링크를 등록할 때 체인에 저장하는 비용의 추정치로(gas 제외), 기본 storage 가격에서 링크마다 약 (카드 길이 + 430) × 100 ugnot이다(shared QR은 링크 하나). 총 비용은 `CreateCampaign`이 가져가는 금액에 이 추정치를 더한 값이라 "≈"를 붙인다(GRC20 선물이면 토큰 금액과 GNOT 금액을 나란히). 캠페인 만들기 단계에는 `CreateCampaign`이 가져가는 금액만 적는다. claim 수수료가 있으면, 쓰이지 않은 받기 수수료는 캠페인을 종료하면 돌려받는다는 한 문장을 덧붙인다. 관리 화면은 보관 중이거나 환불된 claim 수수료, 선물 추가가 더하는 claim 수수료, Close가 환불할 미사용 수수료를 보여 준다.
- 생성 화면은 캠페인에 돈을 넣는 트랜잭션을 진행한 뒤 캠페인 관리 화면을 연다. 관리 화면은 같은 목록(끝난 단계는 완료로 표시)을 보여 주고 서명과 등록을 이어 간다.
- 양식은 `CreateCampaign`을 한 번만 보낸다. 지갑이 트랜잭션을 돌려주면(또는 보냈을 수도 있는 시점 이후에 실패하면) 시작 버튼은 다시 나타나지 않는다. 화면은 트랜잭션 결과에서 새 캠페인의 ID를 읽거나, 양식이 붙인 키 nonce로 생성자의 최근 캠페인에서 약 30초 동안 찾는다. 그래도 찾지 못하면 캠페인이 이미 만들어졌을 수 있다고 알리고, 다시 시작하는 대신 "내 캠페인"으로 가는 링크를 보여 준다. 지갑에서 거절한 요청이나 체인에서 실패한 트랜잭션은 양식을 다시 시작할 수 있는 상태로 둔다.
- 중간에 멈춰도(요청 거부, 트랜잭션 실패, 새로 고침) 끝난 일은 사라지지 않는다. 관리 화면은 체인과 이 브라우저(등록하지 않은 링크)에서 목록을 다시 만들고, 생성자가 이어서 하기를 누르면 남은 첫 단계부터 진행한다. 그 전에는 지갑에 아무것도 요청하지 않는다.

shared QR 캠페인:

- 어떤 크기의 shared QR 캠페인도 `CreateCampaign` 트랜잭션 하나로 만들고(선물마다 저장하는 것이 없다), 관리 화면의 QR 선물 추가도 `TopUp` 하나다.
- QR 링크는 다른 캠페인의 링크처럼 캠페인을 만든 뒤 등록한다.
- 생성 양식은 shared QR이 한 시간에 받는 claim 수(`ConfigJSON().sharedClaimsPerHour`)를 알려 준다. claim이 이 한도에 걸리면 claim 화면은 QR이 시간당 한도에 이르렀다고 알리고, 오류에 시각이 있으면 다시 열리는 시각도 보여 준다.
- shared QR을 고른 동안 생성 양식은 QR을 지킬 키퍼의 전달 상태(아래 "키퍼 전달 상태")를 확인한다. 키퍼 역할이 없는 키퍼면 만들 수 없다(realm도 그 게이트키퍼를 거부한다). 다른 이유(높은 gas 가격, 잔액 부족, 일시정지)는 경고만 보여 준다. 캠페인은 만들 수 있고, 키퍼가 다시 전달하면 claim이 진행된다.

메시지 카드:

- realm은 카드 길이로 `0`(카드 없음) 또는 `40..4096`자만 받는다. 40자 카드에는 nonce, 태그, 메시지 길이가 들어가므로 빈 메시지만 담긴다.
- realm의 카드 길이(`ConfigJSON().cardLen`)가 1–39이면 생성 양식이 그 이유를 설명하고 캠페인을 만들지 않는다. 그런 길이로 카드를 봉인하면 범위 오류 대신 번역된 오류가 나고, realm의 거부(`invalid_argument: card length must be 0 or 40..4096`)는 앱의 문구로 보여 준다.

키퍼 전달 상태:

- 키퍼는 claim을 전달하는지 알린다. `GET /v1/config`의 `relay`, 그리고 같은 객체만 돌려주는 `GET /v1/status`: `{ready, reason, keeperRole, roleCheckedAt, gasPrice, maxGasPrice, gasCheckedAt}`. `reason`은 `""`이거나 `no_keeper_role`, `gas_price_high`, `low_balance`, `paused` 중 하나다. `gasPrice`와 `maxGasPrice`는 1,000 gas당 ugnot의 10진 문자열이고(`"0"`은 상한 없음), 시각은 unix 초다. 준비되지 않은 동안 `POST /v1/claims`는 같은 `reason`과 함께 503 `relay_paused`로 답한다.
- 웹은 두 가지를 직접 확인한다. realm에서 키퍼의 역할(`vm/qeval`로 `IsKeeper(keeper)`)과, 체인의 gas 가격(`auth/gasprice`)을 키퍼의 `maxGasPrice`와 비교한 결과다. 이것이 키퍼의 상태와 다르면 더 엄격한 쪽을 따른다. 어느 쪽도 아니라고 하지 않을 때만 준비된 것으로 본다. 이유가 여럿이면 가장 심각한 것을 보여 준다(`no_keeper_role`, 다음 `paused`, `low_balance`, `gas_price_high`).
- 전달 상태를 알리지 않는 키퍼(이전 버전 키퍼, 또는 `GET /v1/status`가 404)는 웹의 확인 결과가 다르지 않으면 준비된 것으로 본다. 웹이 모르는 이유는 `paused`로 읽는다.
- 상태 변화는 polite live region으로 보여 주므로, 스크린 리더가 전달이 멈췄을 때와 다시 쓸 수 있을 때를 알린다.

생성자 sign-in:

- 관리 화면과 인쇄 화면은 캠페인 생성자 지갑만 연다. 지갑이 sign-in 메시지에 서명하면(수수료 없음, 아무것도 전송하지 않음. 한 줄이며 purpose `coo/sign-in`의 sign-data 형식) 24시간 동안 열린다. 캠페인을 만든 직후에는 생성 tx 서명으로 대신한다.
- 세션은 계정 하나의 연결에 묶인다. 계정을 바꾸거나 연결을 끊으면 끝난다. 관리 종료(sign-out)를 누르면 세션이 끝나고, 페이지가 메모리에 들고 있던 링크 master 키도 버린다.
- UX를 위한 장치다. 권한은 realm이 tx 서명자로 판단한다.

관리 화면 기능:

- 실시간 토스트와 브라우저 알림, claim 누적 차트
- 링크 생성과 복구, CSV 내보내기(PIN은 링크와 따로 보내도록 별도 파일로 내보낸다), QR
- 철회, 일시정지, 연장, 선물 추가
- 종료: Close와 Purge를 묶어 가능한 적은 tx로 보낸다. tx마다 블록 gas 한도의 절반(`consensus_params` MaxGas, 읽지 못하면 1.5B) 안에서 Close와 Purge 페이지를 담고, gasWanted는 시뮬레이션(`.app/simulate`) 사용량에 25%와 2M을 더한 값이다. 남은 저장 공간을 넘는 Purge는 tx 전체를 되돌리므로(`inactive`), 페이지 수는 시뮬레이션으로 정한다. 시뮬레이션을 못 하면 Close 25M과 Purge 한 페이지(최대 160M) 고정값을 쓴다. tx마다 앱의 RPC 노드가 이전 블록을 반영한 캠페인 상태로 계획한다. 노드가 몇 초 안에 그 블록을 보여 주지 않으면 화면은 멈추고 다시 눌러 달라고 알리며, 이 화면에서 이미 보낸 Close는 다시 보내지 않는다. 중간에 멈추면 "스토리지 예치금 돌려받기"로 이어서 Purge한다.
- shared 모드: QR 교체

claim 화면 동작:

- 종료되었거나 정리된 캠페인을 먼저 처리한다.
- PIN 캠페인이면 PIN 입력 화면을 띄운다.
- shared 모드에서는 PoW를 풀고, 설정되어 있으면 Turnstile도 거친다. Turnstile을 쓰면 화면이 먼저 챌린지(`GET /v1/challenge`)를 받고, 위젯을 `cData` = 그 챌린지의 SHA-256 소문자 hex로 렌더링하며, 토큰은 그 토큰을 만든 챌린지와 함께만 보낸다. 시도할 때마다(받았든 거절됐든) 새 챌린지와 새 위젯을 쓰고, 곧 만료될 챌린지는 PoW 전에 새로 받는다.
- Turnstile 스크립트는 이 화면에서만, 필요할 때 불러온다. claim 화면(`/c/*`)은 Turnstile을 허용하는 별도의 Content-Security-Policy로 서빙되고, 다른 화면은 제3자 스크립트를 전혀 허용하지 않는다. 앱은 claim 화면으로 들어가거나 나올 때 페이지 전체를 다시 불러오므로, 링크 secret을 읽는 화면에서 claim 화면이 불러온 스크립트가 돌 일이 없다.
- 키퍼로 claim을 보내기 전에 화면은 전달 상태(위 "키퍼 전달 상태")를 읽고, 선물이 기다리는 동안 10초마다 다시 확인한다. 키퍼가 전달하지 않는 동안에는 이유를 쉬운 말로 알리고, 키퍼로 받기 버튼을 끄고, (1회용 링크면) 내 지갑으로 받기를 펼친다. `gas_price_high`이면 가격이 내려가면 claim이 다시 진행된다고 알린다. shared QR은 게이트키퍼로만 받을 수 있으므로 수령인에게 기다려 달라고 하고, 키퍼가 다시 전달하면 버튼을 다시 켠다.
- `reason`이 있는 `relay_paused` 거절은 이유별로 설명하고, 이유가 없는 거절(키퍼의 온체인 실패 예산)은 캠페인 단위 문구를 그대로 쓴다. 어느 경우든 화면은 전달 상태를 다시 읽는다.
- 키퍼 오류는 아래 "오류"의 코드면 앱의 문구로, 그 밖의 코드면 일반 문구로 보여 준다. 키퍼가 보낸 문구는 `chain_error`와 `unavailable`일 때만, 한 줄로, 제어·양방향 문자를 지우고 160자까지만 보여 준다.
- 직접 받기(self-claim)의 gasWanted는 시뮬레이션 사용량에 25%와 2M을 더한 값이다. 시뮬레이션을 못 하면(체인에 공개키가 없는 첫 tx 계정 등) ugnot 고정 40M, 행운 50M, GRC20 고정 60M, GRC20 행운 70M을 쓴다. 시뮬레이션에서 realm이 거절하거나 claim이 gas 부족으로 끝나면 tx를 보내지 않는다.
- 직접 받기 안내는 수령인 지갑이 돌려받는 카드 storage 환불액(카드 글자당 약 100ugnot)을 알려 준다. claim이 1회용 링크의 카드를 지우므로, 화면은 claim 전에 메시지를 한 번 읽어 완료 화면까지 들고 있는다.
- Adena 모바일: 요청을 보낼 때 무작위 요청 id, 용도, 링크 fragment를 localStorage에 30분 동안 둔다(앱이 콜백을 새 탭에서 열면 sessionStorage가 비어 있다). 콜백 URL에는 링크 secret을 싣지 않는다. 돌아온 `?response=`는 그 id와 같을 때만 받고, 받은 뒤 지운다. 앱이 알려 준 주소는 사용자가 확인한 뒤에만 저장하고, 그때부터 30분 동안 claim 양식을 채운다. 그보다 오래된 주소는 지운다. 실패 응답의 문구는 보여 주지 않고, 거절 여부와 단순한 오류 코드만 보여 준다. 남겨 둔 요청(링크 fragment를 담고 있다)은 그 링크의 선물을 받았을 때, 다른 링크의 claim 화면이 Turnstile을 불러오기 전, 만료 뒤 앱이 다시 시작될 때도 지운다. claim 화면은 링크를 받았거나, 철회됐거나, 다 쓰였거나, 캠페인이 종료되면 `sessionStorage`에서 링크 secret을 지운다.

### 웹 환경변수

빌드 시점의 `VITE_*`, `COO_*` 변수와 빌드 결과는 [operations.ko.md](operations.ko.md)("웹 빌드 변수")에 정리했다.
