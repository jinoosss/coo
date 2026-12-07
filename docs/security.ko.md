# 보안: 링크 생성과 관리

[English](security.md) | **한국어**

Coo 링크는 선물의 무기명 토큰이다. 비밀값을 가진 사람이면 누구나 claim할 수 있다. 이 문서는 링크를 어떻게 만들고, 보관하고, 나눠 주고, claim하고, 관리하는지, 단계마다 무엇이 지켜 주고 무엇은 지켜 주지 못하는지 설명한다. 정확한 형식은 [interfaces.ko.md](interfaces.ko.md), 컴포넌트 구성은 [architecture.ko.md](architecture.ko.md)에 있다.

## 무엇을, 누구로부터 지키는가

| 자산 | 위치 | 위협 |
| ---- | ---- | ---- |
| 예치한 선물 | Coo realm | 정당한 수령인이 아닌 사람의 탈취, 캠페인이 끝날 때의 손실. |
| 링크 비밀값 | 생성자의 브라우저, 수령인에게 전달한 URL | 가로채기, 로그나 referrer를 통한 유출, 페이지에 주입된 스크립트. |
| 생성자의 링크 키 서명 | 브라우저에서 계산, 저장하지 않음 | 같은 서명을 요구하는 피싱 사이트. |
| 키퍼 GNOT | 키퍼 계정 | 실패하는 claim이나 잔고를 빼 가는 claim의 gas를 떠안는 것. |

고려하는 공격자는 다음과 같다. 링크를 가로채거나 추측하는 제3자, 피싱 사이트, 정직하지 않거나 탈취된 키퍼, mempool을 지켜보는 누구나, shared QR을 노리는 봇, 토큰 발행자, 수령인에게 부당하게 행동하는 생성자.

## 링크의 구조

```
https://<site>/c/<campaignId>#k=<secret>
```

- `secret`은 무작위로 보이는 32바이트다(base64url, 43자). 링크 키의 ed25519 seed이거나, PIN 캠페인이면 seed를 만드는 `scrypt(PIN, "coo:pin:v1|" ‖ secret)`의 입력이다.
- **비밀값은 URL fragment에만 있다.** 브라우저는 fragment를 서버로 보내지 않는다. 그래서 웹 호스트, 키퍼, 체인 어디에도 닿지 않는다.
- **체인에는 공개키만 올라간다**(`AddLinks`). 선택적인 봉인(행운 선물)과 암호화한 메시지 카드가 함께 올라간다.

## 링크 생성

### 지갑 서명 하나에서 결정적으로 유도

생성자의 지갑이 Adena `SignArbitrary`로 고정된 텍스트에 서명한다. 트랜잭션이 아니고 비용도 없다. Adena는 결정적으로 서명하므로(RFC 6979) 같은 지갑은 항상 같은 서명을 만든다. 그래서 나중에 모든 링크를 다시 유도할 수 있다.

```
master   = sha256(signature)
secret_i = HMAC-SHA256(master, "coo:link:v1|<campaignId>|<i>")
pin_i    = HMAC-SHA256(master, "coo:pin:v1|<campaignId>|<i>")[:8] as an integer mod 10^6
```

**캠페인별 키(v3, 새 캠페인의 기본값. 그 전에는 v2).** 웹은 캠페인을 만들 때 128비트 랜덤 nonce를 캠페인 옵션(`k3=<32 hex>`, 기존 캠페인은 `k2=`)에 저장한다. 서명 메시지에는 사이트, 체인, realm, 계정, 캠페인, nonce가 들어간다(첫 줄은 `Coo link keys v3` 또는 `v2`).

```
Coo link keys v3
site: <web origin>
chain: <chainId>
realm: <realm>
account: <creator address>
campaign: <campaignId>
nonce: <k3 nonce>

Sign only on <web origin>. This signature unlocks the gift links of campaign #<campaignId>: never sign this message for another site.
It is not a transaction and costs nothing.
```

