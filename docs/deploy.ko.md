# 운영 배포

[English](deploy.md) | **한국어**

이 가이드는 원하는 namespace로 공개 gno.land 네트워크에 Coo를 배포하고, 키퍼를 등록하고, 실제 사용자가 쓸 키퍼와 웹을 띄우는 과정을 다룬다. 여기 있는 예시는 모두 그대로 복사해도 안전하도록 썼다.

로컬 gnodev, 공용 dev.gnoswap 네트워크, 웹 프리뷰에서 시험해 보려는 것이라면 [테스트 배포 가이드](deploy-test.ko.md)를 본다. 그 가이드는 운영에 절대 들어가면 안 되는 완화된 설정(CORS 전체 허용, captcha 없음, LAN 전체에서 접속되는 키퍼)을 그대로 쓴다.

## 배포되는 것

패키지 여덟 개를 이 순서로 올린다. 모든 경로는 저장소의 `jinoosss`에서 내 namespace `<ns>`로 고쳐진다(import와 `gnomod.toml`. realm은 자기 경로를 init에서 읽는다).

| 패키지                          | 역할                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| `gno.land/p/<ns>/access/v0`     | 접근 관리자: admin, 역할.                                                                  |
| `gno.land/p/<ns>/coo/fault/v0`  | 오류 코드(`coo: <code>: <detail>`).                                                        |
| `gno.land/p/<ns>/coo/linkkey/v0`| 링크 키: claim 메시지와 서명 검증, 봉인 금액 커밋.                                         |
| `gno.land/p/<ns>/coo/campaign/v0`| 도메인 모델: 캠페인, 링크, 규칙, 수수료, AddLinks 항목.                                   |
| `gno.land/p/<ns>/coo/v0`        | 캠페인, 링크, 메시지 카드, 수령인, 예치 합계의 압축 저장.                                  |
| `gno.land/r/<ns>/coo/access`    | 아래 두 realm의 권한: admin, `keeper`(1)·`treasury_manager`(2)·`governance`(3) 역할.        |
| `gno.land/r/<ns>/coo/treasury`  | treasury: 서비스 수수료를 받는다. `treasury_manager` 역할이 인출한다.                      |
| `gno.land/r/<ns>/coo`           | Coo realm. 수수료 수취처는 기본으로 `gno.land/r/<ns>/coo/treasury`다.                      |

`<ns>`는 기본값이 `jinoosss`이고 하위 경로를 둘 수 있다. 예를 들어 `jinoosss/rc2`이면 `gno.land/r/jinoosss/rc2/coo`가 된다. 경로 하나는 체인마다 한 번만 쓸 수 있으므로, 릴리스를 배포할 때마다 새 namespace(또는 하위 경로)를 쓴다.

배포 후 권한(모두 access realm이 갖고 있다):

- **admin**: 배포 키. `gno.land/p/nt/ownable/v0`에 담기고, 최상위 권한이다. 자리는 두 단계로 넘긴다(`ProposeAdmin(addr)` 다음에 `addr`가 서명한 `AcceptAdmin()`). 모든 역할을 주거나 뺏고, 새 역할을 만든다. Coo realm에서 수수료 수취처 지정과 잉여 자금 회수(`Sweep`)는 admin만 한다.
- **`governance` 역할(3)**: admin이 지정하는 선택적 운영자다(`GrantRole(3, addr)`, 계정 또는 governance realm). 처음에는 비어 있다. Coo realm에서는 생성자 allowlist, 서비스 수수료, claim 수수료, 카드 크기, shared QR 시간당 한도, 정지, 키퍼 URL 목록을 admin과 함께 관리한다. access realm에서는 키퍼 역할을 주고 뺏는다. admin 자리 이전, governance 멤버 추가, treasury manager 역할 부여, 자금 이동은 할 수 없다. admin과 governance 모두 캠페인 자금에는 손대지 않는다.
- **`keeper` 역할(1)**: claim 중계자. 이 역할을 가진 계정만 shared QR 캠페인의 gatekeeper가 될 수 있고, realm은 이 역할을 가진 계정에만 claim 수수료를 준다. 처음에는 비어 있다(`scripts/register-keeper.sh`가 부여하고, admin이나 governance 멤버가 서명한다). 이 역할은 캠페인에 대한 권한이 없다. 캠페인의 `Close`와 `Purge`는 그 생성자만 할 수 있다(storage 환불도 생성자가 받는다).
- **`treasury_manager` 역할(2)**: treasury에서 인출한다. 처음에는 비어 있다. admin과 다른 키에 준다. 그래야 manager 키가 유출돼도 인출만 할 수 있고, 역할을 주거나 admin 자리를 가져갈 수는 없다. 이 역할은 admin만 준다. admin 키가 유출되면 스스로 역할을 받아 인출할 수 있으므로 이 분리로는 막지 못한다. admin은 multisig나 governance realm에 두는 것이 좋다.

## 준비물

- `PATH`나 `~/go/bin`에 `gnokey`(테스트에는 `gno`도)가 있어야 한다. `curl`도 필요하다.
- 약 **29 GNOT**를 넣어 둔 gnokey 키(`--key`): 패키지 여덟 개의 storage deposit 약 20.9 GNOT에 패키지마다 gas fee 1 GNOT, 초기 설정 하나마다 1 GNOT가 더 든다(gnodev에서 100 ugnot/byte로 측정한 값이다. 내 체인에서의 앞쪽 패키지 비용은 dry run이 보여 준다). 잔고가 추정치보다 적으면 `deploy.sh`는 아무것도 서명하기 전에 멈춘다(storage가 더 싼 체인에서는 `--no-balance-check`로 건너뛴다).
- namespace를 강제하는 체인(`r/sys/names`, 예: 공식 테스트넷)에서는 `<ns>`의 첫 경로 요소가 그 키 주소로 등록되어 있어야 한다. 이 요소는 등록된 이름이라 하이픈을 쓸 수 있다(예: `gno.land/r/sys/namereg/v0`에 등록한 이름을 쓴 `nym-pigeon999/rc0`). 이 검사가 없는 체인에서는 경로를 먼저 올린 사람이 주인이 된다. `deploy.sh`는 배포 뒤 `access.Admin()`이 내 키인지 확인한다.
- 공개 네트워크에서는 `config/dev-accounts.json`의 키를 **절대** 쓰지 않는다. 니모닉이 공개되어 있다. `deploy.sh`와 `register-keeper.sh`는 로컬 `dev`가 아닌 체인에서 이 키들을 서명자, `KEEPER`, `CREATORS`로 받지 않는다.

