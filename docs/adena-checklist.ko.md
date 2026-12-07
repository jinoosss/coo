# Adena 수동 테스트 체크리스트

[English](adena-checklist.md) | **한국어**

자동 테스트(`make e2e`, vitest)는 dev 지갑(니모닉 서명)으로 돈다. Adena 확장 프로그램은 자동화할 수 없어서 출시 전에 사람이 아래 항목을 직접 확인한다. 각 항목에 결과(OK / 실패 + 메모)를 적는다.

## 준비

- [ ] Chrome에 Adena 최신 버전을 설치하고 테스트 계정을 만든다. 메인 계정은 쓰지 않는다.
- [ ] 로컬이면 `make chain`, `make bootstrap`, `make keeper`, `make web`을 띄운다. Adena 계정 주소로 GNOT을 보낸다.
  - 보내는 법: `gnokey maketx send -send 100000000ugnot -to <adena 주소> … alice`
- [ ] 로컬에서 Adena 계정이 캠페인을 만들 수 있게 한다. 둘 중 하나를 고른다.
  - Adena 주소를 creator allowlist에 추가한다(`AddCreator`).
  - `SetOpenCreation true`로 누구나 만들 수 있게 한다.
- [ ] 테스트넷이면 `VITE_CHAIN_ID`와 `VITE_RPC_URL`을 그 체인으로 맞춘 웹을 쓴다.

## 연결

- [ ] `Connect wallet` → `Adena`를 누르면 연결 승인 팝업이 뜨고, 승인하면 주소가 표시된다.
- [ ] Adena의 네트워크가 다르면 네트워크 전환 요청이 뜬다. 커스텀 네트워크라면 추가 요청이 먼저 뜬다.
- [ ] 새로고침해도 다시 연결된다.
- [ ] Adena에서 다른 계정으로 바꾸면 상단 지갑 주소가 새로고침 없이 바뀐다. 네트워크를 바꿔도 앱이 따라간다(다른 체인이면 서명 직전에 "Adena is on …" 오류가 난다).
- [ ] 연결 팝업을 거절하면 앱에 오류 메시지가 보이고, 앱이 멈추지 않는다.

## 생성 (트랜잭션 서명)

- [ ] **GNOT · Same gift** 캠페인을 만든다.
  - Adena 팝업의 send 금액이 화면의 "You deposit"과 같은지 확인한다.
  - 팝업의 수수료가 1 GNOT 고정이 아니라 gas price × gasWanted × 1.2 정도인지 확인한다(gnodev 기준 50M gas면 약 0.06 GNOT).
  - 승인하면 그 캠페인의 관리 화면(`/campaigns/<id>/manage`)으로 이동하고, sign-in 없이 바로 열리는지 확인한다(생성 tx 서명이 sign-in을 대신한다).
- [ ] **GRC20 · Lucky gifts** 캠페인을 만든다.
  - 팝업 하나에 메시지 두 개(`Approve`, `CreateCampaign`)가 보이는지 확인한다.
  - 승인 후 토큰 잔고가 pot만큼 줄었는지 확인한다.
  - 테스트 토큰은 dev 체인 기준 `gno.land/r/demo/defi/foo20.FOO`이고, 먼저 `Faucet`을 호출해 받는다.
- [ ] **Shared QR** 캠페인을 만든다. 안내 문구에 keeper 주소와 시간당 claim 한도가 표시되는지, 큰 캠페인(예: 선물 1,000개)도 `CreateCampaign` 팝업 하나로 끝나는지 확인한다.
- [ ] 예치 요약에 선물당 claim 수수료와 그 합계가 표시되고, Adena의 보내는 금액에 포함되는지 확인한다.
- [ ] PIN 옵션을 켜고 캠페인을 만든다.
- [ ] 팝업에서 거절하면 "Request rejected in Adena." 메시지가 뜨고 상태가 바뀌지 않는다.

## 생성자 sign-in

- [ ] 다른 탭이나 새로고침 후 관리 화면을 열면 "Confirm it's you" 서명 요청(트랜잭션 아님, 수수료 없음)이 뜨고, 서명하면 관리 화면이 열린다.
- [ ] 생성자가 아닌 계정으로 관리 화면(`/manage`)과 인쇄 화면(`/print`)을 열면 둘 다 막히고 공개 화면으로 가는 링크만 보인다.
- [ ] sign-in 뒤 Adena에서 다른 계정으로 바꾸면 세션이 끝나고 관리 화면이 다시 막힌다.
- [ ] 공개 화면(`/campaigns/<id>`)에는 수령인 주소가 보이지 않고, 생성자 계정에게만 관리 화면 링크가 보인다.

## 링크 키 (SignArbitrary)

- [ ] `Generate & register`를 처음 누르면 **서명 요청**(트랜잭션 아님) 팝업이 뜬다.
  - 새로 만든 캠페인이면 메시지 첫 줄이 `Coo link keys v2`이고, `campaign:`이 그 캠페인 번호, `nonce:`가 32자 hex인지 확인한다. (`k2` 옵션이 없는 예전 캠페인은 `Coo link keys v1`.)
  - `site:`가 지금 연 웹 주소와 같고, chain/realm/account가 맞는지 확인한다.
  - "Sign only on …" 경고 문구가 보이는지 확인한다.