- 피싱으로 빼앗긴 v2나 v3 서명은 계정 전체가 아니라 **캠페인 하나**만 노출한다.
- ECDSA 서명 `(r, s)`는 `(r, n − s)`로도 똑같이 유효하다. v2는 지갑이 돌려준 서명 바이트를 그대로 해시하므로, 어느 날 지갑이 다른 형태를 돌려주면 다른 링크가 유도된다. v3는 `r`과 `s`의 low 형태를 해시하므로(`master = sha256("coo:master:v3|" ‖ r ‖ s_low)`) 두 형태 모두 같은 링크를 유도한다. 캠페인은 만들어진 버전으로 계속 유도하므로 v1, v2 링크는 전과 똑같이 복구된다.
- nonce는 캠페인이 체인에 생긴 뒤에야 존재한다. 그래서 피싱 사이트가 아직 없는 캠페인의 서명을 모아 둘 수 없다.
- nonce 도입 전에 만든 캠페인은 계정 전체용 **v1** 메시지를 계속 쓴다. 그 서명으로 계정의 모든 v1 링크와 PIN을 유도할 수 있다.

**링크를 유도하기 전의 확인**(`web/src/lib/masterKey.ts`):

- 연결된 지갑이 그 캠페인의 생성자여야 한다. 다른 계정의 키로 만든 링크는 등록은 되지만 복구할 수 없다.
- 돌아온 서명이 그 계정과 정확히 그 메시지에 대해 검증돼야 한다. 다른 것에 서명하는 지갑은 다시 유도할 수 없는 링크를 유도하게 된다.
- master 키는 페이지 세션 동안 메모리에만 있다. 지갑 연결이 끊기거나 계정이 바뀌면 버리고, 저장소에는 절대 쓰지 않는다.
- 서명 요청은 예고 없이 오지 않는다. 캠페인을 만들 때는 모든 단계를 먼저 보여 주고(interfaces.ko.md의 "캠페인 만들기"), 서명 단계는 Adena가 열리기 전에 무료이고 트랜잭션이 아니며, 이 캠페인의 선물 링크를 여는 열쇠이고, 메시지에 적힌 사이트에서만 서명하라고 알린다. 그 단계가 화면에 없는데 Coo 링크 키 요청이 오면 거부한다.

### 사이트 origin 고정

메시지에는 사이트 origin이 들어가고, origin이 다르면 다른 링크가 유도된다. `VITE_SITE_ORIGIN`을 설정하면(운영에서 권장) 링크 URL과 메시지가 항상 정식 사이트를 가리키고, 다른 origin(예: 스테이징 주소)에서는 링크 생성, 등록, 복구가 **막힌다**. 그래서 실제 도메인에서 링크를 복구할 수 있고, 비슷하게 꾸민 페이지의 요청은 눈에 띄게 달라진다. 지갑은 `SignArbitrary` 요청의 origin을 검증하지 않는다. 그래서 origin 줄은 사용자가 피싱을 알아차리게 도울 뿐, 피싱을 막지는 못한다.

### PIN

- PIN 캠페인은 scrypt(`N=2^15, r=8, p=1`, 약 32 MiB, 휴대폰에서 수백 ms)로 유도한 키를 등록한다. 링크만으로는 서명할 수 없다.
- PIN은 따로 전달하는 것을 전제로 한다. CSV로 내보내면 PIN은 별도 파일에 들어간다.
- **6자리 PIN은 강한 보호가 아니다.** 링크 URL을 가진 사람은 체인의 공개키를 상대로 PIN을 오프라인에서 무차별 대입할 수 있다(CPU로 수십 시간, GPU라면 더 짧다). PIN은 유출된 링크가 곧바로 털리는 것만 막는다. 그사이 생성자가 알아차리고 철회할 시간을 번다.

### 메시지 카드

- 링크마다 캠페인 메시지가 들어 있다. **그 링크의 비밀값**에서 유도한 키(`HMAC-SHA256(secret, "coo:card:v1|<campaignId>")`)로 encrypt-then-MAC 방식으로 암호화하고, 캠페인의 고정 카드 길이에 맞춰 채운다.
- 체인은 내용도 길이도 알 수 없다. 링크 소유자(와 생성자)만 읽을 수 있다.
- 1회용 링크의 claim은 카드를 저장소에서 지운다(`Claimed` 이벤트에는 그대로 실린다). shared 링크의 카드 하나는 (종료 뒤) `Purge`까지 남고, `RevokeLink`는 철회한 링크의 카드를 지운다. 어느 쪽도 읽을 수 있는 사람을 바꾸지 않는다.
- claim 페이지는 인증에 성공한 카드만 보여 주고, 표시하기 전에 텍스트를 정리한다.
- realm은 base64url 텍스트(`A–Z a–z 0–9 - _`) 뒤를 `.`로 채운 카드만 저장한다. 웹이 만드는 형태다. 조회와 이벤트가 카드를 돌려주므로, 거기에는 임의의 바이트가 아니라 이 평문 텍스트만 실린다.

