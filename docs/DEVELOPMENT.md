# AirScanner 개발 문서

빌드와 실행, macOS 권한, 코드 서명, 위젯, 코드 구조에 대한 개발자용 기록입니다. 앱 소개는
[README](../README.md)에 있습니다.

Electron + TypeScript + React로 만들었습니다. 패키징한 앱은 Wi-Fi(CoreWLAN·위치 서비스)를 앱 프로세스
안의 네이티브 모듈로 다루고, 개발 실행에서만 같은 일을 하는 작은 Swift 도우미 앱을 씁니다.

## 실행

요구 사항: macOS 13 이상(위젯은 macOS 14 이상), Node.js 22 이상, Xcode Command Line Tools(`swiftc`).
Xcode가 `/Applications/Xcode.app`에 있으면 선택 여부와 관계없이 위젯 빌드에 그 툴체인을 씁니다.

```sh
npm install
npx install-electron --no   # Electron 바이너리 내려받기(최초 1회)
npm run dev                 # 개발 모드(HMR)
```

`npm run package`를 처음 실행할 때는 네트워크가 필요합니다. electron-builder가 자체 도구(아이콘 변환,
DMG·ZIP 제작용, `~/Library/Caches/electron-builder`)를 내려받고, Electron 배포본(약 120MB,
`~/Library/Caches/electron`)도 캐시에 없으면 받습니다(`npx install-electron`이 받아 둔 것이 있으면
그대로 씁니다). 한 번 패키징에 성공한 뒤에는 네트워크 없이도 됩니다.

| 명령 | 설명 |
|---|---|
| `npm run dev` | 개발 서버와 함께 앱 실행 |
| `npm run build` / `npm start` | 프로덕션 번들 빌드 / 빌드한 번들 실행 |
| `npm test` | 단위 테스트(vitest) |
| `npm run typecheck` | 타입 검사 |
| `npm run package` | 배포용 빌드: `dist/`에 DMG·ZIP 생성. 자격 증명이 있으면 공증까지 (`package:dir`는 앱 번들만 만들고 공증하지 않음) |
| `npm run build:helper` | 개발 실행용 Swift 도우미 빌드(소스가 바뀐 경우에만 다시 빌드). 패키징한 앱에는 들어가지 않음 |
| `npm run build:wifi` | Wi-Fi(CoreWLAN·위치 서비스)를 앱 프로세스 안에서 다루는 네이티브 모듈 빌드(`resources/native/wifi.node`). `dev`·`build`·`package`가 자동으로 실행 |
| `npm run build:native` | 이웃(ARP) 표를 읽는 네이티브 모듈 빌드(`resources/native/neighbors.node`). `dev`·`build`·`package`가 자동으로 실행 |
| `npm run native:check` | 네이티브 모듈 점검: 이웃 표 모듈 자체 테스트(정상·잘린·변조된 표를 AddressSanitizer로 검사)와 로드 확인, Wi-Fi 모듈과의 요청·응답 확인 |
| `npm run build:widget` | 위젯 확장(`.appex`) 빌드 및 서명. `package`가 자동으로 실행 |
| `npm run widget:preview` | 위젯 화면을 PNG로 렌더링(`dist/widget-preview`) |
| `npm run widget:check` | 위젯 데이터 처리 자체 테스트(복호화, 키 교환, 표시 규칙) |
| `npm run build:icon` | `resources/icon.svg` → `icon.png` |

## macOS 권한

앱이 제대로 동작하려면 세 가지 시스템 권한이 관여합니다.

- **위치 서비스** — macOS는 이 권한이 있는 앱에만 SSID와 BSSID를 줍니다. 권한이 없으면
  신호·채널·보안 정보만 익명으로 표시됩니다. 패키징한 앱에서는 권한이 **AirScanner 자체**에
  부여됩니다: CoreWLAN과 위치 서비스를 앱 프로세스 안의 네이티브 모듈(`native/wifi`)이 다룹니다.
  개발 실행(`npm run dev`)만 예외로, Electron에는 권한을 요청할 설명 문구가 없어서 별도 번들인
  `AirScannerHelper.app`(도우미, `native/helper`)을 자식 프로세스로 띄워 씁니다. 도우미는 패키징한
  앱에 들어가지 않습니다. `AIRSCANNER_WIFI=module` 또는 `=helper`로 바꿔 실행해 볼 수 있습니다.