## 1. 설정

설정은 모두 설정 파일에 두므로 명령에 인자가 필요 없다.

```bash
cp config/deploy.local.env.example config/deploy.local.env
```

```bash
# config/deploy.local.env (gitignore: *.local.* 는 무시된다)
NAMESPACE=jinoosss/rc2
CHAIN_ID=test11
RPC_URL=https://rpc.test11.testnets.gno.land
DEPLOY_KEY=mykey
# optional initial settings
CREATORS=g1alice…,g1bob…     # allowlist (OPEN_CREATION=false일 때 사용)
OPEN_CREATION=false          # admin, governance, CREATORS만 생성 (비우면 그대로 둔다)
CAMPAIGN_FEE=1000000         # service fees (ugnot, to the treasury)
LINK_FEE=10000
CARD_LEN=400                 # message card size (realm default 400)
# for register-keeper.sh
KEEPER=g1keeper…
KEEPER_URL=https://keeper.example
```

- 모든 키와 기본값은 `config/deploy.env`(커밋됨, 비밀값 없음)에 설명이 있다. 스크립트는 이 파일을 먼저 읽고, 그다음 `config/deploy.local.env`를 읽는다.
- 네트워크마다 파일을 따로 둘 수 있다. `config/deploy.test11.local.env`를 만들고 `--config config/deploy.test11.local.env`(또는 `DEPLOY_CONFIG=…`)로 지정한다.
- 우선순위: 플래그 > 셸 환경변수 > `--config` / `deploy.local.env` > `deploy.env`. 플래그마다 대응하는 키가 있다: `[namespace]`/`NAMESPACE`, `--chain-id`/`CHAIN_ID`, `--remote`/`RPC_URL`, `--key`/`DEPLOY_KEY`, `--home`/`GNOKEY_HOME`, `--password-stdin`/`PASSWORD_STDIN=1`, `--gas-fee`/`GAS_FEE`, `--max-deposit`/`MAX_DEPOSIT`, `--creators`/`CREATORS`, `--closed-creation`/`OPEN_CREATION=false`, `--fees C,L`/`CAMPAIGN_FEE`,`LINK_FEE`, `--card-len`/`CARD_LEN`, `--keeper`/`KEEPER`, `--url`/`KEEPER_URL`.
- 설정 파일에 모르는 키가 있으면 오류로 멈춘다(오타가 조용히 무시되지 않는다).
- `CLAIM_FEE`(`--claim-fee`)와 `SHARED_CLAIMS_PER_HOUR`(`--shared-per-hour`)로 claim 수수료와 shared QR 시간당 한도를 정한다. 비워 두면 realm 기본값(claim당 50,000 ugnot = 0.05 GNOT, 시간당 shared claim 300개)을 쓴다. admin이나 governance가 나중에 `SetClaimFee`와 `SetSharedClaimsPerHour`로 바꿀 수 있다(「이후 관리」 참고).
- 값은 대입만 하고 실행하지 않는다. 값은 다음 중 하나이고, 뒤에 `# 주석`을 붙일 수 있다.
  - 따옴표 없는 단어
  - `"큰따옴표"`: 공백을 넣을 수 있다.
  - `'작은따옴표'`: 적힌 그대로 쓴다.
- `$HOME`, `${HOME}`, 맨 앞의 `~`는 홈 디렉터리로 바꾼다. 그 밖의 `$`, 백틱, `;`, `|`, `&`, `<`, `>`, `(`, `)`가 들어 있으면 거부한다.
- 키 비밀번호는 계획 출력과 체인 id 확인 뒤에 한 번만 묻고, 보내기 전에 오프라인 서명으로 맞는지 확인한다(3번까지). 이후 트랜잭션은 모두 같은 비밀번호를 써서 더 입력할 것이 없다. 터미널이 없으면(CI, 파이프) `--password-stdin` / `PASSWORD_STDIN=1`로 stdin에 넘긴다.
- `RPC_URL=https://host`이면 gnokey용으로 `:443`을 붙인다. 스크립트는 맨 먼저 RPC의 `/status`를 읽고, 그 RPC가 `CHAIN_ID` 체인이 아니면 멈춘다.
- `CREATORS`는 쉼표로 구분한 소문자 `g1…` 주소여야 한다. 형식이 틀린 주소가 하나라도 있으면 아무것도 서명하기 전에 멈춘다. `--fees`는 두 값을 모두 `C,L` 형식으로 받는다(예: `--fees 1000000,10000`).

## 2. 배포

항상 시뮬레이션부터 한다.

```bash
scripts/deploy.sh --dry-run
```

dry run은 이 배포의 다른 패키지를 import하지 않는 패키지만 타입 검사하고 비용을 계산한다. 나머지 패키지는 그 패키지들을 import한다. 그래서 의존하는 패키지가 체인에 올라가기 전까지는 시뮬레이션을 건너뛴다(스크립트가 그렇다고 알려준다).

dry run과 실제 배포 모두, 계획을 출력하기 전에 서명 없이 다음을 확인한다.

- RPC가 `CHAIN_ID` 체인인지
- 이 배포가 외부에서 import하는 패키지(`gno.land/p/nt/bptree/v0`, `gno.land/p/nt/ownable/v0`, `gno.land/r/nt/grc20reg/v0`)가 체인에 있는지
- 대상 경로 여덟 개가 모두 비어 있는지(경로 하나는 체인마다 한 번만 올릴 수 있다)
- 서명자 잔고가 추정 비용 이상인지(dry run이면 경고, 아니면 오류)
- 서명자와 `CREATORS`가 공개 dev 키가 아닌지

그다음 배포한다(chain id를 입력해 확인한다. `--yes`면 묻지 않는다).

```bash
scripts/deploy.sh
```

패키지 여덟 개를 올린 뒤 초기 설정을 안전한 순서로 적용한다. `OPEN_CREATION=false`면 `SetOpenCreation(false)`를 맨 먼저 하고, 그다음 `CREATORS`마다 `AddCreator`, `SetFees`, `SetCardLength` 순이다. 끝으로 `access.Admin()`이 서명한 키인지, `ConfigJSON()`이 설정한 값을 보고하는지 확인하고, 다르면 0이 아닌 코드로 끝난다.