### 봉인된 금액 (행운 선물)

- 링크마다 금액을 `seal = commit ‖ ciphertext`로 등록한다. 둘 다 링크 비밀값에서 유도한 키를 쓴다. claim 전에는 `LinkJSON`이 금액을 `"0"`으로 알려 주고 봉인만 보여 준다.
- salt는 링크 비밀값에서 나온다. 그래서 비밀값이 없는 사람은 추측한 값을 커밋에 대조해 볼 수 없다.
- claim할 때 수령인이 `amount`와 `salt`를 공개한다. realm은 `SealCommit`을 다시 계산하고, 맞지 않으면 거절한다(`bad_signature`).
- 여전히 보이는 것: 링크 수, pot, 이미 claim된 금액, 그래서 남은 금액의 합.

### 체인 등록

- `AddLinks`는 캠페인 생성자만 부를 수 있다(호출당 링크 1–200개). realm은 모든 공개키와 봉인, 카드 길이와 형식, 활성 링크 한도(`≤ maxClaims`), 그리고 생성자가 저장소 버킷 하나에 몰아넣지 못하게 하는 버킷별 키 한도(취소한 키 포함 256개)를 확인한다.
- 카드와 미리 할당한 claim 기록의 storage deposit은 생성자가 낸다. 그래서 claim 때문에 키퍼가 생성자의 데이터 비용을 내는 일은 없다.

## 링크 보관과 전달

- **브라우저 캐시.** 생성한 링크는 생성자의 `localStorage`(`coo:links:v1:<chainId>:<realm>:<id>`)에 평문으로 캐시된다. 그 브라우저 프로필에 접근할 수 있는 사람이나 사이트에서 실행되는 어떤 스크립트든 읽을 수 있다. 아래의 CSP는 주입된 스크립트가 링크를 보낼 수 있는 곳을 좁힐 뿐, 스크립트를 들이지 않는 것을 대신하지는 못한다.
- **복구.** 캐시를 잃으면 같은 메시지에 다시 서명해 인덱스 `0…linkCount+25`를 유도하고 체인의 공개키와 대조한다. 예전 랜덤 키(결정적 유도 도입 전)로 만든 링크는 복구할 수 없다. 그 선물은 생성자가 캠페인을 종료할 때 돌아온다.
- **도메인 이전.** 새 origin에서는 다른 링크가 유도된다. 옮기기 전에 옛 origin에서 링크를 CSV로 백업한다.
- **CSV와 인쇄.** 내보낸 파일에는 살아 있는 비밀값이 들어 있다. 현금처럼 다룬다. 공유 드라이브나 채팅에 두지 말고, 선물을 다 나눠 준 뒤에는 지운다. PIN 파일은 링크와 다른 경로로 보낸다.
- **링크를 공개적으로 올리지 않는다.** 링크를 먼저 연 사람이 선물을 가져간다. 공개 배포에는 shared QR 캠페인을 쓴다.

## claim

### 서명이 묶는 것

링크 키는 다음에 서명한다.

```
coo:claim:v1|<chainId>|<realmPath>|<campaignId>|<recipient>|<keeper>
```

- **체인, realm, 캠페인**이 묶인다. 그래서 서명을 다른 체인, 다른 배포, 다른 캠페인에서 재사용할 수 없다.
- **수령인**이 묶인다. 그래서 키퍼도 중간자도 선물을 다른 곳으로 돌릴 수 없다.
- **키퍼**가 묶이고, 고정·행운 링크는 서명된 키퍼가 **claim을 제출한 계정**(트랜잭션 서명자 또는 호출한 realm)이어야 realm이 받는다. claim 수수료(제출자가 키퍼 role을 가졌을 때)와 1회용 claim의 카드 storage 환불은 그 제출자에게 가므로, mempool에서 키퍼의 트랜잭션을 복사해 먼저 제출해도 복사한 쪽은 얻는 것이 없다. 거절되기 때문이다. 둘 다 언제나 링크 소유자가 고른 키퍼에게 간다.
- self-claim이면 수령인이 `keeper = recipient`로 서명하고 gas를 낸다. 수령인은 키퍼 role이 없으므로 claim 수수료는 지급되지 않고 캠페인에 남는다. 카드 storage 환불은 수령인이 받는다.
- **claim 수수료는 키퍼 role을 가진 계정에만 간다.** 링크를 많이 가진 수령인이 그 링크들을 메시지 여러 개짜리 트랜잭션 하나로 claim해 gas보다 많은 수수료를 챙길 수 있으므로, realm은 governance나 admin이 키퍼 role을 준 계정에만 수수료를 준다. 다른 계정의 claim은 수수료를 캠페인의 수수료 예치금에 남긴다. `Sweep`은 이를 가져갈 수 없고, `IsSolvent`는 이를 센다. `Close`가 생성자에게 환불한다.
- 고정·행운 링크는 한 번만 쓸 수 있다. realm은 자기 주소로 가는 선물을 거절한다.

