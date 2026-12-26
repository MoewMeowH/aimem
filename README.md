# aimem

Claude Code와 Codex가 함께 쓰는 개인용 기억 MCP 서버입니다. 대화에서 정한 방향 · 지시 · 결정 · 메모를 이 PC의 Markdown 파일로 남기고, 다음 세션에서 다시 꺼내 줍니다.

- 파일 하나(`aimem.mjs`)로 돌고, 외부 패키지가 없습니다.
- 기억은 사람이 읽고 고칠 수 있는 Markdown입니다. SQLite는 검색용 색인이라 지워도 다시 만들어집니다.
- Claude Code와 Codex에서 남긴 기억이 한 폴더에 모입니다.

## 하는 일

- **세션을 시작할 때** 프로젝트의 방향 · 지시와 최근 결정을 AI에게 넣어 줍니다.
- **요청할 때** 관련 있을 수 있는 지난 기억을 최대 3개 찾아 넘깁니다. 요청이 지난 결정과 어긋나면 AI가 작업 전에 짚어 줍니다.
- **답이 끝날 때** 기억을 남긴 세션의 대화 원문을 저장하고, 기억과 그 대화를 링크로 잇습니다.
- **결정이 바뀌면** 옛 결정을 지우지 않고 새 결정과 이어서 남깁니다.
- **팀과 나눌 때** 개인 기억에서 초안을 만들고, 확인을 받은 뒤 팀 폴더에 올립니다.

요청에 관련 기억을 붙이는 기준은 한국어로 쓴 기억에 맞춰 정했습니다. 낱말이 겹치는 정도로 찾기 때문에, 뜻은 같아도 낱말이 다르면 놓칠 수 있습니다.

## 필요한 것

- Node.js 22.13 이상
- Claude Code 또는 Codex
- 설치 프로그램은 Windows용입니다. 다른 운영체제에서는 아래 "직접 설정"을 씁니다. Windows에서만 확인했습니다.

## 설치 (Windows)

저장소를 받아 쓰는 도구에 맞는 파일을 실행합니다.

| 파일 | 대상 |
|---|---|
| `install-aimem-claude.cmd` | Claude Code |
| `install-aimem.cmd` | Codex |
| `install-aimem-both.cmd` | 둘 다 |

설치 프로그램이 바꾸는 것:

- `C:\tools\aimem`에 실행 파일을 복사합니다.
- 기억 폴더 `%USERPROFILE%\.aimem`과 설정 파일을 만듭니다.
- Claude Code의 `settings.json` · `CLAUDE.md`, Codex의 `config.toml` · `hooks.json` · `AGENTS.md`에 aimem 부분을 더합니다. 있던 설정은 그대로 두고, 고치기 전에 백업합니다.
- 바탕화면에 "aimem 기억" 바로가기를 만듭니다.

설치한 뒤:

- **Claude Code**: 다시 시작합니다.
- **Codex**: 터미널에서 `codex`를 열고 `/hooks`에서 aimem 훅 세 개를 모두 신뢰합니다. 데스크톱 앱만 써도 이 단계가 필요합니다. 신뢰하지 않은 훅은 오류 없이 건너뜁니다.

### 직접 설정

아래 명령은 넣을 설정을 화면에 보여 주기만 합니다. 나온 내용을 각 도구의 설정에 옮깁니다.

```text
node dist/aimem.mjs setup claude
node dist/aimem.mjs setup codex
```

## 쓰는 법

평소처럼 말하면 됩니다.

- "앞으로 UI는 이 방식으로 하자" → 결정으로 남깁니다.
- "그때 왜 이렇게 정했지?" → 지난 결정과 이유를 찾습니다.
- "전투 태그로 봐줘" → 태그로 찾습니다.
- "이건 중요해" → ★를 달아 시작할 때 늘 보이게 합니다.

AI가 쓰는 도구:

| 도구 | 하는 일 |
|---|---|
| `memory_record` | 기억 남기기 |
| `memory_recall` | 검색 |
| `memory_get` | 기억이나 대화 원문 전체 보기 |
| `memory_supersede` | 새 기억으로 바꾸기 (옛 기억은 남음) |
| `memory_tag` | 태그 · ★ 바꾸기 |
| `memory_share` | 팀 공유 초안 만들기 |
| `memory_publish` | 초안을 팀 폴더에 올리기 |
| `memory_remove` | 개인 기억 지우기 |

`memory_publish`와 `memory_remove`는 자동으로 허용하지 않아, 부를 때마다 확인을 받습니다.

### 기억 보기

바탕화면의 "aimem 기억"이나 아래 명령으로 브라우저에서 기억을 봅니다. 검색하고, 태그와 ★를 바꿀 수 있습니다. 이 PC에서만 열립니다.

```text
node dist/aimem.mjs view
```

## 저장 위치

```text
~/.aimem/
  방향/          프로젝트별 방향 · 지시
  대화/          결정 · 메모와 대화 원문
  공유/          팀 공유 초안
  백업/          지우기 전에 남긴 사본
  상태/          훅이 쓰는 상태 · 오류 기록
  목록.md
  config.json
  index.sqlite   검색 색인
```

팀 폴더에 올릴 때를 빼면 aimem은 기억을 다른 곳으로 보내지 않습니다. 다만 AI에게 넘긴 기억은 그 AI 서비스로 전송됩니다. 대화 원문이 그대로 저장되니 이 폴더를 공개 저장소에 올리지 마세요.

다른 폴더를 쓰려면 `AIMEM_ROOT` 환경 변수나 `--root <폴더>`를 씁니다.

### config.json

```json
{
  "이름": "홍길동",
  "팀폴더": "",
  "프로젝트": {
    "C:/work/game-a": "게임A"
  }
}
```

- `이름`: 기록에 적을 작성자 이름
- `팀폴더`: 팀이 함께 쓰는 폴더. 비우면 개인 기억만 씁니다.
- `프로젝트`: 작업 폴더에 붙일 프로젝트 이름. 없으면 폴더 이름을 씁니다.

## 시험과 빌드

```text
npm test
npm run build
```

`npm run build`는 `aimem.mjs`를 `dist/`로 복사합니다. 설치 프로그램은 `dist/aimem.mjs`를 씁니다.

## 라이선스

[MIT](LICENSE)