중간에 실패하면 그때까지 올린 패키지와 적용한 설정, 그리고 할 일을 출력한다.

- 패키지를 올리다 실패한 경우: 올라간 경로는 이미 쓰였다. 원인을 고친 뒤 새 namespace(예: `jinoosss/rc2`)로 배포한다.
- 설정을 적용하다 실패한 경우: realm은 배포되어 있다. 원인을 고친 뒤 `--configure-only`로 설정을 다시 적용한다. 닫으려던 생성이 아직 열려 있으면 그렇다고 경고한다.

`--configure-only`는 아무것도 배포하지 않는다. 설정 파일의 값과 그 namespace의 realm을 비교해 다른 것만 적용하고(생성 닫기는 맨 먼저, 열기는 맨 나중), access admin이나 governance로 서명한 뒤 결과를 확인한다. 실패한 배포를 마무리하거나, 나중에 설정 파일로 값을 바꿀 때 쓴다. 비운 설정은 그대로 둔다(`OPEN_CREATION=true`면 생성을 다시 연다). `CREATORS`는 추가만 한다(빼려면 `RemoveCreator`).

```bash
scripts/deploy.sh --configure-only --dry-run
scripts/deploy.sh --configure-only
```

확인:

```bash
gnokey query vm/qeval --data 'gno.land/r/jinoosss/rc2/coo.ConfigJSON()' -remote rpc.test11.testnets.gno.land:443
gnokey query vm/qeval --data 'gno.land/r/jinoosss/rc2/coo/access.Admin()' -remote rpc.test11.testnets.gno.land:443
```

`ConfigJSON()`의 `feeCollector`는 `treasury.Address()`와 같아야 하고, `access.Admin()`은 내 키여야 한다.

나중에 서비스 수수료를 인출하려면 별도 키에 treasury manager 역할을 준다.

```bash
gnokey maketx call -pkgpath gno.land/r/jinoosss/rc2/coo/access -func GrantRole -args 2 -args g1manager… …
```

## 3. 키퍼 등록

키퍼(claim 중계자)는 별도 계정이다. 받는 사람 대신 claim을 제출하고 가스를 내며, 계정이 키퍼 역할을 가진 동안 realm이 제출한 claim마다 캠페인의 claim 수수료를 준다(아래 「키퍼 수지」). 새 키를 만들고(`gnokey generate`, 그다음 `gnokey add <name> -recover`) 몇 GNOT를 넣어 둔다.

admin 키로 등록한다. 스크립트는 access realm에서 `keeper` 역할을 주고(`GrantRole(1, addr)`), Coo realm에 URL을 올린다(`RegisterKeeper(addr, url)`). 키퍼만 shared QR 캠페인의 gatekeeper가 되거나 claim 수수료를 받을 수 있고, 클라이언트는 `IsKeeper(addr)`와 `KeeperURL(addr)`로 키퍼 여부와 API 주소를 확인한다.

```bash
scripts/register-keeper.sh --dry-run   # KEEPER, KEEPER_URL은 설정 파일에서 읽는다
scripts/register-keeper.sh
```

다른 `KEEPER_URL`(또는 `--url`)로 다시 실행하면 등록된 엔드포인트가 바뀐다. `--unregister`는 역할을 회수하고 URL 목록에서 지운다. 키퍼 키가 유출되면 바로 실행한다.

스크립트는 결과를 다시 읽어 확인하고, 아래 조건이 맞지 않으면 0이 아닌 코드로 끝난다. 등록 뒤에는 `HasRole`이 true이고 `KeeperURL`이 준 URL이어야 한다. `--unregister` 뒤에는 `HasRole`이 false이고 목록에 남은 것이 없어야 한다. 조회가 실패하면(RPC에 닿지 않음, namespace 오류) "역할 없음"으로 읽지 않고 오류로 멈춘다. 그러니 `--unregister`가 0이 아닌 코드로 끝났다면 키퍼가 아직 살아 있을 수 있다.

## 4. 키퍼 실행

키퍼는 Go 바이너리 하나(`keeper/cmd/coo-keeper`)이고, `COO_*` 환경 변수로만 설정한다. 체인마다 인스턴스 하나를 권한 없는 전용 사용자로 서비스로 띄우고, HTTPS를 내주는 리버스 프록시나 터널 뒤에서 loopback 포트에 바인드한다(「인그레스」). 호스트는 키퍼를 위해 다른 포트를 열지 않는다. 예시는 systemd와 인스턴스 이름 `<name>`(체인을 가리키는 짧은 이름, 예: `test11`)을 쓴다. 환경을 넣어 주고 프로세스를 다시 띄우는 다른 관리 도구도 같은 방식으로 쓸 수 있다.

호스트에 맞게 빌드해 설치한다.

```bash
cd keeper && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o coo-keeper ./cmd/coo-keeper   # 또는 GOARCH=arm64
sudo install -m 0755 coo-keeper /usr/local/bin/coo-keeper
sudo useradd --system --no-create-home --shell /usr/sbin/nologin coo
```

설정은 파일 두 개로 나눈다. 공개 설정은 검토하고 버전 관리할 수 있게 두고, 비밀값은 호스트에만 둔다.

| 파일 | 담는 것 | 소유자와 권한 |
| ---- | ------- | ------------- |
| `/etc/coo-keeper/<name>.env` | 공개 설정 | `root:root`, `0644` |
| `/etc/coo-keeper/<name>.secrets.env` | 비밀값 | `root:coo`, `0640`(또는 `root:root`, `0600`. systemd는 키퍼를 `coo`로 띄우기 전에 root로 환경 파일을 읽는다) |

비밀값을 명령줄에 넣지 않는다. 셸 history와 `ps`에 남는다.

### 공개 설정