### claim 페이지에서

- 페이지는 `#k=`에서 비밀값을 읽어 `sessionStorage`로 옮기고, 주소창과 그 탭의 history 항목에서 지운다(`history.replaceState`). 같은 탭에서 새로고침해도 동작하고, 탭을 닫으면 잊는다.
- 페이지가 실행되기 전에 브라우저가 fragment를 포함한 전체 URL을 전역 방문 기록에 이미 저장했을 수 있다(다른 기기로 동기화했을 수도 있다). 페이지는 그 사본을 지울 수 없다.
- `Referrer-Policy: no-referrer`로 claim URL이 외부 요청에 실리지 않게 한다(fragment는 어차피 전송되지 않는다).
- **Adena 모바일 연동.** 수령인이 Adena 앱에서 주소를 가져올 때, callback URL에는 claim 페이지만 들어가고 링크 비밀값은 절대 들어가지 않는다. 요청 id, 목적, fragment는 `localStorage`에서 30분 동안 기다리고, 답을 받았을 때, 그 링크의 선물을 받았을 때, 또는 만료 뒤 앱이 다시 시작될 때 지운다. 돌아온 `?response=`는 그 id와 맞을 때만 받고, 거기 담긴 주소는 수령인이 확인한 뒤에만 쓴다.

### 키퍼를 통한 claim

키퍼는 링크 비밀값을 갖지 않고 자금에 대한 권한도 없다. gas를 쓰기 전에 다음을 차례로 확인한다. 요청 형식(수령인의 bech32 checksum 포함), 전달 상태(키퍼 role, gas price, 잔고)와 실패 예산, 서명(로컬), PoW 챌린지, 캠페인(claim 수수료가 `COO_MIN_CLAIM_FEE` 이상인지, shared 캠페인이면 시간당 한도), 링크. 모든 claim을 simulate하고, 통과한 claim만 broadcast한다. [interfaces.ko.md](interfaces.ko.md)의 "claim 처리 순서"를 본다.

일반 링크는 **키퍼를 믿을 필요가 없다**. 키퍼가 멈췄거나, 토큰을 거절하거나, 이상하게 동작하면 수령인이 자기 지갑으로 claim한다.

### Shared QR

shared QR의 비밀값은 원래 공개이므로 누구나 유효한 서명을 만들 수 있다. 보호는 gatekeeper가 맡는다.

