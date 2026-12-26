// 0.1.1 검토에서 찾은 문제의 회귀 시험 (원문 턴 읽기 · 잠금 밖 읽기 · 턴 번호 · 팀 폴더 · 경로).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { AimemStore, saveTranscript } from '../aimem.mjs';

const fixedNow = () => new Date('2026-12-08T09:30:00+09:00');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tempRoot() {
  return mkdtemp(join(tmpdir(), 'aimem-review-'));
}

function codexRows(turns) {
  return turns.flatMap(({ turnId, user, ai }) => [
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: turnId, item: { type: 'UserMessage', content: [{ text: user }] } } },
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: turnId, item: { type: 'AgentMessage', phase: 'final_answer', content: [{ text: ai }] } } },
  ]).map((row) => JSON.stringify(row)).join('\n') + '\n';
}

// 원문 파일에서 "## 턴 N" 블록 본문을 꺼낸다 (aimem 쪽 정규식과 따로 둔다).
function turnBody(text, number) {
  const blocks = text.split(/^## 턴 /m).slice(1);
  const block = blocks.find((b) => b.startsWith(`${number}\n`));
  return block ? block.slice(String(number).length + 1) : null;
}

async function sessionWithTranscript() {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  const recorded = await store.record({
    kind: '결정', title: '전투는 실시간으로 한다', project: '게임A', conversation_title: '전투 논의',
  }, { sessionId: 'read-session', turnId: 'turn-read', client: 'Codex' });
  const transcript = join(root, 'codex.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 'turn-read', user: '보스는 패턴형으로 가자', ai: '패턴 표를 먼저 만들게요' }]));
  const saved = await saveTranscript({ root, sessionId: 'read-session', transcriptPath: transcript, cwd: join(root, '게임A'), client: 'Codex', now: fixedNow });
  assert.equal(saved.error, undefined);
  const state = JSON.parse(await readFile(join(root, '상태', 'read-session.json'), 'utf8'));
  return { root, store, recorded, state };
}

// 1. 원문 턴 읽기
test('memory_get on a transcript turn returns the user and AI text of that turn', async () => {
  const { store, state } = await sessionWithTranscript();
  const result = await store.get(`${state.transcriptFile}#턴-1`);
  assert.ok(result, 'turn not found');
  assert.match(result.content, /보스는 패턴형으로 가자/);
  assert.match(result.content, /패턴 표를 먼저 만들게요/);
});

test('memory_recall finds a word that appears only in the transcript', async () => {
  const { store } = await sessionWithTranscript();
  const result = await store.recall({ query: '패턴형' });
  assert.equal(result.items.length, 0);
  assert.ok(result.turns.length >= 1, 'transcript search returned no turns');
  assert.match(result.turns[0].excerpt, /패턴형/);
});

test('SQLite turns table stores the turn body', async () => {
  const { root } = await sessionWithTranscript();
  const database = new DatabaseSync(join(root, 'index.sqlite'), { readOnly: true });
  try {
    const row = database.prepare('SELECT body FROM turns WHERE turn_number = 1').get();
    assert.match(row?.body || '', /보스는 패턴형으로 가자/);
  } finally {
    database.close();
  }
});

// 2. 잠금 밖에서 읽고 잠금 안에서 쓰는 곳
// 다른 세션이 같은 잠금 규약(<파일>.lock)으로 쓰는 상황을 흉내 낸다: 잠금을 잡고, aimem이 읽은 뒤 기다리는 동안 파일에 항목을 넣고, 잠금을 푼다.
async function writeUnderForeignLock(file, waitMs, mutate) {
  const lock = `${file}.lock`;
  await writeFile(lock, '');
  return {
    async release() {
      await sleep(waitMs); // 이 동안 대상 작업이 파일을 읽고 잠금에서 기다린다
      await writeFile(file, mutate(await readFile(file, 'utf8')), 'utf8');
      await rm(lock, { force: true });
    },
  };
}

test('supersede does not drop an item another session wrote to the old file meanwhile', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  const old = await store.record({ kind: '결정', title: '옛 결정', project: '게임A', conversation_title: '옛 대화' },
    { sessionId: 'old-session', turnId: 't1', client: 'Codex' });

  const foreign = await writeUnderForeignLock(old.file, 1500, (text) =>
    text.replace('## 메모\n', '## 메모\n\n### 다른 세션 메모\n*id 20261208-beef · 유효 · 2026-12-08*\n'));
  const pending = store.supersede(old.id, { kind: '결정', title: '새 결정', project: '게임A', conversation_title: '새 대화' },
    { sessionId: 'new-session', turnId: 't2', client: 'Codex' });
  await foreign.release();
  await pending;

  const text = await readFile(old.file, 'utf8');
  assert.match(text, /~~옛 결정~~/);
  assert.match(text, /다른 세션 메모/, 'item written by the other session was overwritten');
});

test('Stop hook transcript linking does not drop a direction another session wrote meanwhile', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  await store.record({ kind: '방향', title: '몬스터는 40종 이하', project: '게임A', conversation_title: '규모' },
    { sessionId: 'dir-session', turnId: 'turn-dir', client: 'Codex' });
  const directionFile = join(root, '방향', '게임A.md');
  const transcript = join(root, 'dir.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 'turn-dir', user: '몬스터 수 줄이자', ai: '40종으로 잡을게요' }]));

  const foreign = await writeUnderForeignLock(directionFile, 1500, (text) =>
    text.replace('## 방향\n', '## 방향\n\n### 다른 세션 방향\n*id 20261208-beef · 유효 · 2026-12-08*\n'));
  const pending = saveTranscript({ root, sessionId: 'dir-session', transcriptPath: transcript, cwd: join(root, '게임A'), client: 'Codex', now: fixedNow });
  await foreign.release();
  const saved = await pending;

  assert.equal(saved.error, undefined);
  const text = await readFile(directionFile, 'utf8');
  assert.match(text, /원문: \[턴 1\]/);
  assert.match(text, /다른 세션 방향/, 'item written by the other session was overwritten');
});

// 4. 원문 파일이 없어진 뒤 새 턴이 오면 링크 번호와 파일 속 번호가 어긋나는지
test('after the transcript file is removed, a new turn link points at a heading that holds that turn', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  const first = await store.record({ kind: '결정', title: '첫 결정', project: '게임A', conversation_title: '번호 시험' },
    { sessionId: 'num-session', turnId: 'turn-a', client: 'Codex' });
  const transcript = join(root, 'num.jsonl');
  const turnA = { turnId: 'turn-a', user: '첫 번째 사용자 말', ai: '첫 번째 답' };
  await writeFile(transcript, codexRows([turnA]));
  await saveTranscript({ root, sessionId: 'num-session', transcriptPath: transcript, cwd: root, client: 'Codex', now: fixedNow });

  const state = JSON.parse(await readFile(join(root, '상태', 'num-session.json'), 'utf8'));
  await rm(join(root, state.transcriptFile), { force: true });

  await store.record({ kind: '결정', title: '둘째 결정', project: '게임A' }, { sessionId: 'num-session', turnId: 'turn-b', client: 'Codex' });
  await writeFile(transcript, codexRows([turnA, { turnId: 'turn-b', user: '두 번째 사용자 말', ai: '두 번째 답' }]));
  await saveTranscript({ root, sessionId: 'num-session', transcriptPath: transcript, cwd: root, client: 'Codex', now: fixedNow });

  const conversation = await readFile(first.file, 'utf8');
  const linked = Number(conversation.match(/둘째 결정[\s\S]*?원문: \[턴 (\d+)\]/)?.[1]);
  assert.ok(linked, 'second item has no transcript link');
  const original = await readFile(join(root, state.transcriptFile), 'utf8');
  assert.match(turnBody(original, linked) || '', /두 번째 사용자 말/, `link says 턴 ${linked} but that heading does not hold the turn`);
  assert.match(original, /첫 번째 사용자 말/, 'earlier turns were dropped when the transcript was rebuilt');
});