```bash
# /etc/coo-keeper/test11.env
COO_CHAIN_ID=test11
COO_RPC_URL=https://rpc.test11.testnets.gno.land
# 배포한 경로. 웹의 VITE_REALM도 같아야 한다
COO_REALM=gno.land/r/jinoosss/rc2/coo

# 배치: loopback에만 바인드하고, 같은 호스트의 프록시 뒤에 둔다
COO_KEEPER_ADDR=127.0.0.1:8095
COO_TRUST_PROXY=true
COO_TRUSTED_PROXIES=127.0.0.1/32,::1/128
COO_CORS_ORIGINS=https://<웹 도메인>
COO_DATA_DIR=/var/lib/coo-keeper/test11

# shared QR 캠페인에는 Turnstile이 필요하다(secret 키는 비밀값 파일에)
COO_TURNSTILE_SITEKEY=0x4AAAAAAA…
# 이 키퍼가 대신 내 줄 토큰(ugnot은 항상). faucet 토큰이나 공급이 싼 토큰은 넣지 않는다
COO_ASSET_ALLOWLIST=gno.land/r/your-namespace/your-token.SYMBOL
COO_MIN_BALANCE=1000000
COO_LOG_LEVEL=info
```

이 파일은 systemd가 읽으므로 평범한 `KEY=VALUE` 줄만 쓴다. 따옴표, 공백, `export`, 값 뒤 주석(systemd는 값의 일부로 읽는다), `$`(systemd는 확장하지 않는다)를 쓰지 않는다. 주석은 따로 한 줄에 쓴다.

여기에는 비밀값을 넣지 않는다. 니모닉, Turnstile secret, 챌린지 secret, webhook URL은 비밀값 파일에 둔다. `COO_RPC_URL`과 `COO_TX_INDEXER_URL`은 https URL로 쓰고, `COO_CORS_ORIGINS`에는 웹 앱의 https origin만 넣고(`*`는 쓰지 않는다), 불리언은 `true`/`false`로 쓰고, `COO_SHARED_ALLOW_NO_CAPTCHA`(테스트 전용)는 넣지 않는다.

### 비밀값

```bash
# /etc/coo-keeper/test11.secrets.env (커밋하지 않는다)
COO_KEEPER_MNEMONIC="word1 word2 … word24"
COO_TURNSTILE_SECRET=0x4AAAAAAA…
COO_CHALLENGE_SECRET=<openssl rand -hex 32>
COO_ALERT_WEBHOOK_URL=https://hooks.slack.com/…
```

내용을 쓰기 전에 호스트에서 최종 권한으로 파일을 먼저 만들고(예: `sudo install -m 0640 -o root -g coo /dev/null /etc/coo-keeper/test11.secrets.env`), `sudoedit`로 편집한다. 다른 곳에 사본을 남기지 않는다.

`COO_CHALLENGE_SECRET`은 생략할 수 있다. `COO_DATA_DIR`이 있으면 키퍼가 만든 값을 거기 저장해 쓴다.

### systemd

```ini
# /etc/systemd/system/coo-keeper@.service
[Unit]
Description=Coo keeper (%i)
Wants=network-online.target
After=network-online.target

[Service]
User=coo
Group=coo
EnvironmentFile=/etc/coo-keeper/%i.env
EnvironmentFile=/etc/coo-keeper/%i.secrets.env
ExecStart=/usr/local/bin/coo-keeper
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
StateDirectory=coo-keeper/%i
StateDirectoryMode=0700
ProtectHome=true
PrivateTmp=true
MemoryMax=256M

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now coo-keeper@test11
```

- 두 파일 모두 필수다. 하나라도 없으면 인스턴스가 시작하지 않는다.
- `StateDirectory=coo-keeper/%i`가 `/var/lib/coo-keeper/<name>`(소유자 `coo`, 권한 `0700`)을 만든다. `COO_DATA_DIR`이 이곳을 가리키게 한다. pebble이 디렉터리를 잠그므로 키퍼끼리 함께 쓰지 않는다. 지워도 안전하다. 키퍼가 backfill 범위를 다시 색인하고, 요청 한도와 사용한 챌린지는 처음부터 다시 센다.
- `Restart=always`라서 키퍼가 끝나면 3초 뒤 다시 띄운다. 설정 오류로 끝나도 마찬가지다. 계속 재시작하면 `journalctl -u coo-keeper@<name>`을 본다.
- 업그레이드할 때는 바이너리를 바꾸고 인스턴스를 재시작한 뒤 `/healthz`를 확인한다(「상태 확인과 준비 상태」).

**키 하나에 키퍼 인스턴스는 하나만** 띄운다. 진행 중인 claim, 요청 한도, shared 링크 검사, 계정 sequence가 프로세스 안에 있어서, 둘을 띄우면 한도가 두 배가 되고 sequence가 충돌한다.

### 인그레스

키퍼는 HTTPS를 내주는 리버스 프록시나 터널(예: nginx, Caddy, Cloudflare Tunnel) 뒤에 두고, 8095 포트는 밖에 열지 않는다. 사용자가 보는 키퍼 URL(`KEEPER_URL`, `VITE_KEEPER_URL`)은 프록시의 https URL이다. 프록시는 `X-Forwarded-For`를 방문자 주소로 설정(또는 덧붙임)해야 하고, 이벤트 스트림(server-sent events)을 버퍼링하면 안 된다. 키퍼는 이 응답에 `X-Accel-Buffering: no`를 보낸다. 오래 열려 있는 응답이 일찍 끊기지 않게 한다.

키퍼가 클라이언트 주소를 찾는 방법:

- `COO_TRUSTED_PROXIES`에 프록시를 나열한다(IP나 CIDR). 이 범위에서 온 요청만 전달값을 쓰고, `X-Forwarded-For`를 오른쪽부터 읽으며 믿는 hop을 건너뛴다. 프록시가 같은 호스트에 있으면 loopback만 넣는다(`127.0.0.1/32,::1/128`).
- `COO_CLIENT_IP_HEADER`는 헤더 하나를 읽는다. 믿는 프록시 말고는 키퍼에 닿을 수 없을 때만 쓴다.
- 둘 다 없으면 직접 연결한 상대를 모두 프록시로 믿는다. dev가 아닌 체인에서 loopback이 아닌 주소에 바인드하면 키퍼가 이 조합으로는 시작하지 않는다.

### 키퍼가 시작을 거부하는 경우

dev가 아닌 체인에서 키퍼는 다음 경우에 시작하지 않는다.

