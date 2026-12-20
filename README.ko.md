<h1 align="center"><img src="docs/showcase/mark.svg" alt="" width="36" height="36"> Artoday</h1>

<p align="center">
  <strong>레퍼런스 사진이나 영상 한 편으로 상품 이미지와 숏폼 영상을 만드세요.</strong><br>
  바로 쓸 수 있는 앱, 무한 캔버스, 샷 단위 편집기를 갖춘 오픈소스 AI 스튜디오.
</p>

<p align="center">
  <a href="https://github.com/eriodesign/artoday/actions/workflows/ci.yml"><img src="https://github.com/eriodesign/artoday/actions/workflows/ci.yml/badge.svg?branch=main" alt="main 브랜치 CI"></a>
  <a href="https://github.com/eriodesign/artoday/releases/latest"><img src="https://img.shields.io/github/v/release/eriodesign/artoday?color=556b12" alt="최신 릴리스"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-202712" alt="AGPL-3.0-or-later"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <strong>한국어</strong> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.de.md">Deutsch</a></p>

<p align="center">
  <a href="#빠른-시작"><strong>빠른 시작</strong></a> · <a href="INSTALL.md#ai-installation">AI로 설치</a> · <a href="#스튜디오-둘러보기">캔버스</a> · <a href="https://artoday.app">호스팅 스튜디오</a>
</p>

<a href="docs/showcase/lune.mp4"><img src="docs/showcase/lune.gif" alt="왼쪽은 따뜻한 조명의 원본 향수 5초 클립, 오른쪽은 차가운 블루 스튜디오로 배경을 바꾼 AI 편집본입니다. 두 영상 모두 물방울이 수면에 떨어집니다." width="100%"></a>

**레퍼런스 영상 · LUNE 07** &nbsp; 왼쪽이 원본, 오른쪽이 AI 편집 결과입니다. 수면의 물결과 병 바닥의 반사를 살펴보세요.

[원본 · 5초](docs/showcase/lune-source.mp4) &nbsp; / &nbsp; [사운드 포함 나란히 비교 · MP4](docs/showcase/lune.mp4) &nbsp; / &nbsp; [샷 연장 · 10초](docs/showcase/lune-extended.mp4)

<details>
<summary>두 가지 영상 프롬프트 살펴보기</summary>

두 작업 모두 위의 원본 클립을 사용합니다. 해당 영상 입력을 지원하는 모델을 선택하세요.

**장면 편집**

> 향수병과 카메라 움직임은 유지한 채 배경을 차가운 블루 톤 스튜디오로 변경해 주세요.

**샷 연장**

> 같은 샷을 자연스럽게 이어서 생성해 주세요. 카메라가 천천히 뒤로 빠지며 수면의 물결이 잔잔해집니다.

위 결과는 저장된 생성 예시이며 모델에 따라 결과가 달라질 수 있습니다. 게시 전 라벨 문구, 움직임, 컷 전환을 확인하세요.

</details>

| 스케치 렌더링 | 상품 색상 변경 | 가상 피팅 |
| :---: | :---: | :---: |
| [![선화와 렌더링된 주황색 테이블 램프](frontend/public/market/sketch_render-example.webp)](frontend/public/market/sketch_render-example.webp) | [![같은 핸드백의 파란색과 주황색 버전](frontend/public/market/product_recolor-cover.webp)](frontend/public/market/product_recolor-cover.webp) | [![빨간색 재킷과 이를 착용한 모델](frontend/public/market/outfit_series-cover.webp)](frontend/public/market/outfit_series-cover.webp) |

**레퍼런스 이미지** · 각 세트는 앱 센터에 기본 포함된 예시입니다. 직접 찍은 사진을 올리고 “구도와 금속 버클은 그대로 두고 파란 가죽만 주황색으로 바꿔 주세요.”처럼 원하는 변경 사항을 적어 보세요.

## 빠른 시작

**모델 키 없이도 바로 체험할 수 있습니다.** 데모 모드에서는 플레이스홀더 이미지, 샘플 클립, 시뮬레이션 응답으로 전체 워크플로를 둘러볼 수 있습니다. 위의 예시는 실제 모델로 생성한 결과입니다.

### 코딩 어시스턴트로 설치하기