- realm은 캠페인의 **gatekeeper**가 제출하고 서명에 묶인 shared claim만 받는다. gatekeeper는 여전히 키퍼 role을 가지고 있어야 한다. 체인에 직접 제출해도 키퍼의 검사를 우회할 수 없다.
- 주소마다 한 번만 claim한다(`HasClaimed`).
- 키퍼는 다음을 요구한다. 상태 없는 일회용 **챌린지**(`COO_CHALLENGE_SECRET`로 만든 HMAC, 5분 만료, 클라이언트 IP에 묶을 수도 있음), 수령인 주소에 묶인 **proof-of-work**(기본 18비트), **IP별 한도**(기본 캠페인당 24시간에 3번, IPv6는 /64와 /48 단위로 셈), `dev` 체인이 아니면 필수인 **Cloudflare Turnstile**. Turnstile 토큰은 챌린지에 묶여 있어서(`cData`가 챌린지의 SHA-256), 푼 토큰 하나를 다른 claim에 쓸 수 없다.
- 봇 검사는 링크나 수령인을 조회하기 전에 한다. 그래서 위조하거나 재사용한 챌린지는 RPC 호출을 쓰지 않는다.
- **gatekeeper는 신뢰 대상이다.** 비밀값이 공개이므로 gatekeeper의 검사가 유일한 관문이다. realm은 실제 방문자와 gatekeeper가 지어낸 주소를 구별하지 못한다. 탈취됐거나 부정직한 gatekeeper 키는 자기가 가진 주소들로 선물을 보낼 수 있다(주소당 한 번, 아래 시간당 한도까지).
- **시간당 한도.** realm은 shared 캠페인 하나당 한 시간 구간에 claim을 `sharedClaimsPerHour`개(기본 300, 1..10,000, admin이나 governance가 `SetSharedClaimsPerHour`로 정함)까지만 받는다. 구간은 이전 구간이 끝난 뒤 첫 claim에서 시작한다. 넘으면 `Claim`은 `rate_limited`(`this shared link took its N claims of the hour; try again after <unix>`)로 실패하고, 키퍼도 이런 claim을 미리 `rate_limited`(HTTP 429)로 거절한다. 이 한도가 생성자가 대응하기 전까지 나쁜 gatekeeper가 내줄 수 있는 양을 제한한다.
- gatekeeper 키가 유출되거나, gatekeeper가 이상하게 동작하거나, 키퍼가 떠나면, 생성자가 캠페인을 멈추거나(`SetPaused`) 다른 키퍼로 옮기거나(`SetGatekeeper`) 종료한다.

## 링크와 캠페인 관리

| 작업 | 누가 | 보안상 효과 |
| ---- | ---- | ----------- |
| `RevokeLink` | 생성자 | 유출됐거나 잘못 만든 링크를 claim 전에 무효로 만든다. 카드를 지우고 deposit은 환불된다. 그 링크의 claim 수수료는 종료할 때 돌아온다. |
| shared QR 교체 | 생성자 | 트랜잭션 하나로 옛 QR을 철회하고 새 QR을 등록한다. |
| `SetPaused` | 생성자 | 생성자가 조사하는 동안 claim을 멈춘다. halt 중에도 된다. |
| `Extend` | 생성자 | 캠페인을 살려 둔다(예: 키퍼 장애나 halt 중). |
| `SetGatekeeper` | 생성자 | shared QR을 다른 키퍼로 옮긴다. |
| `Close` | **생성자만** | 받지 않은 선물과 지급되지 않은 claim 수수료를 언제든 생성자에게 환불한다. halt 중에도 된다. |
| `Purge` | **생성자만**, 종료 뒤 | 링크 데이터와 남은 카드를 지운다. storage deposit은 생성자가 받는다. |

- **다른 누구도 캠페인을 끝낼 수 없다.** 키퍼, admin, governance는 `Close`와 `Purge`에서 `unauthorized`를 받는다. 만료된 캠페인은 생성자가 종료하거나 연장할 때까지 생성자 몫으로 남는다.
- **admin 권한은 캠페인 자금에 닿지 않는다.** admin과 governance는 생성 권한, 수수료, claim 수수료, 카드 크기, shared QR 시간당 한도, 키퍼 목록, halt를 정하고, 수수료 수령 주소 지정과 `Sweep`은 admin만 한다. `Sweep`은 realm이 가진 것 중 열린 캠페인의 예치 합계(선물과 지급되지 않은 claim 수수료)를 **넘는** 몫만 옮길 수 있다. 새 claim 수수료는 그 뒤에 만든 캠페인에만 적용되고, `CreateCampaign`은 생성자가 읽은 뒤 바뀐 수수료를 거부한다.
- **halt는 모든 출구를 열어 둔다.** claim, 링크 등록, top-up, 생성을 멈추지만 Close, Purge, RevokeLink, Extend, SetPaused, SetGatekeeper, Sweep은 계속 동작한다.
- **주소는 소문자만 받는다.** realm은 주소를 문자열로 비교하고 대문자 bech32를 거절한다. 그래서 한 계정이 두 가지 표기로 나타날 수 없다.
- deposit을 받지 않는 호출은 첨부한 coin을 읽지 않으므로 체인이 그 트랜잭션을 거절한다. deposit은 정확히 맞아야 하고 직접 MsgCall이어야 한다(아니면 `payment`).

### 플랫폼 권한

access realm(`r/<ns>/coo/access`)은 플랫폼 권한을 갖는다. admin이 최상위 권한이고, 나머지는 모두 role로 권한을 받는다. role마다 부여·회수할 수 있는 주체는 admin과 그 role의 grantor role 멤버이고, 배포할 때 정해진다. `governance` role(3)은 admin이 지정한 운영자들이다.