// 작은 것
test('supersede refuses a team-folder item before recording anything', async () => {
  const root = await tempRoot();
  const teamRoot = await tempRoot();
  await mkdir(join(teamRoot, '방향'), { recursive: true });
  await writeFile(join(teamRoot, '방향', '게임A.md'),
    '---\n종류: 방향\n프로젝트: 게임A\n갱신: 2026-12-08\n---\n\n# 게임A 방향 · 지시\n\n## 방향\n\n### 팀 방향\n*id 20261208-a1b2 · 유효 · 2026-12-08*\n\n## 지시\n\n## 지난 것\n');
  const store = new AimemStore({ root, now: fixedNow, teamRoot });
  await assert.rejects(store.supersede('20261208-a1b2', { kind: '방향', title: '바꾼 방향', project: '게임A' },
    { sessionId: 'team-session', turnId: 't1', client: 'Codex' }), /팀 폴더/);
  const team = await readFile(join(teamRoot, '방향', '게임A.md'), 'utf8');
  assert.doesNotMatch(team, /대체됨/);
  const recalled = await store.recall({ query: '바꾼 방향' });
  assert.equal(recalled.items.length, 0);
});

test('memory_get refuses a transcript path outside the memory folders', async () => {
  const root = await tempRoot();
  const outside = join(await tempRoot(), 'secret.md');
  await writeFile(outside, '## 턴 1\n\n비밀\n');
  const store = new AimemStore({ root, now: fixedNow });
  // 0.1.4: 폴더 밖 경로는 읽지 않고 기억 폴더 대화/ 아래에서 같은 이름을 찾는다 — 없으면 거절.
  await assert.rejects(store.get(`${outside}#턴-1`), /찾지 못했습니다/);
  await assert.rejects(store.get('../secret.md#턴-1'), /찾지 못했습니다/);
});

test('hook commands accept --root so hooks and MCP use the same memory folder', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  await store.record({ kind: '결정', title: '루트 인자 결정', project: '게임A', conversation_title: '루트' }, { sessionId: 'root-arg', turnId: 't1', client: 'Codex' });
  const env = { ...process.env };
  delete env.AIMEM_ROOT;
  const child = spawn(process.execPath, [join(process.cwd(), 'aimem.mjs'), 'hook', 'session-start', '--root', root], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.end(JSON.stringify({ cwd: join(root, '게임A') }));
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  assert.equal(await new Promise((done) => child.on('close', done)), 0);
  assert.match(JSON.parse(stdout).hookSpecificOutput.additionalContext, /루트 인자 결정/);
});
