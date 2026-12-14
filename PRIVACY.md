# AirScanner 개인정보처리방침

AirScanner는 Mac에 내장된 Wi-Fi로 주변 무선 네트워크를 분석하는 앱입니다. 계정이 없고,
개발자에게 어떤 정보도 보내지 않습니다. 아래는 앱이 다루는 정보의 전부입니다.

## 이 Mac에만 저장하는 정보

- 알려진 네트워크와 액세스 포인트(이름, BSSID, 보안 방식, 처음·마지막으로 본 시각)
- 내 네트워크의 기기(IP 주소, MAC 주소, 기기가 알려 준 이름). 네트워크별로 최근 32개 네트워크까지
- 신호 세기 기록: 연결했던 네트워크와 신호 화면에서 고른 네트워크(최대 6개)의 것만, 최근 24시간까지
- 로밍 기록(같은 네트워크의 다른 액세스 포인트로 옮겨 간 시각과 신호), 최근 200건
- 연결 모니터를 켠 경우: 공유기와 인터넷의 응답 시간 기록(최근 24시간)과 끊김 기록
- 네트워크 감사의 마지막 결과와, 네트워크별 공유기의 하드웨어 주소
- 히트맵 측정값과 평면도 이미지, 속도 테스트 기록, 알림 기록, 설정
- 예약 보고서 이메일을 쓰는 경우 SMTP 비밀번호

이 정보는 앱의 데이터 폴더에 저장되며, macOS 키체인에 보관된 키로 암호화됩니다. 사용자가
내보낸 보고서 파일(PDF·CSV·JSON)은 사용자가 고른 폴더에 암호화 없이 저장됩니다.

## 외부로 나가는 통신

- **속도 테스트, 공인 IP 조회**: 사용자가 시작할 때만 Cloudflare 서버와 통신합니다. Cloudflare는
  요청을 처리하는 과정에서 사용자의 공인 IP 주소를 알게 됩니다.
- **연결 진단**: 연결 모니터는 사용자가 켜 둔 동안에만 5초마다 Cloudflare의 1.1.1.1에 ping을
  보냅니다. 경로 추적은 사용자가 시작할 때 1.1.1.1까지의 경로를 확인하고, DNS 서버 비교는 사용자가
  시작할 때 공개 DNS 서버(Cloudflare, Google, Quad9)에 널리 알려진 이름 다섯 개를 묻습니다.
  이 서버들은 요청을 처리하는 과정에서 사용자의 공인 IP 주소를 알게 됩니다.
- **네트워크 감사**: 사용자가 시작할 때, 평소 쓰는 DNS 서버에 이름 몇 개를 묻습니다. 나머지
  점검은 공유기에만 묻습니다.
- **보고서 이메일**: 사용자가 설정한 메일 서버로, 사용자가 설정한 일정에 따라서만 보냅니다.
  암호화된 연결로만 전송합니다.
- 그 밖의 통신은 없습니다. 기기 스캔, 기기 이름 조회, 기기의 서비스 탐색은 사용자의 네트워크
  안에서만 이루어지며, 분석 데이터, 사용 통계, 오류 보고를 수집하지 않습니다.

## 권한

- **위치 서비스**: macOS는 이 권한이 있는 앱에만 Wi-Fi 네트워크 이름과 BSSID를 제공합니다.
  AirScanner는 이 목적으로만 권한을 사용하며, 위치를 요청하거나 저장하지 않습니다.
- **로컬 네트워크**: 내 네트워크의 기기와 공유기를 확인하는 데 사용합니다.
- **키체인**: 저장 데이터의 암호화 키를 보관합니다.

## 삭제

설정 → 개인정보 및 데이터 → "모든 데이터 지우기"를 누르면 저장된 정보가 모두 삭제됩니다.
앱을 지운 뒤에는 `~/Library/Application Support/AirScanner` 폴더를 지우면 됩니다.

## 문의

이 방침이나 앱의 개인정보 처리에 대해 궁금한 점은 <contact@nangman.cloud>로 보내 주세요.

---

# AirScanner Privacy Policy

AirScanner analyses nearby wireless networks with the Wi-Fi built into your Mac. It has no
account and sends nothing to its developer. This is everything the app handles.

## Kept on this Mac only

- Known networks and access points (name, BSSID, security, first and last seen)
- The devices on your network (IP address, MAC address, the name the device gave), for the 32
  networks scanned most recently
- Signal strength history, only of the networks this Mac was connected to and of those you chose on
  the Signal page (six at most), for the last 24 hours
- The roaming log (when this Mac moved to another access point of the same network, and the
  signal on both sides), the last 200 entries
- If you switch the connection monitor on: the response times of the router and the internet
  (last 24 hours) and the outages
- The last result of the network audit, and the router's hardware address for each network
- Survey measurements and floor plan images, speed test history, the activity log, settings
- The SMTP password, if you use scheduled report email

This is stored in the app's data folder, encrypted with a key held in the macOS Keychain. Report
files you export (PDF, CSV, JSON) are saved unencrypted in the folder you choose.

## What leaves your Mac

- **Speed test and public IP lookup**: contact Cloudflare's servers, only when you start them.
  Cloudflare sees your public IP address in the course of answering.
- **Diagnostics**: the connection monitor pings Cloudflare's 1.1.1.1 every 5 seconds, only while
  you have it switched on. The path trace follows the route to 1.1.1.1 when you start it, and the
  name server comparison asks public name servers (Cloudflare, Google, Quad9) for five well-known
  names when you start it. These servers see your public IP address in the course of answering.
- **Network audit**: when you start it, asks the name server you normally use for a few names.
  The other checks ask only your router.
- **Report email**: goes to the mail server you set, only on the schedule you set, and only over
  an encrypted connection.
- Nothing else. Device scans, device name lookups and the search for a device's services stay
  inside your network. No analytics, usage statistics or crash reports are collected.

## Permissions

- **Location Services**: macOS gives Wi-Fi network names and BSSIDs only to apps with this
  access. AirScanner uses it for that alone and never requests or stores your location.
- **Local Network**: used to find the devices and the router on your network.
- **Keychain**: holds the key that encrypts the stored data.

## Deleting

Settings → Privacy & Data → "Clear all data" removes everything that is stored. After deleting
the app, remove the folder `~/Library/Application Support/AirScanner`.

## Contact

Questions about this policy or how the app handles your data: <contact@nangman.cloud>.