- **로컬 네트워크** — 앱이 스스로 보내는 멀티캐스트(공유기 정보를 묻는 SSDP 등)에 필요합니다.
  기기 스캔 자체는 이 권한과 무관하게 동작합니다. 2026-12-07에 macOS 27.2에서 권한이 아직
  결정되지 않은 앱으로 확인한 바로는, 앱 프로세스는 이웃(ARP) 표와 자신의 MAC 주소를 그대로 읽고
  앱이 실행한 `ping`·`dig`도 동작하며, 막히는 것은 앱 자신의 멀티캐스트 전송뿐이었습니다.
  - macOS는 MAC 주소를 앱 자신의 프로세스에만 보여 주고 앱이 실행한 도구(`arp`, `ifconfig`)에는
    가립니다. 그래서 앱은 작은 네이티브 모듈(`native/neighbors`)로 이웃 표를 프로세스 안에서 직접
    읽고, `arp` 결과와 합칩니다. 터미널에서 띄운 프로그램은 반대로 `arp` 쪽만 보입니다.
  - 그래서 터미널에서 띄운 `npm run dev`가 잘 된다고 해서 설치한 앱에서도 된다는 뜻은 아닙니다.
    기기 스캔은 패키징한 앱을 Finder에서 열어 확인하세요. 모듈을 읽지 못하는 경우에는 앱의
    실행 파일(`AirScanner.app/Contents/MacOS/AirScanner`)을 터미널에서 직접 실행하면
    `[neighbors]`나 `[wifi]`로 시작하는 경고가 출력됩니다.
- **키체인** — 저장 데이터는 키체인에 보관된 키로 암호화됩니다(Electron `safeStorage`).

### 코드 서명

빌드는 키체인에서 서명 인증서를 스스로 찾습니다(`scripts/signing.mjs`). 네이티브 모듈, 위젯 확장,
개발용 도우미, 패키징한 앱이 모두 같은 규칙으로 같은 인증서를 씁니다.

| 키체인에 있는 것 | 서명 | 결과 |
|---|---|---|
| Developer ID Application | 그 인증서 + hardened runtime + Apple 타임스탬프 | 다른 Mac에 배포할 수 있는 서명(공증은 따로 해야 함) |
| Apple Development | 그 인증서 + hardened runtime, 타임스탬프 없음 | 이 개발자의 Mac 전용. 다시 빌드해도 앱의 신원이 유지되지만 MAC 주소가 가려져 기기 화면은 동작하지 않음 |
| 없음 | ad-hoc | 빌드할 때마다 macOS가 다른 앱으로 봄 |

- 둘 다 있으면 Developer ID가 우선합니다. 다른 것을 쓰려면 `AIRSCANNER_SIGN_IDENTITY`(없으면 `CSC_NAME`)에
  인증서의 SHA-1이나 이름 일부를 주고, ad-hoc으로 빌드하려면 `-`를 줍니다. 인증서는 이름이 아니라
  SHA-1로 codesign에 넘기므로 같은 이름의 인증서가 둘 있어도(갱신 전후) 멈추지 않습니다.
- `package.json`의 `build.mac.identity`는 인증서가 없는 경우의 기본값(`-`)입니다. `npm run package`와
  `package:dir`은 `scripts/package.mjs`를 거치며, 여기서 찾은 인증서를 electron-builder에 넘깁니다.
  electron-builder를 직접 실행하면 앱은 ad-hoc, 위젯은 인증서로 서명돼 빌드가 멈춥니다(서명 팀 불일치).
