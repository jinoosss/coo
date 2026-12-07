# 서비스 개요

[English](overview.md) | **한국어**

Coo는 gno.land의 **링크 선물** 서비스다. 생성자가 GNOT이나 GRC20 토큰을 Coo realm에 예치하고, 선물을 링크(또는 공유 QR 코드 하나)로 나눠 준다. 링크를 연 사람이 선물을 받는다. 지갑 잔고도 gas도 필요 없다. 아무도 받지 않은 선물은 생성자에게 돌아간다.

이 문서는 Coo가 무엇을 제공하고 어떻게 쓰는지 설명한다. 구조는 [architecture.ko.md](architecture.ko.md), 링크 보호 방식은 [security.ko.md](security.ko.md), 정확한 형식과 호출, 설정은 [interfaces.ko.md](interfaces.ko.md)를 본다.

## 사용자

| 역할 | 하는 일 |
| ---- | ------- |
| **생성자** | 지갑(Adena)을 연결하고, 예치금과 함께 캠페인을 만들고, 링크를 생성해 등록하고, 나눠 준 뒤, 나중에 캠페인을 종료해 환불받는다. |
| **수령인** | 아무 기기에서 링크를 열고, `g1…` 주소를 입력하거나(Adena에서 채울 수도 있다) claim한다. 지갑도 잔고도 gas도 필요 없다. |
| **키퍼** | 수령인 대신 claim을 제출하고 gas를 내는 서버다. 계정이 키퍼 role을 가진 동안, 제출한 claim마다 realm이 캠페인의 claim 수수료를 준다. 1회용 링크의 claim은 링크의 메시지 카드를 지우고, 그 storage deposit도 키퍼에게 환불된다. shared QR 캠페인의 gatekeeper 역할도 하고, 대시보드에 실시간 이벤트를 보낸다. |
| **Admin / governance** | access realm을 가진다. 생성 권한, 서비스 수수료, claim 수수료, 카드 크기, shared QR 시간당 한도, 키퍼 목록, 비상 정지를 정한다. admin이 최상위 권한이고, governance는 admin이 지정한 운영자 role이라서 자금이나 admin 자리를 옮길 수 없다. 둘 다 캠페인 자금에는 절대 손대지 않는다. |
| **Treasury manager** | admin이 부여하는 role이다. 모은 서비스 수수료를 treasury realm에서 인출한다. |

## 선물이 전달되는 과정

1. **생성**: 생성자가 모드, 자산, 선물 수, pot, 마감을 정하고 트랜잭션 하나로 pot, 서비스 수수료, 선물당 claim 수수료를 예치한다(`CreateCampaign`). GRC20 토큰이면 `Approve`와 `CreateCampaign`을 같은 트랜잭션에 넣는다.
2. **링크 생성**: 지갑이 메시지 하나에 서명한다(트랜잭션이 아니고 무료다). 캠페인의 모든 링크 비밀값(과 PIN)을 그 서명에서 유도한다. 체인에는 링크마다 공개키만 등록하고(`AddLinks`), 암호화한 메시지 카드를 함께 올린다.
3. **나눠 주기**: 생성자가 링크를 복사하거나, CSV로 내보내거나(PIN은 별도 파일), QR 카드를 인쇄한다.
4. **claim**: 수령인이 `https://<site>/c/<id>#k=<secret>`을 연다. 브라우저가 링크 키로 claim에 서명해 키퍼에게 보내고, 키퍼가 체인에 제출한다. 수령인이 자기 지갑으로 직접 claim할 수도 있다.
5. **종료**: 생성자는 언제든 캠페인을 종료할 수 있다. 받지 않은 선물과 지급되지 않은 claim 수수료는 생성자에게 환불된다. 웹은 그 직후 캠페인의 링크 데이터를 지우고(`Purge`), 남은 storage deposit이 생성자에게 돌아간다.

## 기능

### 캠페인 모드