- `COO_KEEPER_MNEMONIC`이 비어 있거나 `config/dev-accounts.json`의 키일 때
- shared QR 캠페인이 켜져 있는데(`COO_SHARED`, 기본 true) Turnstile(`COO_TURNSTILE_SECRET`, `COO_TURNSTILE_SITEKEY`)이 없을 때. `COO_SHARED_ALLOW_NO_CAPTCHA=true`는 테스트 전용 탈출구라 운영에서는 쓰지 않는다.
- loopback이 아닌 주소에 바인드했는데 `COO_TRUST_PROXY=true`이고 `COO_TRUSTED_PROXIES`가 없을 때
- `COO_CHALLENGE_SECRET`을 설정했는데 32바이트보다 짧을 때
- shared QR 캠페인에 Turnstile을 켰는데 `COO_TURNSTILE_HOSTNAMES`가 `*`이거나, `COO_CORS_ORIGINS`가 `*`(기본값)이고 `COO_TURNSTILE_HOSTNAMES`도 없을 때. 이때는 어느 사이트에서 푼 토큰이든 받게 된다
- shared QR 캠페인이 켜져 있는데 `COO_DATA_DIR`이 없을 때(재시작하면 최근 챌린지를 다시 쓸 수 있고 IP별 수가 초기화된다). 테스트 전용 `COO_SHARED_ALLOW_NO_CAPTCHA=true`이면 경고만 남긴다.

어느 체인에서든 `COO_CHAIN_ID`를 직접 설정하지 않고 `COO_KEEPER_MNEMONIC`만 설정하면 키퍼가 멈춘다. dev가 아닌 체인에서는 realm(그리고 `COO_INDEX_SOURCE=txindexer`이면 tx-indexer)이 응답해 맞는 chain id를 알려줄 때까지 간격을 늘려 가며 다시 확인하며 기다리고, `COO_KEEPER_ADDR`가 loopback 주소가 아니면 경고를 남긴다. 어느 체인에서든 자기 계정이 키퍼 역할을 갖지 않으면 경고를 남기고 시작한다. 그 상태로는 claim 수수료를 받지 못하고 shared 캠페인의 gatekeeper도 될 수 없다.

불리언 변수는 Go의 `strconv.ParseBool`로 읽는다. `true`/`false` 말고도 `1`/`0`, `t`/`f`, `TRUE`/`FALSE`를 받고, 그 밖의 값은 조용히 false로 보지 않고 키퍼를 멈춘다. 설정 파일에는 `true`나 `false`만 쓴다.

### 상태 확인과 준비 상태

- `GET /healthz`는 프로세스가 살아 있으면 언제나 200을 준다. 본문에 상태(`ok`, `low_balance` 등), 잔고, `indexedHeight`가 들어 있다. liveness 확인과 업그레이드 뒤 상태 확인에 쓴다. 잔고만 부족한 키퍼도 200을 주므로, 잔고가 낮다고 릴리스가 실패하지 않는다.
- `GET /readyz`는 잔고가 `COO_MIN_BALANCE`보다 낮으면 503을 준다. 잔고 없는 키퍼에서 트래픽을 빼고 싶으면 로드밸런서 readiness에 연결한다. 재시작이나 롤백에는 연결하지 않는다.

`curl https://keeper.example/v1/config`에 등록한 것과 같은 `realm`과 `keeper` 주소가 보여야 한다.

### 그 밖의 설정

- `COO_REALM`은 배포한 경로여야 한다. 모든 서명된 claim에 들어간다.
- `COO_MIN_CLAIM_FEE`(ugnot, 기본 0: 수수료와 상관없이 받음)는 claim 수수료가 이보다 적은 캠페인의 claim을 `fee_too_low`로 거절하고, 받는 사람에게 자기 지갑으로 받으라고 안내한다. `COO_MAX_DEPOSIT`은 claim 하나의 storage deposit 상한이다. `COO_MIN_CARD_LEN`은 더 읽지 않는다(알림만 남기고 무시한다).
- 시뮬레이션을 통과한 claim도 블록에서 실패할 수 있고(링크를 가진 사람이 자기 지갑으로 먼저 claim함, 생성자가 캠페인을 멈추거나 링크를 철회함), 그 수수료는 키퍼가 전부 낸다. `COO_FAIL_WINDOW`(1h) 안에 이런 실패가 `COO_FAIL_PER_CAMPAIGN`(기본 3)번 난 캠페인, 또는 캠페인들을 합쳐 `COO_FAIL_PER_CREATOR`(5)번 난 생성자는 `COO_FAIL_COOLDOWN`(1h) 동안 전달하지 않는다. 그 claim은 `relay_paused`(503)를 받고 받는 사람은 자기 지갑으로 받는다. `COO_BREAKER_WINDOW`(10m) 안에 체인에서 실패한 claim이 `COO_BREAKER_FAILURES`(10)개 이상이고 블록에 들어간 claim의 `COO_BREAKER_RATIO`(0.25) 이상이면, 모든 claim을 `COO_BREAKER_PAUSE`(5m) 동안 거절하고 webhook으로 알린다. 개수를 0으로 두면 그 검사를 끈다.
- 보냈지만 제한 시간 안에 결과를 못 받은 claim은 나중에 체인에 들어갈 수 있다. 그 링크는 1분 동안 `claim_in_progress`로 응답해, 다시 보낸 claim이 실패할 두 번째 tx 비용을 만들지 않게 한다.
- `COO_MIN_BALANCE`(기본 1 GNOT): 잔고가 이보다 낮으면 claim을 막고, `/readyz`가 503을 주고, webhook으로 알린다.
- `COO_GAS_FEE`(기본 `auto`): `auto`를 그대로 쓴다. tx마다 체인 가격으로 계산하고 `COO_MAX_GAS_PRICE`를 지킨다. 고정값(`50000ugnot`)은 gas와 상관없이 tx마다 그대로 내고, `COO_MAX_GAS_PRICE`를 보지 않으며, 꽉 찬 묶음 tx에도 체인 최소 gas price를 맞춰야 한다. 형식이 틀리면 키퍼가 시작하지 않고, 0이 아닌 `COO_MIN_CLAIM_FEE`보다 크면 시작할 때 알림을 남긴다.
- `COO_MAX_GAS_PRICE`(기본: 상한 없음)는 체인 gas price(1000 gas당 ugnot)가 이 값을 넘으면 tx를 보내지 않는다. 혼자 나가는 claim의 수수료(gas price × 그 gasWanted. fixed claim은 약 26–27M gas)가 전달하는 캠페인의 claim 수수료(기본 0.05 GNOT)보다 작게 유지되도록 정한다. 묶음 claim은 claim당 비용이 훨씬 적다.
- Turnstile 토큰은 웹 앱 호스트(`COO_TURNSTILE_HOSTNAMES`, 기본: `COO_CORS_ORIGINS`의 호스트)에서 온 것만 받는다.
- `COO_CHALLENGE_BIND_IP=true`면 shared 링크 챌린지를 받은 네트워크에서만 쓸 수 있다(기본 꺼짐. 풀이 중 네트워크를 바꾼 휴대폰은 다시 시작해야 한다).
- `COO_LOG_LEVEL`(기본 `info`. `debug`, `warn`, `error`).
- `COO_MAX_STREAMS`(기본 2000)와 `COO_MAX_STREAMS_PER_IP`(기본 4)는 동시에 열 수 있는 이벤트 스트림(SSE) 수의 전체·클라이언트별 상한이다.
- 클라이언트별 한도는 IPv6 클라이언트를 /64로 센다. 한 사이트가 /48 하나를 통째로 쓸 수 있으므로, 같은 /48의 /64들을 합쳐 각 한도(요청, 캠페인별 shared claim, 스트림)의 `COO_IPV6_48_FACTOR`(기본 8)배까지만 허용한다. 0이면 /48 단계를 끈다.
- `COO_INDEX_RESET_AFTER`(기본 5m): 소스가 인덱서 커서보다 이 시간 동안 계속 낮을 때만 저장된 이벤트를 지운다. 인덱싱한 블록의 해시가 바뀌면(실제 체인 리셋) 바로 지운다.