- 인증서로 서명한 앱은 신원이 "앱 ID + 인증서"로 고정되므로, 키체인 접근과 위치 서비스 허용이 다시
  빌드해도 유지됩니다. ad-hoc 서명은 빌드할 때마다 다시 묻습니다.
- 새 인증서를 처음 쓸 때 `codesign`이 키체인의 서명 키에 접근하려고 로그인 암호를 묻습니다. "항상 허용"을
  눌러야 파일마다 다시 묻지 않습니다. 인증서가 "유효하지 않음"으로 나오면 Apple의 중간 인증서(WWDR G3)가
  빠진 것입니다. Xcode에 들어 있는 사본을 넣으면 됩니다:
  `security add-certificates -k ~/Library/Keychains/login.keychain-db /Applications/Xcode.app/Contents/SharedFrameworks/DVTFoundation.framework/Versions/A/Resources/AppleWWDRCA-2030.cer`
- 앱 본체의 권한 파일은 `build/entitlements.mac.plist`(JIT 두 가지와 위치 서비스), Electron 도우미
  프로세스의 것은 `build/entitlements.mac.inherit.plist`입니다. hardened runtime에서는 위치 서비스 권한이
  없으면 macOS가 묻지도 않고 거절하므로 앱 본체에 들어 있습니다.
- 위젯 확장은 electron-builder가 서명하지 않으므로 `scripts/build-widget.mjs`가 샌드박스 권한과 함께 직접
  서명합니다. 패키징할 때 위젯이 빠졌거나 서명이 깨졌거나 앱과 서명 팀이 다르면 빌드가 실패합니다.

2026-12-13에 두 인증서로 각각 서명한 빌드를 검증했습니다.

- **Developer ID Application**: `codesign --verify --deep --strict` 통과. 앱 안의 실행 파일 17개가 모두
  Developer ID로 서명됐고 hardened runtime과 Apple 타임스탬프가 붙었습니다. `spctl`은 "Unnotarized
  Developer ID"로 답합니다. 공증만 남았다는 뜻입니다.
- **Apple Development**: 같은 검증 통과. 키체인과 위치 서비스를 한 번 허용한 뒤 다시 빌드한 앱(코드
  해시가 다름)은 둘 다 묻지 않고 열렸습니다.
- Wi-Fi 스캔과 네트워크 이름, 속도 테스트 경로 조회, 로컬 네트워크 연결(TCP·UDP·멀티캐스트)은 정상입니다.
- **Apple Development 인증서로 서명한 빌드는 MAC 주소를 받지 못합니다.** 이 Mac의 MAC 주소와 이웃(ARP)
  표가 가려져 기기 화면에 이 Mac 한 대만 나옵니다. 같은 앱 사본을 놓고 서명만 바꿔 가며 잰 결과입니다:
  Developer ID 59개, Apple Development 0개, 다시 Developer ID 59개(ad-hoc도 보임). hardened runtime이나
  앱 ID, 로컬 네트워크 허용 기록과는 무관했습니다. 그래서 기기 화면까지 확인하려면 Developer ID(또는
  ad-hoc: `AIRSCANNER_SIGN_IDENTITY=- npm run package:dir`)로 서명한 빌드를 써야 합니다. 둘 다 키체인에
  있으면 빌드는 Developer ID를 고르므로 따로 할 일은 없습니다.

인증서를 받을 때 겪은 것: Xcode의 Manage Certificates에서 Developer ID Application을 만들면 계정 소유자인데도
"This operation can only be performed by the Account Holder"로 거절됐습니다(Xcode는 역할을 Admin으로
표시). 개발자 사이트(Certificates → Add → Developer ID Application)에 CSR을 올리는 방법은 됐습니다. Add
화면은 목록 화면의 "Add new certificate" 링크로 들어가야 인증서 종류가 나옵니다.

### 공증

`npm run package`(DMG·ZIP을 만드는 배포용 빌드)는 공증 자격 증명이 있으면 서명 뒤에 앱을 Apple에 보내
공증을 받고 그 결과를 앱에 붙입니다(staple). `npm run package:dir`은 이 Mac에서 써 보기 위한 빌드라서
Apple에 보내지 않습니다.