| 모드(웹) | 체인 | 링크 | 링크당 금액 |
| -------- | ---- | ---- | ----------- |
| **Same gift**(고정) | `fixed` | 1인 1링크 | `pot / maxClaims`, 모두 같음 |
| **Lucky gifts**(행운) | `sealed` | 1인 1링크 | pot을 무작위로 나눔(브라우저 암호 난수), claim 전까지 **봉인** |
| **Gifts by amount**(금액별) | `sealed` + `tiers` 옵션 | 1인 1링크 | 생성자가 정한 금액(예: 10 × 1, 5 × 2, 1 × 7), 행운 선물처럼 봉인 |
| **Shared QR** | `shared` | 여러 사람이 쓰는 공개 QR 하나 | `pot / maxClaims`, 주소마다 한 번 |

- **봉인된 금액**: 행운·금액별 캠페인에서는 claim 전까지 링크 금액을 링크 소유자와 생성자만 안다. 다른 사람은 어느 링크에 큰 선물이 들었는지 알 수 없다. 금액은 claim할 때 공개되고 체인의 커밋과 대조된다.
- **Shared QR**: 키퍼가 gatekeeper가 되어 proof-of-work, IP별 한도, Cloudflare Turnstile(dev 체인이 아니면 필수)로 봇을 막는다. realm은 그 gatekeeper가 낸 shared claim만 받으므로, 체인에 직접 제출해 이 검사를 우회할 수 없다. realm은 shared 캠페인 하나당 한 시간에 `sharedClaimsPerHour`개(기본 300)까지만 claim을 받는다. 그래서 탈취됐거나 부정직한 gatekeeper가 생성자가 캠페인을 멈추거나 옮기기 전까지 내줄 수 있는 양이 제한된다.

### 자산

- GNOT(`ugnot`).
- `grc20reg`에 등록된 GRC20 토큰(자산 키 `<token realm path>.<SYMBOL>`). 키퍼는 대신 전달할 토큰을 제한할 수 있다. 그 밖의 토큰을 받는 수령인은 자기 지갑으로 claim하고, 웹이 처음부터 그렇게 안내한다.

### 링크와 키

- **결정적 링크**: 캠페인의 모든 링크를 지갑 서명 하나에서 유도한다. 그래서 브라우저를 잃어도 같은 지갑으로 다시 서명하면 모든 링크와 PIN을 복구할 수 있다.
- **캠페인별 키**: 새 캠페인마다 무작위 키 nonce가 따로 붙는다. 그래서 서명 하나는 캠페인 하나만 연다.
- **PIN 링크**: 링크와 6자리 PIN을 따로 전달한다. 그래서 링크만 유출돼서는 바로 claim할 수 없다.
- **메시지 카드**: 링크마다 생성자의 메시지가 들어 있다. 그 링크 소유자용으로 암호화하고 고정 크기로 채운다. 그래서 체인은 내용도 길이도 알 수 없다. 1회용 링크의 claim은 카드를 지우고, 카드의 storage deposit을 claim을 제출한 쪽에 환불한다. shared QR의 카드 하나는 생성자가 종료한 캠페인을 Purge할 때까지 남고, 링크를 철회하면 그 카드가 지워진다.
- **CSV와 인쇄**: 링크를 CSV로 내보낸다(PIN은 별도 CSV). 인쇄 페이지는 QR 카드를 배치하거나, shared QR이면 포스터 한 장을 만든다.

### 캠페인 관리

| 작업 | 호출 | 비고 |
| ---- | ---- | ---- |
| 링크 철회 | `RevokeLink` | 링크가 더는 동작하지 않고, 카드 deposit은 생성자에게 돌아간다. |
| 선물 추가 | `TopUp` | 선물 수와 pot을 늘린다(추가한 선물마다 claim 수수료 하나를 함께 낸다). |
| 연장 | `Extend` | 마감을 옮긴다. 만료됐지만 종료하지 않은 캠페인도 되살린다. |
| 일시정지 / 재개 | `SetPaused` | |
| shared QR 교체 | `RevokeLink` + `AddLinks` | 트랜잭션 하나. |
| gatekeeper 변경 | `SetGatekeeper` | shared QR만. 새 gatekeeper는 키퍼 role을 가져야 한다. |
| 종료 | `Close` | 생성자만, 언제든. 받지 않은 선물과 지급되지 않은 claim 수수료를 환불한다. |
| 데이터 삭제 | `Purge` | 생성자만, 종료 뒤. 남은 storage deposit을 환불한다. 웹은 `Close`와 함께 보낸다. |

