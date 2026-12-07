# 테스트 배포

[English](deploy-test.md) | **한국어**

이 가이드는 시험용 배포를 다룬다. 로컬 gnodev, 공용 gnoswap dev 네트워크(`dev.gnoswap`), 웹 프리뷰다. 시험하기 쉽도록 완화된 설정(CORS 전체 허용, captcha 없음, LAN에서 접속되는 키퍼)을 쓴다. **아래에서 "테스트 전용"이라고 표시한 설정은 실제 사용자에게 안전하지 않다.** 실제 사용자가 쓰는 배포는 [운영 배포 가이드](deploy.ko.md)를 따른다. 패키지 구성, 권한, 배포 스크립트 설명도 거기에 있다.

## 테스트 전용 설정과 운영 설정

| 설정 | 테스트(이 가이드) | 운영([deploy.ko.md](deploy.ko.md)) |
| ---- | ----------------- | ---------------------------------- |
| 키퍼 주소 | `COO_KEEPER_ADDR=:8095`(모든 인터페이스. LAN의 휴대폰으로 claim하려고) | HTTPS를 내주는 리버스 프록시나 터널 뒤의 `127.0.0.1:<port>` |
| 클라이언트 IP | 직접 연결, 프록시 없음 | `COO_TRUST_PROXY=true` + `COO_TRUSTED_PROXIES`(또는 `COO_CLIENT_IP_HEADER`) |
| CORS | `COO_CORS_ORIGINS=*`(Turnstile을 켜면 `COO_TURNSTILE_HOSTNAMES`도 넣는다. `dev`가 아닌 체인에서는 그것 없이 `*`이면 키퍼가 시작하지 않는다) | 웹 앱의 https origin만 |
| shared QR captcha | `dev`에서는 없음, dev.gnoswap에서는 `COO_SHARED_ALLOW_NO_CAPTCHA=true` | Turnstile 필수 |
| 키퍼 상태 | 메모리(`COO_DATA_DIR` 없음): 재시작하면 한도와 사용한 챌린지가 초기화된다 | `COO_DATA_DIR` 설정 |
| 챌린지 secret | 시작할 때마다 무작위 | `COO_DATA_DIR`에 저장된 값, 또는 비밀값 파일의 32바이트 이상 값 |
| 비밀값 | 내 PC의 `config/dev-gnoswap.env.local` | 호스트에 둔 비밀값 파일. 키퍼만 읽을 수 있게 하고(`0600`이나 `0640`), systemd `EnvironmentFile`로 읽는다 |
| 키 | `dev`에서는 dev 키, 그 밖에는 새로 만든 내 키 | 내 키 |
| 프로필 | `config/dev-gnoswap.env`(노트북 전용) | 호스트에 둔 공개 설정 파일(평범한 `KEY=VALUE`, 비밀값 없음) |

키퍼의 시작 검사(Turnstile과 그 사이트 호스트, dev 니모닉, 믿는 프록시, 챌린지 secret 길이)는 chain id가 `dev`일 때만 건너뛴다. dev.gnoswap은 `dev`가 아니므로 거기서도 검사한다. 노트북 프로필은 프록시를 믿지 않으므로 통과하고, `COO_CHALLENGE_SECRET`을 직접 넣는다면 32바이트 이상이어야 한다.

## 로컬 gnodev (chain id `dev`)

```bash
make chain        # gnodev: RPC 127.0.0.1:26657, gnoweb 127.0.0.1:8898
make bootstrap    # 체인을 새로 띄울 때마다 한 번: alice를 allowlist에 넣고 dev 키퍼를 등록
make keeper       # 키퍼 :8095 (모든 인터페이스. 테스트 전용)
make web          # 웹 http://localhost:5175
make smoke        # gnokey만 쓰는 온체인 smoke 테스트(새 체인)
make e2e          # 실행 중인 체인과 키퍼 대상 e2e
```