자격 증명은 저장소에 두지 않습니다. 한 번만 설정하면 됩니다.

1. App Store Connect → 사용자 및 액세스 → 통합 → App Store Connect API에서 팀 키를 만듭니다(역할은
   "제품 개발"이면 충분). 키 파일(`.p8`)은 한 번만 내려받을 수 있으므로 안전한 곳에 둡니다.
2. 키체인에 저장합니다:
   `xcrun notarytool store-credentials airscanner-notary --key <AuthKey_….p8> --key-id <키 ID> --issuer <Issuer ID>`
3. 저장소 폴더에 `electron-builder.env` 파일을 만들고 `APPLE_KEYCHAIN_PROFILE=airscanner-notary`라고 적습니다.
   이 파일은 `.gitignore`에 들어 있습니다. electron-builder가 패키징할 때 읽습니다.

환경 변수 `APPLE_API_KEY`·`APPLE_API_KEY_ID`·`APPLE_API_ISSUER`를 직접 주는 방법도 됩니다(CI 등).

그 밖에: 배포 전에 Electron fuses(`runAsNode` 등)를 끄는 것이 좋습니다(아직 하지 않음).

### 새 버전 배포

명령 하나로 시작합니다. 나머지는 GitHub Actions(`.github/workflows/release.yml`)가 합니다.

```sh
npm run release -- patch    # 1.0.0 → 1.0.1 (minor, major, 또는 1.2.0 같은 버전도 가능)
```

이 명령은 `package.json`의 버전을 올려 커밋하고, `v1.0.1` 태그를 붙여 푸시합니다(작업 폴더가 깨끗하고
`main`이 GitHub과 같아야 합니다). 태그가 올라가면 GitHub의 Mac에서 다음이 차례로 실행됩니다.