만료된 캠페인은 자동으로 종료되지 않는다. 남은 선물은 생성자가 종료하거나 연장할 때까지 생성자 몫으로 realm에 남는다. 키퍼도 admin도 캠페인을 종료할 수 없다.

### 대시보드

- 진행 상황과 누적 claim 차트를 보여 주는 공개 캠페인 페이지(수령인 주소는 보이지 않는다).
- 생성자 관리 페이지: claim 실시간 토스트와 브라우저 알림, 링크 생성과 복구, CSV 내보내기, QR, 철회, 일시정지, 연장, 선물 추가, 종료.
- 홈 화면의 "내 캠페인"과 남은 할 일.
- UI 언어: 영어, 한국어, 일본어, 중국어, 스페인어.

### claim 페이지

- 지갑 없는 휴대폰에서도 동작한다. 주소를 입력하거나 Adena(확장 프로그램, 인앱 브라우저, Adena 모바일 앱)에서 채운다.
- claim 전에 봉인된 금액(행운 선물)과 생성자의 메시지를 보여 준다.
- 키퍼를 쓸 수 없거나 키퍼가 그 캠페인을 처리하지 않으면, 수령인 자기 지갑으로 직접 claim(self-claim)하게 한다. 이때는 수령인이 gas를 내고 카드의 storage 환불을 받으며, claim 수수료는 지급되지 않는다. 그 수수료는 캠페인에 남았다가 종료할 때 생성자에게 돌아간다.
- 시간당 한도에 이른 shared QR은 방문자에게 다시 열리는 시각과 함께 나중에 다시 시도하라고 안내한다.

### 관리

- **생성**: 기본으로 누구나 만들 수 있다. admin은 allowlist로 제한할 수 있다(`SetOpenCreation(false)`, `AddCreator`).
- **서비스 수수료**: 캠페인 수수료와 선물당 수수료(둘 다 기본 `0`). 생성과 top-up 때 ugnot으로 내고, Coo treasury로 간다.
- **claim 수수료**: `SetClaimFee`(기본 50,000 ugnot = 0.05 GNOT, 0..1,000,000)가 새 캠페인이 claim마다 그 claim을 제출한 키퍼에게 주는 금액을 정한다. 생성자가 선물마다 예치하고, 캠페인은 만들 때의 수수료를 끝까지 쓴다.
- **카드 크기**: `SetCardLength`(기본 400자)가 새 캠페인의 메시지 카드 크기를 정한다. 그에 따라 생성자가 내는 링크당 storage deposit과, 1회용 claim이 제출한 쪽에 돌려주는 카드 환불이 정해진다.
- **shared QR 시간당 한도**: `SetSharedClaimsPerHour`(기본 300, 1..10,000)가 shared 캠페인 하나가 한 시간에 받는 claim 수를 제한한다.
- **비상 정지**: `SetHalted(true)`는 claim, 링크 등록, top-up, 생성을 멈춘다. Close, Purge, RevokeLink, Extend, SetPaused, SetGatekeeper, Sweep은 계속 동작하므로 생성자는 언제든 자금을 돌려받을 수 있다.
- **키퍼**: admin이 키퍼 role을 부여하고 realm에 키퍼 URL을 등록한다.

### 운영

- **gas 대납**: 키퍼는 동시에 들어온 claim을 묶어(기본 tx당 최대 2개, 하나씩 보낼 때보다 claim당 gas 약 35% 적음) 보낸다.
- **전달 상태**: 키퍼 계정에 키퍼 role이 없거나 체인 gas price가 상한보다 높은 동안 키퍼는 전달을 멈추고, 그 상태를 `GET /v1/status`로 알려 준다.
- **잔고 감시**: 키퍼 잔고가 부족하면 claim을 거절하고(503) webhook으로 알린다. 수령인은 여전히 직접 claim할 수 있다.
- **실패 예산**: claim이 체인에서 계속 실패하는 캠페인이나 생성자는 잠시 멈춘다. 한꺼번에 많은 claim이 실패하면 실패 차단기가 모든 전달을 멈춘다.
- **이벤트 인덱서와 SSE**: 키퍼가 realm 이벤트를 인덱싱하고(RPC 블록 또는 tx-indexer에서) 대시보드로 스트리밍한다.