컴퓨터에서 터미널 명령을 실행할 수 있는 코딩 어시스턴트에 아래 문장을 복사해 붙여 넣으세요.

> https://github.com/eriodesign/artoday 에서 Artoday를 받아 INSTALL.md의 AI installation 절차에 따라 로컬에 설치해 주세요. 기존 데이터는 보존하고 인증 정보는 노출하지 마세요. 데모 모드에서 /api/health와 /login을 검증한 뒤 로컬 URL, 비밀번호 파일 경로, 중지 명령을 알려 주세요. 유료 모델은 사용하지 마세요.

### 로컬 설치 프로그램

Python 3.9+가 설치된 macOS 또는 Linux에서 동작합니다. 설치 프로그램은 사용 가능한 네이티브 도구를 먼저 활용하고, 부족하면 실행 중인 Docker 엔진과 Compose v2를 사용합니다. 최초 빌드에는 인터넷 연결이 필요합니다.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
./install.sh auto
```

1. 터미널에 출력된 로그인 URL을 엽니다. 설치 프로그램이 빈 포트를 자동으로 찾고, 준비된 항목과 아직 설정되지 않은 항목(모델 키, 선택 기능 등)의 체크리스트를 표시합니다.
2. 내 컴퓨터의 `.artoday/.env` 파일에서 `ADMIN_EMAIL`과 `ADMIN_PASSWORD`를 확인하세요. 이 파일은 외부에 공유하지 마세요.
3. **앱 센터**를 열거나 새 캔버스를 만듭니다. 실제 모델을 사용하려면 `.artoday/.env`에 [SuanXi](https://suanxi.app) 또는 [직접 발급한 키](docs/providers.md)를 설정한 뒤 재시작하세요(`./install.sh stop && ./install.sh`). 실제 호출 시 비용이 발생할 수 있습니다.

URL과 미설정 항목 확인은 `./install.sh status`, 사전 요구 사항 점검은 `./install.sh doctor`, 중지는 `./install.sh stop`, 재시작은 `./install.sh`를 사용합니다. 자세한 내용은 [설치, 백업 및 업데이트 안내](INSTALL.md)를 참고하세요.

<details>
<summary>Docker 없이 네이티브로 실행하기</summary>

Go 1.24+, Node.js 22.13+ 및 npm, MySQL 8 서버와 클라이언트, Redis 6+(또는 Valkey), FFmpeg, ffprobe를 설치하세요. `./install.sh doctor`로 환경을 확인한 뒤 신규 네이티브 설치로 `./install.sh`를 실행합니다. 설치 프로그램이 머신에 격리된 데이터베이스 서비스를 직접 실행합니다.

</details>

### Docker Compose 직접 실행

Docker만 사용하는 환경에서 새로 설치할 때는 Compose v2를 사용하세요. 이 방식은 별도의 데이터 볼륨을 사용하며 호스트에 Python이 필요하지 않습니다. 기존 인스턴스는 원래 사용하던 방식 그대로 관리하세요.

```bash
git clone https://github.com/eriodesign/artoday.git
cd artoday
docker compose up -d --build --wait
docker compose logs backend
```

로그의 `first account` 줄에 표시된 초기 비밀번호를 안전하게 보관하세요. [localhost:5173/login](http://localhost:5173/login)에서 `admin@localhost`로 로그인합니다. 초기 계정은 빈 데이터베이스에서 최초 기동할 때만 생성됩니다.

<details>
<summary>포트, 모델 키 및 데이터 안전</summary>

- 5173 포트가 이미 사용 중이라면 루트 `.env`에 `WEB_PORT=5174`를 설정하고 다시 시작하세요. 서비스 상태는 `docker compose ps`로 확인할 수 있습니다.
- 실제 모델을 활성화하기 전에 초기 비밀번호를 먼저 저장하세요. `.env`가 없을 때만 `.env.example`을 `.env`로 복사하고, [프로바이더 설정](docs/providers.md)을 따라 입력한 뒤 `docker compose up -d --wait`를 실행합니다. 셸에 내보낸 환경 변수도 함께 확인하세요.
- `docker compose stop`과 `docker compose start`를 사용하세요. Compose 프로젝트 이름과 `APP_KEY`를 유지하고, 업데이트 전에 데이터베이스·스토리지·키를 백업하세요. `docker compose down -v`는 볼륨을 삭제합니다.

</details>

## 스튜디오 둘러보기

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/showcase/canvas-dark.png">
  <img src="docs/showcase/canvas-light.png" alt="하나의 상품 브리프, 이미지 생성 노드, 그리고 저장된 향수 사진 두 장을 보여 주는 Artoday 캔버스." width="100%">
</picture>

**하나의 브리프, 두 가지 시안.** 이 로컬 캔버스는 같은 프롬프트에서 생성된 두 결과물을 나란히 모아 비교합니다. 왼쪽의 부드러운 반투명 유리 질감과 오른쪽의 또렷한 그림자를 비교해 보세요. [첫 번째 사진 원본 크기로 보기](docs/showcase/lune-07.webp).

<details>
<summary>상품 사진 프롬프트 복사하기</summary>

> Square premium commercial photograph. On pale cream travertine stands one frosted olive-green glass perfume bottle with a brushed brass cap. Centered white label, exact black typography on two lines: LUNE then 07. Exactly two fresh green pears sit to its right. Long diagonal late-afternoon sunlight, translucent glass caustics, crisp contact shadows, realistic imperfections. No other type, no watermark.

레퍼런스 편집을 시도해 보려면 [저장된 스틸 이미지](docs/showcase/lune-07.webp)를 이미지 노드에 첨부하고 “배 두 개를 레몬 두 개로 바꿔 주세요. 병, 라벨, 카메라 각도와 그림자는 유지해 주세요.”라고 입력해 보세요.

</details>

- **앱으로 바로 시작.** 상품 사진을 올리고 배경 교체, 가상 피팅, 상품 상세 이미지 일괄 생성 등의 작업을 고르세요. 탭을 닫아도 서버에서 실행 중인 작업은 계속 진행됩니다.
- **캔버스에서 직접 연출.** 채팅에서 `@`로 에셋을 언급하고 에이전트가 만든 노드를 확인하세요. 마음에 드는 결과에서 분기해 바꾼 단계만 다시 실행하고, 전체 워크플로를 재사용 가능한 앱으로 저장할 수 있습니다.
- **영상을 샷 단위로 검토.** 원본과 결과물을 나란히 비교하고, 원하는 샷으로 바로 이동해 타임라인에서 컷을 정교하게 다듬으세요.
- **팀과 함께 협업.** 캔버스를 공유하고 이전 버전을 되돌아보며 PNG, PSD, PPTX, DOCX로 내보낼 수 있습니다. [API](docs/api.md)나 [MCP](mcp/README.md)로 외부 도구와도 연동할 수 있습니다.

<details>
<summary>앱 센터 미리 보기</summary>

![영상 및 이미지 워크플로가 포함된 로컬 설치 환경의 앱 센터](docs/showcase/apps.png)

</details>

## 개발

위의 사전 요구 사항을 갖춘 네이티브 체크아웃을 사용하세요. 개발 모드로 전환하기 전에 진행 중인 작업이 끝나기를 기다린 뒤 프리뷰 서비스를 중지하세요.

```bash
./install.sh dev
```

프런트엔드 수정 사항은 Vite가 자동으로 핫 리로드합니다. Go 코드를 수정한 뒤에는 `./install.sh stop` 후 `./install.sh dev`로 재시작하세요. [기여 및 테스트 안내](CONTRIBUTING.md)와 [변경 이력](CHANGELOG.md)도 함께 참고하세요.

| 구성 요소 | 구현 | 참고 문서 |
| --- | --- | --- |
| [스튜디오](frontend/) | React, TypeScript, Vite, React Flow | [캔버스 형식](docs/canvas-schema.md) |
| [API 및 워크플로 엔진](backend/) | Go, MySQL, Redis, FFmpeg | [모델 게이트웨이](docs/gateway-protocol.md) |
| [캔버스 커넥터](mcp/) | Node.js | [MCP 가이드](mcp/README.md) |

보안 취약점은 [비공개 채널](SECURITY.md)로 제보해 주세요. Artoday는 [AGPL-3.0-or-later](LICENSE) 라이선스로 배포됩니다. [서드파티 고지](NOTICE)를 확인하세요.