전체 변수 목록은 [interfaces.ko.md](interfaces.ko.md)에 있다.

### 키퍼 수지

키퍼는 claim 수수료로 보수를 받는다.

- 캠페인마다 생성 때 realm 설정에서 정해지는 `claimFee`(선물당 ugnot)가 있다(기본 50,000 ugnot = 0.05 GNOT, 0..1,000,000, `SetClaimFee`). 생성자가 선물마다 예치하고, `Claim`은 제출한 계정이 키퍼 역할을 가질 때만 그 계정에 준다. 키퍼 계정에 역할을 유지한다(`scripts/register-keeper.sh`가 부여한다).
- 로컬 gnodev에서 측정하면(`-simulate only`, 카드 400자, ugnot 고정 링크, 역할을 가진 키퍼) claim 하나가 링크 1개 캠페인에서 약 26.0M gas, 500개에서 26.6M, 2,101개에서 27.0M을 쓴다. 1,000 gas당 1 ugnot이면 약 0.027 GNOT이고, 기본 수수료 0.05 GNOT와 storage deposit 약 2,400 ugnot을 따지면 키퍼에게 claim당 약 +0.02 GNOT가 남는다. shared claim은 대신 수령인 주소의 storage deposit 약 4,000 ugnot을 잠근다.
- 받는 사람이 자기 지갑으로 claim하면 gas를 직접 내고 수수료는 지급되지 않는다. 캠페인이 그 수수료를 갖고 있다가 `Close`가 생성자에게 환불한다. 수수료가 키퍼 역할 계정에만 가는 이유는, 그렇지 않으면 링크를 많이 가진 받는 사람이 메시지 여러 개짜리 트랜잭션 하나로 claim해 gas보다 많은 수수료를 챙길 수 있기 때문이다.
- `COO_MIN_CLAIM_FEE`를 정하면 더 낮은 수수료로 만든 캠페인을 거절한다(예: `SetClaimFee(0)` 뒤에 만든 캠페인).
- 토큰을 한 번도 가진 적 없는 주소에 GRC20 선물을 보내면 토큰 realm에 그 주소의 잔고 칸(약 2KB)이 생기고, 그 storage deposit 약 0.17 GNOT를 키퍼가 낸다. 이미 그 토큰을 가진 받는 사람은 추가 비용이 없다. 받는 사람은 잔고를 비우면 그 deposit을 돌려받는다(토큰 realm이 빈 잔고 칸을 지우고, 체인이 그 deposit을 지운 쪽에 환불한다). 그래서 새 주소로 받는 claim은 단순한 비용이 아니라 키퍼의 GNOT를 빼 가는 경로다. `COO_ASSET_ALLOWLIST`는 전달할 토큰을 제한할 뿐, faucet이 있거나 공급이 값싼 토큰을 목록에 넣으면 이 경로를 막지 못한다.
- 키퍼는 캠페인을 종료하거나 Purge하지 않는다. 키퍼의 수입은 제출한 claim의 claim 수수료뿐이다. storage 환불은 키퍼와 상관없으므로, 환불을 보류하는 체인(ugnot이 restricted denom인 체인)에서도 바뀌는 것은 생성자의 Purge 환불뿐이다.

`COO_ASSET_ALLOWLIST`로 전달할 토큰을 제한하고, 보유자에게 귀한 토큰만 넣는다(공개 faucet이 있는 토큰은 넣지 않는다). 목록에 없는 토큰은 받는 사람이 자기 지갑으로 받고, 웹이 처음부터 그렇게 안내한다. 나중에 allowlist 토큰에 대한 생성자 수수료를 도입할 수 있다. 잔고를 지켜보고(`COO_MIN_BALANCE`, `COO_ALERT_WEBHOOK_URL`) 채워 둔다.

## 5. 웹 빌드와 배포

웹은 정적 SPA다. 대상 체인의 값으로 빌드한다(모두 공개 값이며 빌드 때 번들에 들어간다).

```bash
cd web && VITE_CHAIN_ID=test11 VITE_RPC_URL=https://rpc.test11.testnets.gno.land \
  VITE_REALM=gno.land/r/jinoosss/rc2/coo VITE_KEEPER_URL=https://keeper.example \
  VITE_SITE_ORIGIN=https://<웹 도메인> VITE_DEV_WALLET=false pnpm build
```

결과물은 `web/dist`다. 키퍼의 `COO_CORS_ORIGINS`에는 운영 origin만 넣는다. 프리뷰 빌드는 테스트 배포에 속한다([deploy-test.ko.md](deploy-test.ko.md)).