| 작업 | Admin | Governance |
| --- | --- | --- |
| Coo 설정: 생성자 allowlist, 수수료, claim 수수료, 카드 크기, shared QR 시간당 한도, halt, 키퍼 URL 목록 | 가능 | 가능 |
| `SetFeeCollector`, `Sweep` (자금 이동) | 가능 | 불가 |
| admin 자리 이전 (`ProposeAdmin`) | 가능 | 불가 |
| governance role 부여·회수 | 가능 | 불가 (멤버는 스스로 물러나기만 가능: `RenounceRole`) |
| treasury manager role 부여·회수 | 가능 | 불가 |
| 키퍼 role 부여·회수 (grantor가 governance) | 가능 | 가능 |
| role 생성, 이름 변경 | 가능 | 불가 |

- **admin 자리는 `ownable.Ownable`에 담긴다**(`gno.land/p/nt/ownable/v0`). Ownable의 `TransferOwnership`은 노출하지 않는다. 한 번에 자리를 옮기고 유효한 주소면 무엇이든 받기 때문에, 오타나 대문자 표기 하나로 자리를 영영 잃을 수 있다. 자리는 두 단계로만 옮긴다(`ProposeAdmin` 다음에 후보가 서명한 `AcceptAdmin`). `DropOwnership`도 노출하지 않는다. admin이 없으면 admin만 줄 수 있는 role을 아무도 줄 수 없기 때문이다.
- **governance는 admin이 부여하는 role이다.** governance role의 grantor는 admin뿐이고, 어떤 role도 자기 자신의 grantor가 될 수 없다. 그래서 governance 멤버는 governance 멤버를 늘릴 수 없다. role의 grantor는 배포할 때 한 번 정해지고(realm은 `SetRoleGrantor`를 노출하지 않는다), 나중에 governance를 treasury manager role의 grantor로 바꿀 수도 없다.
- **governance 키가 유출돼도 장악하거나 돈을 가져갈 수 없다.** admin 자리를 옮기거나, governance 멤버를 늘리거나, treasury manager role을 주거나, 자금 행선지를 바꿀 수 없다. 할 수 있는 최악은 설정 변경, halt, 키퍼 부여·회수이고, admin이 `RevokeRole(3, 키)` 뒤에 모두 되돌릴 수 있다. 멤버 스스로 `RenounceRole`로 물러날 수도 있다.
- **admin 키 유출은 여전히 전부를 잃는다.** admin은 스스로 treasury manager role을 받아 treasury를 인출할 수 있다. admin은 multisig나 governance realm에 둔다. `ProposeAdmin(realm)` 다음에 그 realm에서 `AcceptAdmin()`을 호출해 자리를 넘긴다.
- **모든 변경은 이벤트를 남긴다**(`AdminProposed`, `AdminTransferred`, `RoleAdded`, `RoleGranted`, `RoleRevoked`). 모니터링에서 이 이벤트마다 알림을 걸 수 있다.

### 생성자 로그인

관리 페이지와 인쇄 페이지는 캠페인 생성자에게만 열린다. 지갑이 로그인 메시지(무료, 아무것도 보내지 않음)에 서명해야 하고, 로그인은 24시간 유지된다. 같은 브라우저에서 캠페인을 만들면 로그인한 것으로 본다.

- 이것은 입구일 뿐 접근 제어가 아니다. 캠페인은 체인에 공개되어 있고, 모든 변경은 여전히 realm이 서명자로 권한을 확인하는 트랜잭션이다.
- 저장하는 것은 결과(계정, 네트워크, 만료)뿐이고 서명은 저장하지 않는다. 계정을 바꾸거나 연결을 끊으면 세션이 끝난다.
- 로그인 메시지는 링크 키 메시지와 일부러 다르게 만들었고, 어떤 선물 링크도 열지 않는다고 적혀 있다. 링크 키 메시지에 대한 서명은 master 키이기 때문이다.

## 웹 보안 강화