1. 타입 검사와 테스트
2. 빌드, Developer ID 서명, Apple 공증
3. Gatekeeper 확인("Notarized Developer ID"가 아니면 중단)
4. GitHub 릴리스 생성과 DMG·ZIP 첨부(릴리스 노트는 설치 안내 + 커밋에서 자동 생성)
5. Homebrew 저장소([pandora0667/homebrew-tap](https://github.com/pandora0667/homebrew-tap))의
   `Casks/airscanner.rb`에 새 버전과 체크섬 반영

진행 상황은 저장소의 Actions 탭에서 봅니다. GitHub에서 Actions → Release → "Run workflow"로 직접 실행하면
예행연습만 합니다: 공증까지 해 보고 결과물을 워크플로 아티팩트로 남길 뿐, 릴리스와 Homebrew는 건드리지 않습니다.

워크플로가 쓰는 비밀 값(저장소 Settings → Secrets and variables → Actions):

| 이름 | 내용 |
|---|---|
| `MACOS_CERTIFICATE_P12` | Developer ID Application 인증서와 개인 키(.p12)를 base64로 |
| `MACOS_CERTIFICATE_PASSWORD` | 그 .p12의 암호 |
| `APPLE_API_KEY_P8` | 공증용 App Store Connect API 키(.p8) 내용 |
| `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | 그 키의 ID와 Issuer ID |
| `TAP_DEPLOY_KEY` | `homebrew-tap` 저장소에만 쓸 수 있는 SSH 배포 키 |

인증서를 갱신하거나 API 키를 바꾸면 해당 값을 `gh secret set <이름>`으로 다시 넣습니다. 이 Mac에서 직접
만들려면 전처럼 `npm run package` 뒤에 `gh release create`와 cask 수정을 손으로 하면 됩니다.

Homebrew는 공식 저장소가 아닌 tap의 cask를 "신뢰"해야 읽습니다. `brew install --cask pandora0667/tap/airscanner`처럼
전체 이름으로 설치하면 그 과정에서 신뢰가 등록되므로 사용자는 따로 할 일이 없습니다(`brew info`·`brew audit`으로
먼저 보려면 `brew trust --cask pandora0667/tap/airscanner`가 필요).

개발용 도우미는 자신을 실행한 프로그램이 AirScanner인지 확인하지 않습니다(위치 권한을 받은
도우미를 같은 사용자의 다른 프로그램이 실행하면 Wi-Fi 이름을 읽을 수 있음). 패키징한 앱은 도우미를
쓰지 않으므로 해당하지 않습니다.

### App Store(샌드박스) 준비 상태

Mac App Store는 샌드박스가 필수입니다. 2026-12-07에 샌드박스를 건 시험 앱(ad-hoc 서명,
Finder 방식 실행)으로 확인한 결과입니다.

| 앱이 하는 일 | 샌드박스 안 |
|---|---|
| 프로세스 안에서 이웃(ARP) 표 읽기 (`native/neighbors`) | 됨 (다른 기기의 MAC 주소가 보임) |
| CoreWLAN 스캔 | 됨 (이름은 위치 권한이 있어야 나옴) |
| `ping`, `dig`(mDNS), `route`, `scutil`, `ifconfig` 실행 | 됨 |
| `ipconfig getsummary` 실행 | **안 됨**: DHCP 서버·임대 시간은 다른 방법이 필요 |
| 앱 자신의 멀티캐스트 전송 | 로컬 네트워크를 허용해야 됨 (샌드박스 밖도 같음) |

남은 일: 위젯 데이터 전달을 App Group으로 바꾸기, `ipconfig` 대체, 보고서 폴더의 보안 범위
북마크, 스토어용 빌드 설정(`mas` 타깃, 권한 파일, 프로비저닝 프로파일)과 훅의 스토어 빌드 지원.

개발 실행은 `AirScanner Dev`라는 별도 프로필(데이터 폴더·키체인 항목)을 쓰므로 설치본과
섞이지 않습니다.

## 위젯

패키징한 앱에는 데스크탑/알림 센터용 위젯(소형·중형)이 들어 있습니다(macOS 14 이상). 앱을 한 번
실행한 뒤 데스크탑을 오른쪽 클릭 → 위젯 편집에서 AirScanner를 찾아 추가합니다.

- 신호 강도·채널·링크 속도는 위젯이 CoreWLAN에서 직접 읽으므로 앱이 꺼져 있어도 표시됩니다.
- 네트워크 이름, 주변 네트워크 수, 보안 문제 수는 앱이 실행 중일 때 전달됩니다. 위젯은
  샌드박스 안에서 돌고 위치 권한이 없어 이름을 스스로 읽을 수 없으므로 앱이 스냅샷을 건넵니다.
  - 위젯이 `~/Library/Caches/AirScannerWidget/key/public.key`에 공개 키를 올리면, 앱이 그 키로
    암호화한 스냅샷을 `…/feed/wifi.sealed`에 씁니다(X25519 + AES-256-GCM). 개인 키는 위젯의
    샌드박스 컨테이너 밖으로 나가지 않습니다. 위젯은 `feed`를 읽기만 할 수 있습니다.
  - 이 암호화는 파일만 읽는 쪽(백업, 동기화, 캐시 폴더를 훑는 도구)으로부터 이름을 가립니다.
    같은 사용자 권한으로 실행되는 프로그램은 키 파일을 바꿔치기할 수 있으므로 막지 못합니다.
    서명 팀이 생기면 App Group이나 키체인 접근 그룹으로 바꾸는 것이 맞습니다.
  - 위젯이 쓰이고 있을 때만(키 파일이 최근 3일 안에 갱신됨) 기록하고, 설정 → 일반 →
    "데스크탑 위젯 업데이트"를 끄거나 앱을 종료하면 스냅샷을 삭제합니다. 데이터를 지울 때도
    삭제하며, 기능이 켜져 있으면 곧 새 스냅샷을 씁니다.
  - 앱은 방금 읽은 링크와 최근 스캔 결과만 전달합니다. 마지막 스캔이 5분(스캔 주기의 3배가 더
    길면 그 시간)보다 오래됐거나, 방금 다른 네트워크에 연결했거나, 지금 연결된 공유기를 스캔이
    아직 보지 못했다면 보안 요약은 비워 둡니다.
- 새로 고침 시점은 macOS가 정합니다(요청 간격 5분, 실제로는 보통 15~60분). 그래서 위젯에 값을
  읽은 시각이 함께 표시되고, 1시간 동안 새로 고쳐지지 않으면 이름과 요약은 스스로 사라집니다.
  앱을 종료하거나 설정을 꺼도 위젯이 다시 새로 고쳐질 때까지는(최대 1시간) 화면에 남을 수 있습니다.
- 앱을 지운 뒤에는 `~/Library/Caches/AirScannerWidget` 폴더와
  `~/Library/Containers/com.airscanner.app.widget` 폴더(위젯의 키)가 남습니다. 필요하면 직접 지웁니다.
- App Group은 서명 인증서가 있어야 쓸 수 있어 위 방식으로 대신했습니다.
- 개발 실행(`npm run dev`)에는 위젯이 없습니다. 설치한 앱의 위젯에 개발 실행의 데이터를 보내
  보려면 `AIRSCANNER_WIDGET_FEED=1`을 붙여 실행합니다.

## 구조

```
native/wifi/        CoreWLAN + 위치 서비스를 앱 프로세스 안에서 다루는 Node-API 모듈 (Objective-C)
native/helper/      같은 일을 하는 Swift 도우미 앱. 개발 실행 전용 (stdin/stdout NDJSON)
native/neighbors/   이웃(ARP) 표를 프로세스 안에서 읽는 Node-API 모듈 (C, node-gyp 없이 clang으로 빌드)과 자체 테스트
native/widget/      WidgetKit 확장: 뷰, 데이터 결합 규칙, 스냅샷 복호화, 미리보기 렌더러, 자체 테스트
src/shared/         순수 로직: IE 파서, 채널 분석, 보안 분석, 히트맵, 로밍, 연결 진단, 네트워크 감사, 서비스 목록, 다국어 문자열
src/main/           Electron 메인: 스캔 루프, 암호화 저장소, 속도 테스트, 연결 진단, 네트워크 감사, 기기·서비스 탐색, 보고서
src/preload/        렌더러에 노출하는 타입 지정 API (contextIsolation + sandbox)
src/renderer/       React UI (11개 화면)
tests/              src/shared 단위 테스트, 위젯 스냅샷 테스트(암호화, 기록·삭제 규칙, 스캐너 연동),
                    기기 스캔·연결 정보 테스트(시스템 도구와 이웃 표를 대역으로 바꿔 실행)
```

- 고급 기능(2026-12-14 추가). 모두 시스템 도구와 앱 프로세스의 소켓만 쓰고, 사용자가 시작하거나 켠 경우에만 동작합니다.
  - Wi-Fi 심층 분석: 비콘에서 802.11k/v/r, Wi-Fi 7 Multi-Link, HE Operation(BSS 색상, 6GHz 출력 등급)을 읽고
    (`src/shared/ie.ts`), 연결이 같은 네트워크의 다른 BSSID로 옮겨 가면 로밍으로 기록합니다(`src/shared/roaming.ts`,
    최근 200건, `roaming` 저장소). 1초마다의 링크 판독으로 잡기 때문에 끊긴 시간은 초 단위입니다.
  - 연결 진단(`src/main/diagnostics.ts`): 연결 모니터는 5초마다 공유기와 1.1.1.1에 ping 한 번씩(기본은 꺼짐,
    `connection-monitor` 저장소에 24시간), 인터넷이 3회 연속 답하지 않으면 끊김으로 기록하고 공유기도 답하지
    않았는지로 원인을 가릅니다. 경로 추적은 `traceroute`, DNS 비교는 `dig`를 씁니다. 속도 테스트는 전송 중에
    ping을 함께 돌려 부하 중 지연을 잽니다.
  - 네트워크 감사(`src/main/audit.ts`): 이웃 표로 ARP 스푸핑 징후, 공유기 MAC 변화, 존재하지 않는 이름에 대한
    DNS 응답, 공개 이름의 사설 주소 응답, UPnP(IGD)의 외부 주소와 포트 전달 목록, 공유기의 관리 포트를 봅니다.
    공유기가 UPnP에 답하지 않으면 포트 전달과 주소 변환 단계는 "확인 불가"로 남습니다.
  - 기기의 서비스 탐색(`src/main/probe.ts`): 마지막 스캔에서 찾은 기기에만, 흔한 TCP 포트 26개에 연결해 보고
    바로 끊습니다. 결과는 저장하지 않고, 종류 추정은 포트·이름·제조사 순으로 봅니다(`src/shared/services.ts`).
- 스캔 결과의 비콘 IE(Information Element)를 직접 파싱해 채널 점유율, 스트림 수, 이론상 최대
  속도, 정확한 보안 스위트(RSN/WPA/PMF/WPS), Wi-Fi 7의 320MHz 폭을 얻습니다.
- 외부 통신은 속도 테스트·공인 IP 조회(Cloudflare)와 보고서 이메일(SMTP)뿐입니다. 앞의 둘은
  사용자가 시작할 때만, 이메일은 사용자가 설정한 일정에 따라서만 일어납니다. 이메일은 암호화된
  연결로만 보냅니다(처음부터 TLS, 아니면 STARTTLS 필수. 서버가 지원하지 않으면 보내지 않음).
  개인정보처리방침 원문은 [`PRIVACY.md`](../PRIVACY.md)이고, 게시한 주소를 `src/main/config.ts`의
  `PRIVACY_POLICY_URL`에 넣으면 도움말에 링크가 나타납니다. 기기 스캔은 네트워크 밖으로 아무것도 보내지 않습니다. 기기 이름은
  같은 네트워크 안에 있는 DNS 서버(보통 공유기)와 mDNS에만 묻고, DNS가 외부 서버(예: 1.1.1.1)로
  설정돼 있으면 그 서버에는 묻지 않습니다.
- 기기 이름은 기기당 한 번만 묻기 때문에 Wi-Fi에서는 답을 놓치는 일이 흔하고, 잠든 기기(휴대폰)는
  아예 답하지 않습니다. 그래서 기기가 마지막으로 답한 이름을 네트워크별·MAC 주소별로 기억해 두었다가
  이번에 답이 없으면 그 이름을 보여 줍니다. 기억해 둔 이름은 기울임꼴로 표시되고, 마우스를 올리면
  "마지막으로 확인된 이름"이라고 알려 줍니다.
  - 한 MAC 주소에 IP가 여러 개 붙어 있으면(중계기 뒤의 기기, 호텔 Wi-Fi의 게이트웨이) 어느 기기인지
    구별할 수 없으므로 그 행들에는 이번에 직접 답한 이름만 보여 줍니다.
  - 네트워크당 최대 2,048개, 최근에 스캔한 네트워크 32개까지만 보관합니다. 암호화 저장소에 들어가며
    "모든 데이터 지우기"로 삭제됩니다(읽지 못해 따로 보관해 둔 `.bak` 사본도 함께 지웁니다).
- 기기 화면에서 기기에 직접 이름을 붙일 수 있습니다(연필 버튼). 사용자가 붙인 이름은 네트워크가
  아니라 MAC 주소 기준으로 보관하므로 공유기를 바꿔도 남습니다(최대 4,096개). 열 제목으로 정렬하고,
  목록을 CSV로 내보낼 수 있습니다.
- 내 네트워크 이름을 송출하는 처음 보는 액세스 포인트를 경고합니다("확인된 AP"). 보호된 네트워크에
  처음 연결하면 그때 보이는 같은 이름의 AP들을 내 장비로 기억하고(5분간), 그 뒤에 알려진 AP 옆에
  새 BSSID가 같은 이름·같은 보안으로 나타나면 보안 화면에 표시합니다. 내 장비라면 "내 장비로 확인"을
  누르면 됩니다. 알려진 AP와 주소 가운데 네 자리가 같은 것(같은 공유기의 다른 무선)은 낮은 등급으로만
  표시하고, 개방 네트워크·기업용(802.1X)·AP가 24개를 넘는 네트워크는 대상이 아닙니다. 네트워크에
  처음 연결할 때 이미 있던 가짜 AP와, 실제 AP의 BSSID를 그대로 베낀 것은 이 방법으로 잡지 못합니다.
- 신호 기록은 앱을 다시 켜도 이어집니다. 최근 1시간은 스캔마다, 그 이전은 1분에 한 번씩 24시간까지
  남기고 더 오래된 것은 버립니다(메인 프로세스와 창이 `src/shared/history.ts`의 같은 규칙을 씁니다).
  보관하는 대상은 연결했던 네트워크(마지막 연결 후 24시간)와 신호 화면에서 사용자가 고른 네트워크뿐이고,
  지나가는 이웃 네트워크의 기록은 목록에서 사라질 때 함께 버립니다. 5분마다, 그리고 종료할 때 암호화
  저장소(`signal-history`)에 쓰며 "모든 데이터 지우기"로 삭제됩니다. 1초 간격의 연결 신호(실시간
  차트)는 저장하지 않습니다.
  - 신호 화면에서 고른 네트워크(최대 6개)도 기억합니다. 범위를 벗어난 네트워크는 "범위 벗어남"으로
    표에 남아 있어서 거기서 해제할 수 있습니다(전에는 보이지 않는 채로 자리를 차지했습니다). 한 번도
    고르지 않았다면 켤 때마다 연결된 네트워크와 가장 강한 이웃 둘을 자동으로 보여 줍니다.
- 속도 테스트는 시스템이 인터넷으로 내보내는 경로를 그대로 따르므로, 유선 랜·테더링이 연결돼 있거나
  VPN이 켜져 있으면 Wi-Fi만의 수치가 아닙니다. 테스트 대상(1.1.1.1)으로 가는 경로의 인터페이스를
  확인해(VPN은 기본 경로를 그대로 두는 경우가 많아 기본 경로가 아니라 대상 경로를 봅니다) 시작 전에
  알리고, 결과에는 경로를 기록해 "결과 해석"·이전 테스트 목록·보고서에 표시합니다. Wi-Fi가 아닌 경로로
  잰 결과에는 신호·채널에 대한 조언을 붙이지 않습니다. 경고만 하며 Wi-Fi로 강제하지는 않습니다.
  라우팅 표에 드러나지 않는 방식(iCloud 비공개 릴레이, 콘텐츠 필터형 VPN)은 알아내지 못합니다.
- 히트맵은 신호(dBm) 외에 SNR과 링크 속도로도 볼 수 있고, 평면도·히트맵·측정 지점·범례를 한 장의
  PNG로, 또는 측정값 표가 붙은 PDF로 저장할 수 있습니다.
- 전체 스캔에서 이전에 없던 기기가 나오면 "새 기기" 알림을 냅니다. 설정 → 알림에서 자동 확인
  간격(15·30·60분, 기본은 꺼짐)을 정하면 앱이 스스로 스캔합니다. 배터리로 동작 중일 때는 하지 않습니다.
- 차트 색상(`src/renderer/src/styles/tokens.css`의 `--series-*`)은 라이트/다크 표면 각각에서
  색각 이상 구분도와 대비를 검증한 순서 고정 팔레트입니다. 슬롯을 바꾸면 다시 검증해야 합니다.

## 기능 정의서 대비 미구현 항목

- **AppleScript 지원**, **패킷 스니핑**
- **자동 업데이트** — 배포 채널과 서명이 정해지면 `electron-updater`로 추가할 수 있습니다.
- **피드백 채널** — `src/main/config.ts`의 `SUPPORT_EMAIL`이 비어 있어 "의견 보내기" 버튼이
  숨겨져 있습니다(진단 정보 복사는 동작).
- 예약 보고서는 앱이 실행 중일 때만 생성됩니다.
