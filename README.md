# AirScanner

Mac에 내장된 Wi-Fi만으로 주변 무선 환경을 분석하는 macOS용 Wi-Fi 분석기입니다.
별도 장비 없이 어떤 네트워크가 어느 채널을 쓰는지, 신호가 어디서 약해지는지, 연결이 안전한지 확인할 수 있습니다.

![네트워크 목록과 선택한 네트워크의 세부 정보](docs/screenshots/networks.png)

## 주요 기능

- **네트워크 스캔** — 주변 네트워크의 신호 세기, 채널, 대역폭, 보안 방식, Wi-Fi 세대(Wi-Fi 4~7), 이론상 최대 속도, 채널 점유율을 한 표에서 봅니다. 2.4·5·6GHz를 모두 다룹니다.
- **신호 추적** — 연결된 네트워크는 1초마다, 고른 네트워크(최대 6개)는 스캔마다 신호를 기록해 그래프로 비교합니다. 기록은 최근 24시간까지 남고 앱을 다시 켜도 이어집니다.
- **채널 분석** — 대역별 채널 사용 현황과 혼잡도를 보여 주고, 내 공유기가 옮겨 갈 만한 채널을 추천합니다.
- **보안 점검** — 내 네트워크 이름을 흉내 내는 위장 AP(이블 트윈), 암호화되지 않았거나 오래된 암호화를 쓰는 네트워크, 처음 보는 액세스 포인트를 찾아 알려 줍니다.
- **히트맵** — 평면도 위에 지점별 신호를 기록해 커버리지 지도를 만들고, 공유기를 둘 위치를 제안합니다. PNG·PDF로 저장할 수 있습니다.
- **속도 테스트** — 다운로드·업로드 속도, 지연 시간, 지터, 패킷 손실을 재고 결과를 해석해 줍니다. 유선이나 VPN을 거친 측정이면 그렇다고 알려 줍니다.
- **연결 정보와 기기 탐색** — 현재 연결의 IP·DNS·공유기 정보와, 같은 네트워크에 있는 기기 목록(이름·IP·MAC·제조사)을 보여 줍니다. 새 기기가 나타나면 알릴 수 있습니다.
- **보고서** — 현재 상태를 PDF·CSV·JSON으로 내보내고, 정해 둔 일정에 따라 이메일로 보낼 수 있습니다.
- **위젯과 알림** — 바탕화면 위젯으로 연결 상태를 보고, 보안 문제가 생기면 알림을 받습니다.
- 한국어와 영어를 지원합니다.

## 스크린샷

| 신호 추적 | 채널 분석 |
|---|---|
| ![신호 추적](docs/screenshots/signal.png) | ![채널 분석](docs/screenshots/channels.png) |

| 보안 점검 | 히트맵 |
|---|---|
| ![보안 점검](docs/screenshots/security.png) | ![히트맵](docs/screenshots/heatmap.png) |

스크린샷에 나오는 네트워크 이름과 주소, 평면도는 모두 예시로 지어낸 것입니다.

## 요구 사항

- Apple silicon Mac, macOS 13 이상(위젯은 macOS 14 이상)
- macOS 권한: 네트워크 이름을 보려면 **위치 서비스**, 기기 탐색에는 **로컬 네트워크** 접근이 필요합니다. AirScanner는 위치를 읽거나 저장하지 않습니다(macOS가 Wi-Fi 이름을 위치 권한이 있는 앱에만 알려 주기 때문에 필요한 권한입니다).

## 설치

Homebrew로 설치합니다.

```sh
brew install --cask pandora0667/tap/airscanner
```

또는 [릴리스 페이지](https://github.com/pandora0667/AirScanner/releases/latest)에서 DMG 파일을 내려받아 `AirScanner.app`을 응용 프로그램 폴더로 옮기면 됩니다. 앱은 Apple의 공증을 받았습니다.

## 소스에서 빌드

Node.js 22 이상과 Xcode Command Line Tools가 필요합니다.

```sh
git clone https://github.com/pandora0667/AirScanner.git
cd AirScanner
npm install
npx install-electron --no   # Electron 내려받기(최초 1회)

npm run dev                 # 개발 모드로 실행
npm run package             # dist/ 에 앱(DMG·ZIP) 만들기
```

테스트는 `npm test`, 타입 검사는 `npm run typecheck`입니다.

## 개인정보

AirScanner에는 계정이 없고, 개발자에게 어떤 정보도 보내지 않습니다. 수집한 정보는 이 Mac에만, macOS 키체인에 보관된 키로 암호화해 저장합니다. 외부와 통신하는 것은 사용자가 시작한 속도 테스트와 공인 IP 조회, 사용자가 설정한 보고서 이메일뿐입니다. 자세한 내용은 [개인정보처리방침](PRIVACY.md)을 보세요.

## 문서

- [개발 문서](docs/DEVELOPMENT.md) — 빌드 명령, macOS 권한, 코드 서명, 위젯, 코드 구조
- [개인정보처리방침](PRIVACY.md)