- **Content-Security-Policy**(`_headers`에 빌드됨): 스크립트는 사이트에서만, 인라인 스크립트와 인라인 스타일은 없음. 요청은 사이트, 설정한 RPC와 키퍼, 읽기 전용 토큰 로고 목록으로만. 프레임 삽입, `<base>`, form, plugin은 없음. claim 화면(`/c/*`)은 Cloudflare Turnstile의 스크립트, iframe, 위젯이 쓰는 인라인 스타일을 더 허용하는 별도 정책을 받는다(앱 자체는 스타일을 DOM으로 지정하므로 정책에 막히지 않는다). 앱은 claim 화면으로 들어가거나 나올 때 페이지 전체를 다시 불러오므로, `localStorage`에서 링크 secret을 읽는 생성·관리·인쇄 화면은 claim 정책이나 claim 화면이 불러온 스크립트와 함께 돌지 않는다.
- **페이지 안의 Turnstile.** 키퍼가 Turnstile site key를 알려 주는 shared claim 화면에서는 Cloudflare 스크립트가 사이트 origin 안에서 돌고, 그 origin의 저장소(같은 브라우저를 쓰는 생성자의 링크 캐시 포함)를 읽을 수 있다. 이 스크립트는 그 화면에서만, 필요할 때만 불러온다. shared QR도 받는 생성자는 생성자용 브라우저 프로필을 따로 두면 된다.
- **키퍼 문구.** 키퍼 오류는 알려진 코드면 앱의 문구로, 아니면 일반 문구로 보여 준다. 키퍼가 보낸 문구는 `chain_error`와 `unavailable`일 때만 한 줄로, 제어·양방향 문자를 지우고 160자까지만 보여 주므로, 키퍼가 앱의 목소리로 임의의 지시를 띄울 수 없다.
- **gas 가격 한도.** `VITE_MAX_GAS_PRICE`(1000 gas당 ugnot)를 정하면, 체인 gas 가격이 그보다 높은 동안 앱은 지갑 트랜잭션을 보내지 않는다. 오동작하는 RPC 노드가 모르는 사이에 부풀린 수수료를 내게 할 수 없다. 이 값 없는 배포용 빌드는 경고한다.
- **헤더**: `X-Frame-Options: DENY`(앱이 링크 키 서명을 요청하므로 절대 프레임에 넣으면 안 된다), `nosniff`, `no-referrer`, HSTS(운영자가 `COO_HSTS_INCLUDE_SUBDOMAINS=true`로 정했을 때만 `includeSubDomains`. 도메인의 모든 서브도메인에 걸리므로 도메인 주인만 정할 수 있다), 제한적인 `Permissions-Policy`.
- 운영 빌드에는 source map이 없고, `COO_CSP=off`를 거부한다(배포용 빌드에는 항상 정책이 있다. 디버깅에는 `report-only`를 쓴다). dev 지갑은 `VITE_DEV_WALLET=true`가 아니면 빠지고, 빌드는 `dev`가 아닌 체인에서 이 값을 거부한다.
- 빌드는 체인, RPC, 키퍼 설정을 명시하지 않으면 실행되지 않는다. 앱은 체인이 알려 주는 realm 주소가 `VITE_REALM`에서 유도한 주소(GRC20 `Approve`의 spender)와 다르면 생성이나 top-up을 거부한다.

## 키퍼 보안 강화

- 비밀값(`COO_KEEPER_MNEMONIC`, `COO_CHALLENGE_SECRET`, `COO_TURNSTILE_SECRET`, `COO_ALERT_WEBHOOK_URL`)은 키퍼만 읽을 수 있는 파일에서 환경변수로 넘긴다. 명령줄이나 저장소에는 절대 두지 않는다.
- `dev` 체인이 아니면 키퍼는 다음 경우에 시작을 거부한다. 공개된 dev 니모닉, 32바이트보다 짧은 챌린지 secret, Turnstile 없는 shared QR, 확인할 사이트 hostname이 없는 Turnstile, `COO_TRUSTED_PROXIES` 없이 외부에서 접근 가능한 프록시 신뢰 설정, `COO_DATA_DIR` 없는 shared QR. `COO_CHAIN_ID`를 직접 설정하지 않은 키는 어느 체인에서든 거부하고, realm이 chain id를 확인해 줄 때까지 아무것도 받지 않는다.
- 운영에서는 HTTPS 리버스 프록시 뒤에서 `127.0.0.1`에 bind한다. 클라이언트 IP는 신뢰하는 프록시에서만 가져온다.
- 오류와 로그의 URL은 scheme과 host만 남긴다. RPC, 인덱서, webhook URL에 토큰이 들어 있는 경우가 많기 때문이다.
- rate limit, 스트림 한도, 잔고 게이트, 체인 실패 예산이 클라이언트 하나가 키퍼에게 쓰게 할 수 있는 비용을 제한한다. [operations.ko.md](operations.ko.md)를 본다.