빌드는 `VITE_RPC_URL`과 `VITE_KEEPER_URL`로 Content-Security-Policy를 만들어 `dist/_headers`에 써 넣는다. `dist/_headers`에 그 줄이 있는지 확인한다. 배포한 뒤에는 Adena를 연결하고 서명과 claim을 한 번씩 해 보고, 브라우저 콘솔에 `Content Security Policy` 오류가 없는지 본다. 빌드할 때 `COO_CSP=report-only`를 주면 정책을 완화한다. 원인을 찾는 데만 쓰고, 찾은 뒤에는 정책을 켜고 다시 빌드한다. `COO_CSP=off`는 배포용 빌드에서 거부된다(preview와 `COO_ALLOW_DEV_DEFAULTS` 빌드만 허용).

### 빌드 변수

```
VITE_CHAIN_ID=test11
VITE_RPC_URL=https://rpc.test11.testnets.gno.land
VITE_KEEPER_URL=https://<키퍼 주소>
VITE_REALM=gno.land/r/jinoosss/rc2/coo
VITE_SITE_ORIGIN=https://<웹 도메인>
VITE_DEV_WALLET=false
```

- `VITE_CHAIN_ID`, `VITE_RPC_URL`, `VITE_KEEPER_URL` 중 하나라도 없으면 빌드가 실패한다. 없으면 앱이 로컬 dev 체인과 키퍼를 가리키기 때문이다. `VITE_REALM`의 기본값은 `gno.land/r/jinoosss/coo`이고, 키퍼의 `COO_REALM`과 같아야 한다. 다른 realm으로 서명한 claim은 실패한다. 웹은 이 경로에서 realm 주소(GRC20 Approve의 spender)를 계산하고, 체인이 다른 주소를 알려 주면 생성과 충전을 거부한다. 배포하지 않는 빌드(CI)는 `COO_ALLOW_DEV_DEFAULTS=1`로 로컬 기본값을 허용한다. Cloudflare 프리뷰 빌드(`WORKERS_CI=1`이고 `WORKERS_CI_BRANCH`가 `COO_PRODUCTION_BRANCH`(기본값 `chain/dev`)가 아닌 빌드)는 별도 빌드 변수를 쓰므로 빠진 변수를 경고만 한다. `VITE_DEV_WALLET=true`는 `dev`가 아닌 체인에서 항상 빌드를 실패시킨다.
- `VITE_SITE_ORIGIN`(선택, 운영에서는 권장)은 사이트의 정식 origin이다. 링크 URL과 링크 키 메시지에 항상 이 값이 들어가고, 다른 origin(PR 프리뷰, `*.workers.dev`)에서는 링크 생성·등록·복구를 막는다. 설정하지 않으면 링크가 페이지를 연 origin에 묶이므로, 프리뷰 주소에서 만든 링크는 정식 도메인에서 복구할 수 없다.
- `VITE_SITE_URL`(선택)은 링크 미리보기 이미지 URL(`og:image`)의 절대 기준 주소다. 기본값은 `VITE_SITE_ORIGIN`이다. 둘 다 없으면 이미지 URL이 상대 경로로 남아 일부 크롤러는 미리보기 이미지를 보여 주지 않는다.
- `VITE_MAX_GAS_PRICE`(선택, 없으면 배포용 빌드가 경고한다)는 앱이 지갑 트랜잭션을 보낼 최고 체인 gas 가격이다. 단위는 1000 gas당 ugnot(키퍼 `COO_MAX_GAS_PRICE`와 같다, 예: `3`). 이보다 높으면 아무것도 보내지 않고 나중에 다시 하라고 알린다. 소수점 6자리 이하의 양수가 아니면 빌드가 실패한다.
- `COO_HSTS_INCLUDE_SUBDOMAINS=true`(선택, 빌드 전용)는 `Strict-Transport-Security`에 `includeSubDomains`를 붙인다. 사이트 도메인의 모든 서브도메인이 HTTPS를 서빙할 때만 켠다. 켜면 브라우저가 1년 동안 그 모든 서브도메인에서 평문 HTTP를 거부한다.
- `VITE_DEV_WALLET`은 반드시 `false`. 키퍼 `COO_CORS_ORIGINS`에 웹 origin을 넣는다.
- 값을 바꾸면 다시 빌드해야 반영된다.

### Cloudflare Workers에 배포

`web/wrangler.jsonc`는 예시 설정이다. 이름이 `coo-web`인 Worker가 `./dist`를 정적 asset으로 내준다. 복사해서 `name`을 내 Worker 이름으로 바꾸고, 빌드한 `dist`를 `web/`에서 배포한다(wrangler는 `web/package.json`에 버전을 고정해 두었으므로 그 버전으로 배포된다).

```bash
cd web && npx wrangler deploy --config <내 설정 파일>   # web/wrangler.jsonc를 그대로 쓰면 `npx wrangler deploy`
```

검토한 커밋에서 배포하고, 체인마다 다시 빌드한다. 값이 번들에 들어가기 때문이다.

- 경로 라우팅(`history.pushState`): `web/wrangler.jsonc`의 `"not_found_handling": "single-page-application"`이 모르는 경로(`/c/…`, `/claim#…`)에 `index.html`을 주므로, 새로고침해도 클라이언트 라우트가 동작한다.
- 응답 헤더는 `web/public/_headers`에 있다(프레임 금지, `no-referrer`, HSTS, Permissions-Policy, `/assets` 장기 캐시).
- 빌드할 때 `dist/_headers`에 Content-Security-Policy를 써 넣는다(`web/src/lib/csp.ts`). 스크립트는 이 사이트에서만 불러올 수 있고(인라인 스크립트 없음), claim 화면(`/c/*`)은 Cloudflare Turnstile을 더 허용하는 별도 정책을 받는다(`_headers`가 거기서 `! Content-Security-Policy`로 사이트 정책을 떼어 낸다). 요청(`connect-src`)은 이 사이트, `VITE_RPC_URL`, `VITE_KEEPER_URL`, 토큰 로고 목록(`raw.githubusercontent.com/onbloc/gno-token-resource/main/` 아래의 읽기 전용 GET)으로만 보낼 수 있다. 이미지는 `data:` URL이나 그 목록에서도 올 수 있다. 프레임과 인라인 스타일은 claim 화면의 Turnstile만 쓸 수 있고, 프레임에 넣기, `<base>`, 폼, 플러그인은 막는다. 브라우저 localStorage에 미수령 링크 secret이 있으므로, 이 정책은 주입된 스크립트가 그 값을 보낼 곳을 좁힌다. 스크립트가 들어오지 못하게 막는 일을 대신하지는 않는다. 지갑이나 다른 도구가 막히면 `COO_CSP=report-only`(브라우저가 위반을 기록만 한다)로 빌드해 원인을 찾은 뒤, 정책을 다시 켠다. `COO_CSP=off`는 배포용 빌드에서 거부된다.