## 비용

측정한 체인(gnodev)에서 storage는 byte당 100 ugnot이고, 데이터를 지운 쪽에 환불된다.

| 항목 | 비용 |
| ---- | ---- |
| 링크 등록(기본 400자 카드) | storage deposit 약 830 bytes ≈ **0.08 GNOT**(웹의 추정치: 카드 + 약 430 bytes), 생성자가 냄. 1회용 claim이 카드 몫을 제출한 쪽에 환불하고, 나머지는 생성자가 Purge할 때 돌아옴 |
| tx 하나로 링크 50개 등록 | 약 88M gas(이전 852자 카드로 측정) |
| claim 수수료 | 선물당 `claimFee`(기본 **0.05 GNOT**). 생성자가 예치하고, claim을 제출한 키퍼에게 지급된다. 지급되지 않은 수수료는 종료할 때 환불된다 |
| claim 하나(GNOT, 1회용 링크), 키퍼 손익 | 약 27M gas. 키퍼는 시뮬레이션 사용량 + 20% + 500k gas를 요청하고 그 전부를 낸다. `COO_GAS_FEE=auto`, 1,000 gas당 1 ugnot에서 약 40,000 ugnot. 수입은 claim 수수료(기본 **50,000 ugnot**)와 카드의 storage 환불(400자 카드면 약 **37,500 ugnot**) |
| shared claim 하나, 키퍼 손익 | 카드 환불이 없고, 키퍼가 claimant 항목의 storage deposit을 낸다. 기본 수수료면 남는 것이 거의 없다 |
| claim 하나(GRC20, 처음 받는 보유자) | 키퍼가 토큰 realm에 생기는 수령인의 약 2KB 잔고 칸 값 약 0.17 GNOT를 더 낸다. 기본 claim 수수료보다 크다 |
| 서비스 수수료 | `campaignFee + maxClaims × linkFee`(ugnot), admin이 정함, 기본 `0` |

- claim gas는 로컬 gnodev에서 측정했다(`-simulate only`, 400자 카드, ugnot 고정 링크, role을 가진 키퍼). 링크 1개 캠페인 26.0M gas, 500개 26.6M, 2,101개 27.0M(claim이 카드를 남기던 때 측정)이고, 카드를 지우는 1회용 claim은 약 27M이다. 카드 환불은 gnodev에서 400자 카드로 측정했다.
- 생성자의 비용은 선물, 서비스 수수료, 키퍼가 제출한 claim의 claim 수수료(지급되지 않은 수수료는 종료할 때 돌아온다), 링크와 카드의 storage deposit이다(1회용 claim은 카드의 deposit을 제출한 쪽에 환불한다. 나머지는 종료한 캠페인을 생성자가 Purge할 때 돌아오고, 웹은 종료 직후 Purge한다).
- 키퍼의 수입은 제출한 claim마다 받는 claim 수수료(계정이 키퍼 role을 가진 동안만 받는다)와 1회용 claim마다 받는 카드 환불이다. [operations.ko.md](operations.ko.md)의 "수지"를 본다.
- storage 환불을 보류하는 체인(ugnot이 restricted denom인 체인)에서는 claim 서명자도 생성자의 Purge도 deposit을 돌려받지 못한다. 그때 키퍼는 claim 수수료만 받는다.
- 카드를 줄이면(`SetCardLength`) 생성자의 링크당 storage deposit과 1회용 claim의 카드 환불이 함께 줄어든다.

gas와 storage 측정값은 [interfaces.ko.md](interfaces.ko.md)("저장 구조와 비용", "묶음 전송")에 있다.