- 체인과 계정, 그 니모닉(`config/dev-accounts.json`)은 공개된 테스트용 값이다. gnodev는 멈추면 모두 잊는다.
- `make keeper`는 일부러 모든 인터페이스에서 받는다. 같은 Wi-Fi의 휴대폰이 `http://<이 PC의 LAN 주소>:8095` 링크를 열 수 있게 하려는 것이다. 믿을 수 없는 네트워크에서는 띄우지 않는다.
- dev 스크립트(`dev-chain.sh`, `bootstrap.sh`, `smoke.sh`, 모두 `scripts/lib.sh`를 쓴다)는 공개된 dev 키로 서명한다. 배포 스크립트와 같은 `CHAIN_ID`, `RPC_URL`을 읽으므로, `CHAIN_ID`가 `dev`(또는 비어 있음)이고 `RPC_URL`이 loopback 주소(`127.x`, `localhost`, `[::1]`)가 아니면 실행하지 않는다. 그래서 실제 네트워크용 배포 값이 export된 셸에서 실행해도 그 네트워크에 서명하지 않는다. 일부러 예외를 둘 때는 `COO_DEV_ALLOW_REMOTE=1`로 검사를 끈다.
- 다른 포트: `RPC_PORT=36657 WEB_PORT=38898 NO_WATCH=1 scripts/dev-chain.sh`, 그다음 `RPC_URL=http://127.0.0.1:36657 scripts/bootstrap.sh`.

### gnodev에서 배포 스크립트 연습하기

`make chain`은 저장소 경로(`jinoosss`)를 스스로 올린다. namespace 배포를 연습하려면 `make bootstrap`이 `.data/gnokey`에 복구해 둔 dev 키를 쓴다(chain id가 `dev`라 허용된다).

```bash
scripts/deploy.sh rehearsal --chain-id dev --remote http://127.0.0.1:26657 \
  --key platform --home .data/gnokey --password-stdin --yes --closed-creation <<<""
scripts/deploy.sh rehearsal --configure-only --fees 1000,10 --chain-id dev \
  --remote http://127.0.0.1:26657 --key platform --home .data/gnokey --password-stdin --yes <<<""
scripts/register-keeper.sh rehearsal --keeper g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx \
  --url http://127.0.0.1:8095 --chain-id dev --remote http://127.0.0.1:26657 \
  --key platform --home .data/gnokey --password-stdin --yes <<<""
```

dev 키는 비밀번호가 비어 있어서 `<<<""`를 넘긴다. chain id가 `dev`가 아니면 스크립트가 이 키들을 거부한다.

## dev.gnoswap (공용 dev 네트워크)

체인은 공용 gnoswap dev 네트워크를 쓰고, 키퍼와 웹은 내 PC에서 띄운다.

- RPC: `https://dev.rpc.gnoswap.io` (chain id `dev.gnoswap`). gno의 RPC 클라이언트는 https URL에 `:443`을 스스로 붙인다. 오래된 gnokey는 `-remote https://dev.rpc.gnoswap.io:443`이 필요하다.
- tx-indexer: `https://dev.indexer.gnoswap.io/graphql/query`. 키퍼는 여기서 이벤트를 읽고(`COO_INDEX_SOURCE=txindexer`), qeval 조회와 claim은 계속 RPC를 쓴다.
- gas 가격(`auth/gasprice` 1ugnot/1000gas)과 storage 가격(100ugnot/byte)이 gnodev와 같다.
- namespace 검사(`r/sys/names`)가 없다. 누구나 어떤 namespace에든 배포할 수 있고, 먼저 올린 사람이 그 경로의 주인이 된다. `deploy.sh`는 배포 뒤 `access.Admin()`이 내 키인지 확인한다.
- 공용 네트워크이므로 `config/dev-accounts.json`의 키는 **절대** 쓰지 않는다(스크립트와 키퍼가 거부한다). 새로 만든 내 키를 쓴다.

### 배포와 등록 (한 번)

`DEPLOY_KEY`(필요하면 `NAMESPACE`, `KEEPER`, `KEEPER_URL`, 설정값도)를 `config/deploy.local.env`에 넣거나 make 명령줄로 넘긴다.

```bash
make deploy-gnoswap DEPLOY_KEY=mykey NAMESPACE=jinoosss/rc2                  # dry run
make deploy-gnoswap DEPLOY_KEY=mykey NAMESPACE=jinoosss/rc2 BROADCAST=1      # 배포(chain id를 입력해 확인)
make register-keeper-gnoswap DEPLOY_KEY=mykey NAMESPACE=jinoosss/rc2 \
  KEEPER=g1keeper… KEEPER_URL=http://<내 LAN 주소>:8095 BROADCAST=1
```

사전 검사, 설정 적용 순서, `--configure-only`, 결과 확인은 운영과 같다([deploy.ko.md](deploy.ko.md) 2, 3절). 비용은 패키지 여덟 개에 약 29 GNOT다.