## 알려진 한계

- **링크는 무기명 토큰이다.** 링크를 먼저 연 사람이 선물을 가져간다. 전달 전에 가로챈 것은 Coo가 감지할 수 없다.
- **약한 PIN.** 6자리 PIN은 링크를 가진 공격자를 늦출 뿐 막지 못한다.
- **서명 하나, 여러 링크.** 유출된 v2나 v3 서명은 그 캠페인의 링크를, 유출된 v1 서명은 그 계정의 모든 v1 링크를 노출한다. Coo 링크 키 메시지에는 다른 사이트에서 절대 서명하지 않는다.
- **평문 캐시.** claim되지 않은 비밀값이 생성자의 `localStorage`와 내보낸 파일에 남는다.
- **브라우저 방문 기록.** claim URL이 수령인의 동기화된 방문 기록에 남을 수 있다.
- **봉인 금액의 합은 체인에서 검증하지 않는다.** realm은 봉인된 금액의 합이 pot과 맞는지 확인할 수 없다. 생성자가 pot보다 많이 봉인하면 나중 수령인은 `min(amount, remaining pot)`을 받는다(이벤트의 `shortfall`). 웹은 항상 pot을 정확히 나눈다.
- **토큰 발행자.** realm의 잔고를 옮길 수 있는 GRC20 발행자는 토큰 캠페인을 부족하게 만들 수 있다. 그러면 Close는 realm이 실제로 가진 만큼을 먼저 온 순서대로 환불한다.
- **GRC20을 통한 키퍼 잔고 유출.** 토큰을 처음 받는 보유자는 키퍼에게 약 2KB 잔고 칸의 deposit(약 0.17 GNOT)을 물리고, 수령인은 이를 돌려받을 수 있다. 운영자는 귀한 토큰만 전달해야 한다(`COO_ASSET_ALLOWLIST`).
- **gatekeeper 신뢰.** shared QR의 안전은 gatekeeper에 달려 있다. 탈취됐거나 부정직한 gatekeeper는 생성자가 캠페인을 멈추거나 옮길 때까지, 한 시간에 `sharedClaimsPerHour`개까지 자기가 가진 주소들로 선물을 보낼 수 있다.
- **Restricted denom.** ugnot이 restricted인 체인에서는 storage 환불이 보류된다. claim 서명자는 카드 환불을, 생성자의 Purge는 아무것도 돌려받지 못한다. 그때 키퍼는 claim 수수료만 받는다.

## 체크리스트

**생성자**

- 링크 키 메시지는 메시지에 적힌 사이트에서만 서명한다.
- 값비싼 선물에는 PIN을 쓰고, PIN은 다른 경로로 보낸다.
- CSV 내보내기 파일은 비공개로 두고 다 쓰면 지운다. 유출이 의심되는 링크는 철회한다.
- 끝난 캠페인은 종료한다. 받지 않은 선물과 지급되지 않은 claim 수수료는 종료할 때만 환불된다.
- shared QR의 claim을 지켜보고, 이상하면 멈추고(`SetPaused`) 다른 키퍼로 옮긴다(`SetGatekeeper`).

**수령인**

- 빨리 claim한다. 다른 사람이 본 링크는 먼저 가져갈 수 있다.
- 공용 기기에서는 시크릿 창에서 claim한다.

**운영자**

- `VITE_SITE_ORIGIN`을 정식 도메인으로 설정한다.
- 키퍼는 `COO_DATA_DIR`, Turnstile, 신뢰하는 프록시, 키퍼만 읽을 수 있는 비밀값과 함께 실행한다([operations.ko.md](operations.ko.md)).
- `COO_ASSET_ALLOWLIST`로 전달할 토큰을 제한하고, `COO_MIN_BALANCE` 알림을 지켜본다.
- 키퍼 계정에 키퍼 role을 유지한다. role이 없으면 그 claim은 수수료를 받지 못하고 shared QR의 gatekeeper도 될 수 없으므로, 키퍼는 role이 돌아올 때까지 claim을 전달하지 않고 알린다.
- `treasury_manager`는 admin이 아닌 다른 키에 부여하고, admin 키를 지킨다.