- [ ] 서명하면 링크가 생성되고, 이어서 `AddLinks` 트랜잭션 팝업이 뜬다.
- [ ] **결정성 확인**:
  - 시크릿 창이나 다른 브라우저 프로필에서 같은 Adena 계정으로 대시보드를 연다.
  - `Recover links from wallet`을 누르고 서명한다.
  - 원래 창과 **같은 링크 URL과 PIN**이 복구되는지 비교한다.
  - 다르게 나오면 출시를 막아야 하는 문제다. Adena 서명이 결정적이지 않다는 뜻이다.
- [ ] 같은 탭, 같은 캠페인에서 두 번째 생성부터는 서명 팝업 없이 진행된다(세션 캐시). 다른 캠페인은 서명을 한 번 더 요청한다(v2).
- [ ] 생성자 계정으로 관리 화면을 연 뒤 Adena에서 다른 계정으로 바꾼다. 관리 화면이 막히고 생성자 지갑으로 다시 sign-in하라는 화면이 보인다. 바꾸는 도중에 누른 `Generate & register`는 서명을 받지 않거나, 받은 서명을 생성자 서명으로 확인하지 못해 링크를 만들지 않는다.
- [ ] 브라우저에 다른 계정 키로 만든 미등록 링크가 남아 있으면(예전 버전에서 계정을 바꿔 생성한 경우), `Register them now`가 그 링크를 등록하지 않고 버린 뒤 그 사실을 알려 준다.
- [ ] Ledger 계정을 쓸 수 있으면 같은 결정성 확인을 반복한다.

## 대시보드 작업

- [ ] Pause/Resume, Extend, Add gifts(GNOT과 GRC20 모두)가 각각 팝업 한 번으로 끝나는지 확인한다. GRC20 Add gifts는 Approve와 TopUp 두 메시지다.
- [ ] Revoke를 누르면 해당 링크가 `revoked`로 바뀐다. 그 링크를 열면 "This link was cancelled"가 보인다.
- [ ] Shared QR의 `Replace QR`을 누르면 팝업 하나에 RevokeLink와 AddLinks가 들어 있다. 실행 후 옛 QR은 cancelled로 보인다.
- [ ] Close & refund를 누르면 팝업 하나(대형 캠페인은 몇 개)에 `Close`와 `Purge` 메시지가 함께 들어 있다. 팝업의 gasWanted가 예전 고정값(40M + 250M × 페이지)이 아니라 캠페인 크기에 맞는 값인지 확인한다(10링크 캠페인은 약 30M). 승인하면 남은 선물, 지급되지 않은 claim 수수료, storage deposit 반환이 Adena 잔고에 반영된다.
- [ ] 만료된 캠페인을 생성자가 아닌 Adena 계정으로 공개 화면에서 연다. 종료 버튼이 없고 "생성자가 닫아야 한다"는 안내만 보인다. 생성자 계정으로 관리 화면에서 Close & refund를 누른다.
- [ ] Close & refund 도중 팝업을 거절하거나 tx가 실패하면, 다시 열었을 때 `Reclaim storage deposit`으로 남은 Purge를 이어서 할 수 있다.

## 받는 쪽

- [ ] 모바일(실제 폰)에서 링크를 열고, 지갑 없이 주소만 입력해 claim한다.
- [ ] Adena 모바일 인앱 브라우저에서 `fill it from` → Adena 연결로 주소가 채워진다.
- [ ] 폰 브라우저(Adena 앱 설치)에서 `Get my address from Adena`를 누른다. 앱에서 승인하면 링크로 돌아와 "Adena shared this address" 확인이 뜨고, `Use this address`를 눌러야 수령인 칸이 채워진다. 앱이 연 주소창의 콜백에 `#k=`(링크 secret)가 없는지 확인한다.
- [ ] 다른 사람이 만든 `?response=…`를 링크 앞에 붙여 열면 아무 주소도 제안되지 않는다.
- [ ] 폰에서 Adena 앱으로 직접 받기(self-claim)를 누르면 앱에 gasWanted와 수수료가 함께 보이고, 같은 gasWanted로 계산한 수수료인지 확인한다.
- [ ] `Claim with my own wallet`(self-claim)을 누르면 Adena 팝업이 뜬다. gasWanted가 고정 25M/35M이 아니라 시뮬레이션에 여유를 더한 값(ugnot 고정 선물 약 30M)인지 확인한다. claim 후 선물을 받는다. 가스는 직접 냈고, claim 수수료나 storage 환불은 함께 오지 않는다. 완료 화면의 금액은 체인 기록(claim 결과)과 같다.
- [ ] PIN 링크에서 틀린 PIN을 넣으면 오류가 나고, 맞는 PIN을 넣으면 claim이 진행된다.
- [ ] Lucky gifts 링크를 열면 claim 전에 금액이 보이고, claim 후 받은 금액이 그 값과 같다.
  - 같은 링크의 `LinkJSON`(gnoweb나 qeval)에는 claim 전 `amount`가 `"0"`이고 `sealed`만 보인다.
  - 생성자 대시보드의 GIFT 열에는 링크별 금액이 보인다. 다른 계정으로 같은 대시보드를 열면 "sealed amounts"로만 보인다.
- [ ] Shared QR을 같은 주소로 두 번 claim하면 두 번째는 "already claimed"가 뜬다.

## 알림

- [ ] 대시보드에서 `Notify me of claims`를 눌러 브라우저 알림을 허용한다.
- [ ] 탭을 백그라운드로 둔 채 다른 기기에서 claim한다. OS 알림과 토스트가 뜨는지 확인한다.