### 내 PC에서 키퍼와 웹 실행

```bash
cp config/dev-gnoswap.env.local.example config/dev-gnoswap.env.local   # 한 번만. COO_KEEPER_MNEMONIC을 따옴표로 감싸 넣는다
make keeper-gnoswap NAMESPACE=jinoosss/rc2   # 키퍼 :8095 (모든 인터페이스. 테스트 전용)
make web-gnoswap NAMESPACE=jinoosss/rc2      # 웹 http://localhost:5175
```

- `config/dev-gnoswap.env`는 노트북 프로필이다. 테스트 전용 줄에 표시가 있다: `COO_KEEPER_ADDR=:8095`, `COO_CORS_ORIGINS=*`, `COO_SHARED_ALLOW_NO_CAPTCHA=true`. 내 PC의 키퍼용이고 서버에는 쓰지 않는다. 서버 설정은 이 저장소가 아니라 배포 쪽에 둔다.
- `scripts/keeper-gnoswap.sh`는 프로필과 `config/dev-gnoswap.env.local`을 `KEY=VALUE` 줄로 읽는다(`COO_*` 키만. 공백이 있는 값은 따옴표로, `$`, `&` 같은 문자가 있는 값은 작은따옴표로 감싼다). 파일 안의 내용은 실행하지 않는다. 파일 값이 환경변수보다 우선하고, `.env.local`이 프로필보다 우선한다.
- 니모닉이 비어 있거나 dev-accounts 키이면 시작하지 않는다.
- 실제 사용자가 shared QR 코드를 스캔하기 전에는 `.env.local`에 `COO_TURNSTILE_SECRET`과 `COO_TURNSTILE_SITEKEY`를 넣고 `COO_SHARED_ALLOW_NO_CAPTCHA`를 지우거나, 운영 구성으로 옮긴다. Turnstile을 켜면 프로필의 `COO_CORS_ORIGINS=*`로는 시작하지 않으므로 `COO_TURNSTILE_HOSTNAMES`에 웹 앱 호스트를 넣는다(또는 `COO_CORS_ORIGINS`에 웹 앱 origin을 넣는다).
- 키퍼가 모든 claim의 가스를 먼저 내고, 계정이 키퍼 역할을 가진 동안만 캠페인의 claim 수수료로 돌려받는다(등록하면 역할이 부여되고, 역할이 없으면 키퍼가 시작할 때 경고한다). 몇 GNOT를 넣어 둔다. GRC20을 처음 받는 주소마다 약 0.17 GNOT가 들고, 받는 사람은 잔고를 비워 그 deposit을 돌려받는다. 그래서 새 주소로 받는 claim으로 키퍼의 GNOT를 빼 갈 수 있다([키퍼 수지](deploy.ko.md#키퍼-수지) 참고).
- `curl http://127.0.0.1:8095/healthz`: `indexedHeight`가 계속 올라야 한다.

## 웹 프리뷰

웹은 정적 빌드를 wrangler로 배포한다([deploy.ko.md](deploy.ko.md) 5절). 테스트 배포는 따로 Worker를 쓰고(`web/wrangler.jsonc`를 복사해 `name`만 바꾼 설정), `npx wrangler preview`는 자기 주소를 가진 프리뷰 버전을 올린다(`web/wrangler.jsonc`의 `previews` 블록이 필요하다).

- 프리뷰와 테스트 빌드는 테스트 체인과 테스트 키퍼를 가리킨다(빌드 변수 `VITE_CHAIN_ID`, `VITE_RPC_URL`, `VITE_REALM`, `VITE_KEEPER_URL`). 프리뷰 때문에 운영 키퍼의 CORS를 넓히지 않는다. 운영 키퍼는 운영 origin만 받으므로 프리뷰에서 운영 키퍼로 보낸 claim은 실패한다. 그래야 맞다.
- 빌드마다 바뀌는 프리뷰 origin을 받아야 하는 테스트 키퍼는 `COO_CORS_ORIGINS=*`를 쓴다. 테스트 전용이다.
- `VITE_DEV_WALLET=true`는 공개된 dev 지갑을 번들에 넣는다. `dev` 체인용 빌드에서만 쓰고, 공용 네트워크를 가리키는 호스팅 프리뷰에서는 쓰지 않는다.