### 다른 정적 호스트

같은 일을 해 주면 어느 정적 호스트든 쓸 수 있다. `web/dist`를 내주고, 모르는 경로에는 `index.html`을 주고, `dist/_headers`의 헤더(사이트용과 `/c/*`용 Content-Security-Policy 두 가지 포함)를 보낸다. 헤더는 `_headers`를 읽는 곳(Cloudflare)에서만 적용되므로, 다른 호스트는 직접 설정해야 한다.

## 6. 첫 실행 체크리스트

1. `ConfigJSON()`: `chainId`, `feeCollector`(= treasury), 수수료, `cardLen`, `claimFee`, `sharedClaimsPerHour`가 맞는지 확인한다. `access.Admin()`이 내 키인지도 확인한다.
2. `IsKeeper(addr)`가 true이고 `KeeperURL(addr)`가 키퍼 URL이며, 키퍼의 `/v1/config`가 같은 realm을 보고하는지 확인한다.
3. 아무 계정으로(생성을 닫았다면 allowlist에 있는 계정으로) 웹에서 작은 캠페인을 만들고, 링크를 등록하고, 하나를 시크릿 창에서 열어 claim한다. 키퍼 잔고가 claim 수수료에서 가스를 뺀 만큼 늘고, 캠페인의 `feeReserve`가 수수료 하나만큼 줄어야 한다.
4. 웹 앱에서 캠페인을 종료한다(지급되지 않은 claim 수수료가 받지 않은 선물과 함께 돌아오고, 바로 Purge까지 해서 storage deposit을 돌려받는다).
5. 키퍼: `/healthz`가 200과 `status: ok`를 주고, 호스트 밖에서는 8095 포트로 키퍼에 닿지 않으며, 설정 파일에 비밀값이 없다.
6. Treasury: 수수료를 설정했다면 캠페인마다 `treasury.Balance()`가 늘어난다. manager 키로 인출한다.
   `gnokey maketx call -pkgpath gno.land/r/jinoosss/rc2/coo/treasury -func Withdraw -args g1to… -args 1000000 -args "memo" …`

## 이후 관리

| 작업                         | 호출 (따로 적지 않으면 Coo realm)                                  |
| ---------------------------- | ------------------------------------------------------------------ |
| 생성자 허용 / 제거           | `AddCreator(addr)`, `RemoveCreator(addr)`, `SetOpenCreation(bool)` |
| 서비스 수수료                | `SetFees(campaignUgnot, perGiftUgnot)`                             |
| 새 캠페인의 카드 크기        | `SetCardLength(n)` (0..4096, 기본 400; 생성자의 링크당 storage deposit, 글자당 약 100 ugnot) |
| 새 캠페인의 claim 수수료     | `SetClaimFee(ugnot)` (0..1,000,000, 기본 50,000; 기존 캠페인은 자기 수수료를 유지) |
| shared QR 시간당 한도        | `SetSharedClaimsPerHour(n)` (1..10,000, 기본 300; 모든 shared 캠페인에 바로 적용) |
| 긴급 정지                    | `SetHalted(true)` (Close, Purge, RevokeLink, Extend, SetPaused, SetGatekeeper, Sweep은 계속 동작한다) |
| 설정 파일 다시 적용          | `scripts/deploy.sh <ns> --configure-only`                          |
| 키퍼 해제                    | `scripts/register-keeper.sh --keeper g1… --unregister`             |
| 잘못 들어온 자금 회수        | `Sweep(asset, to, 0)`: 예치 합계(`ReservesJSON`)를 넘는 몫만 보낸다 |
| admin 넘기기                 | access `ProposeAdmin(addr)`, 그다음 `addr`가 서명한 `AcceptAdmin()` |
| 역할                         | access `GrantRole(id, addr)`, `RevokeRole(id, addr)`: 1 키퍼(admin 또는 governance), 2 treasury manager와 3 governance(admin) |

## 레퍼런스 배포의 릴리스

이 저장소는 체인 브랜치로 Coo의 레퍼런스 배포를 돌린다. 배포 자체와 그 비밀값은 별도의 private 배포 저장소에 있다. 이 저장소에는 배포 비밀값이 없고, 그 저장소를 깨우는 토큰만 있다.

- `main`에 병합해도 아무것도 배포되지 않는다. 검토한 `main` 커밋을 fast-forward push로 올린다. `git push origin main:chain/dev`(dev.gnoswap)를 먼저 하고, 같은 커밋을 `chain/onyx`(onyx)에 올린다.
- `chain/dev`나 `chain/onyx`에 push하면 `.github/workflows/deploy-dispatch.yml`이 배포 저장소에 `repository_dispatch`(체인, 커밋, 브랜치)를 보낸다. 시크릿 `DEPLOY_DISPATCH_TOKEN`과 변수 `DEPLOY_REPO`가 필요하다. 없으면 notice만 남기고, 배포 저장소가 다음 정기 확인 때 그 브랜치를 가져간다.
- 배포 저장소는 컨트랙트(경로는 한 번만 올릴 수 있으므로 컨트랙트가 바뀔 때마다 다음 namespace `.../rcN` 아래에), 키퍼, 웹을 배포하고, 키퍼와 웹이 쓰는 realm 경로를 갱신한다.
- 메인넷은 나중에 `chain/mainnet`의 태그에서 릴리스할 계획이다.
- 체인 브랜치 쓰기 권한을 배포 권한으로 다루고, 브랜치를 보호한다.
- `.github/workflows/secret-scan.yml`은 `main`과 `chain/**` push, 그리고 모든 pull request에서 gitleaks(`.gitleaks.toml`)를 돌린다. `config/dev-accounts.json`의 dev 키는 일부러 공개한 것이라 allowlist에 들어 있다.

직접 배포하려면 1~6절을 손으로 따라 하거나, 내가 관리하는 저장소에서 같은 방식으로 자동화한다.
