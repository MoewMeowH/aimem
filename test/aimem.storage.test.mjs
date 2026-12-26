// 0.1.3: 원문 저장 범위 · transcript_path 없는 Codex 훅 · 날짜별 원문 파일 · 증분 색인
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { AimemStore, saveTranscript } from '../aimem.mjs';

const day1 = () => new Date('2026-12-08T09:30:00+09:00');
const day2 = () => new Date('2026-12-09T10:00:00+09:00');

async function tempRoot() {
  return mkdtemp(join(tmpdir(), 'aimem-storage-'));
}

function codexRows(turns) {
  return turns.flatMap(({ turnId, user, ai }) => [
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: turnId, item: { type: 'UserMessage', content: [{ text: user }] } } },
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: turnId, item: { type: 'AgentMessage', phase: 'final_answer', content: [{ text: ai }] } } },
  ]).map((row) => JSON.stringify(row)).join('\n') + '\n';
}

function linkOf(text, title) {
  const match = text.match(new RegExp(`${title}[\\s\\S]*?원문: \\[턴 (\\d+)\\]\\(([^)#]+)#`));
  return match ? { turn: Number(match[1]), file: match[2] } : null;
}

test('Stop in a session without any memory writes no transcript and no state', async () => {
  const root = await tempRoot();
  const transcript = join(root, 'plain.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 't1', user: '그냥 질문', ai: '그냥 답' }]));
  const result = await saveTranscript({ root, sessionId: 'plain-session', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
  assert.equal(result.skipped, 'no memory in session');
  assert.ok(!existsSync(join(root, '대화')) || (await readdir(join(root, '대화'), { recursive: true })).every((name) => !name.endsWith('.원문.md')));
  assert.ok(!existsSync(join(root, '상태', 'plain-session.json')));
});

test('first memory in a long session writes the transcript from the first turn', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: day1 });
  const transcript = join(root, 'late.jsonl');
  const early = [{ turnId: 't1', user: '처음 잡담', ai: '네' }, { turnId: 't2', user: '두 번째 잡담', ai: '네' }];
  await writeFile(transcript, codexRows(early));
  await saveTranscript({ root, sessionId: 'late-session', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });

  const recorded = await store.record({ kind: '결정', title: '늦게 나온 결정', project: '게임A', conversation_title: '늦은 결정' },
    { sessionId: 'late-session', turnId: 't3', client: 'Codex' });
  await writeFile(transcript, codexRows([...early, { turnId: 't3', user: '이제 결정하자', ai: '기록했어요' }]));
  await saveTranscript({ root, sessionId: 'late-session', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });

  const link = linkOf(await readFile(recorded.file, 'utf8'), '늦게 나온 결정');
  assert.deepEqual(link?.turn, 3);
  const original = await readFile(join(recorded.file, '..', link.file), 'utf8');
  assert.match(original, /## 턴 1[\s\S]*처음 잡담[\s\S]*## 턴 3[\s\S]*이제 결정하자/);
});

test('without transcript_path the Codex rollout is found by session_id under CODEX_HOME', async () => {
  const root = await tempRoot();
  const codexHome = await tempRoot();
  const threadId = '01a2598b-1c06-78b3-b1fa-5811cd0a445d';
  const store = new AimemStore({ root, now: day1 });
  const recorded = await store.record({ kind: '결정', title: 'Work Mode 결정', project: '게임A', conversation_title: '워크모드' },
    { sessionId: threadId, turnId: 'wm-turn', client: 'Codex' });
  const rolloutDir = join(codexHome, 'sessions', '2026', '12', '08');
  await mkdir(rolloutDir, { recursive: true });
  await writeFile(join(rolloutDir, `rollout-2026-12-08T09-30-00-${threadId}.jsonl`), codexRows([{ turnId: 'wm-turn', user: '워크모드에서 말함', ai: '반영' }]));

  const result = await saveTranscript({ root, sessionId: threadId, transcriptPath: null, cwd: root, now: day1, codexHome });
  assert.equal(result.error, undefined);
  assert.ok(result.transcriptFile);
  const link = linkOf(await readFile(recorded.file, 'utf8'), 'Work Mode 결정');
  assert.equal(link?.turn, 1);

  const missing = await saveTranscript({ root, sessionId: 'no-such-thread', transcriptPath: null, cwd: root, now: day1, codexHome });
  // 0.1.4: 기억 없는 session_id는 rollout을 찾기 전에 끝낸다.
  assert.equal(missing.skipped, 'no memory in session');
});

for (const legacy of [false, true]) {
  test(`a new day goes to a new transcript file and old links stay${legacy ? ' (0.1.2 state without turnFiles)' : ''}`, async () => {
    const root = await tempRoot();
    const transcript = join(root, 'days.jsonl');
    const turnA = { turnId: 'day-a', user: '첫날 말', ai: '첫날 답' };
    const turnB = { turnId: 'day-b', user: '둘째 날 말', ai: '둘째 날 답' };

    const first = await new AimemStore({ root, now: day1 }).record({ kind: '결정', title: '첫날 결정', project: '게임A', conversation_title: '이틀 대화' },
      { sessionId: 'days', turnId: 'day-a', client: 'Codex' });
    await writeFile(transcript, codexRows([turnA]));
    await saveTranscript({ root, sessionId: 'days', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
    if (legacy) {
      const statePath = join(root, '상태', 'days.json');
      const state = JSON.parse(await readFile(statePath, 'utf8'));
      delete state.turnFiles;
      await writeFile(statePath, JSON.stringify(state));
    }

    await new AimemStore({ root, now: day2 }).record({ kind: '결정', title: '둘째 날 결정', project: '게임A' },
      { sessionId: 'days', turnId: 'day-b', client: 'Codex' });
    await writeFile(transcript, codexRows([turnA, turnB]));
    await saveTranscript({ root, sessionId: 'days', transcriptPath: transcript, cwd: root, client: 'Codex', now: day2 });

    const conversation = await readFile(first.file, 'utf8');
    const oldLink = linkOf(conversation, '첫날 결정');
    const newLink = linkOf(conversation, '둘째 날 결정');
    assert.equal(oldLink.turn, 1);
    assert.equal(newLink.turn, 2);
    assert.notEqual(oldLink.file, newLink.file);
    assert.match(newLink.file, /_2026-12-09\.원문\.md$/);
    const oldText = await readFile(join(first.file, '..', oldLink.file), 'utf8');
    const newText = await readFile(join(first.file, '..', newLink.file), 'utf8');
    assert.match(oldText, /## 턴 1[\s\S]*첫날 말/);
    assert.doesNotMatch(oldText, /둘째 날 말/);
    assert.match(newText, /## 턴 2[\s\S]*둘째 날 말/);
    assert.doesNotMatch(newText, /첫날 말/);

    const store = new AimemStore({ root, now: day2 });
    const got = await store.get(`대화/2026-12/${newLink.file}#턴-2`);
    assert.match(got.content, /둘째 날 말/);
  });
}

function indexRows(root) {
  const database = new DatabaseSync(join(root, 'index.sqlite'), { readOnly: true });
  try {
    return database.prepare('SELECT rowid, id, file FROM items ORDER BY id').all();
  } finally {
    database.close();
  }
}

test('index keeps unchanged rows, drops rows of removed files, and stays searchable', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: day1 });
  await store.record({ kind: '결정', title: '첫 세션 결정', project: '게임A', conversation_title: '첫 세션' }, { sessionId: 'idx-a', turnId: 't1', client: 'Codex' });
  const before = indexRows(root);
  const second = await store.record({ kind: '결정', title: '둘째 세션 결정', project: '게임A', conversation_title: '둘째 세션' }, { sessionId: 'idx-b', turnId: 't1', client: 'Codex' });
  const after = indexRows(root);
  assert.equal(after.length, 2);
  const firstBefore = before[0];
  assert.equal(after.find((row) => row.id === firstBefore.id).rowid, firstBefore.rowid, 'unchanged file was reindexed');

  await rm(second.file);
  const result = await store.refreshIndex();
  assert.equal(result.removed, 1);
  assert.equal(indexRows(root).length, 1);
  const unchanged = await store.refreshIndex();
  assert.equal(unchanged.changed, 0);

  const database = new DatabaseSync(join(root, 'index.sqlite'), { readOnly: true });
  const mode = database.prepare("SELECT value FROM metadata WHERE key = 'search_mode'").get().value;
  const hit = mode === 'fts5-trigram'
    ? database.prepare("SELECT title FROM items_fts WHERE items_fts MATCH '\"첫 세션\"'").all()
    : database.prepare("SELECT title FROM items_fts WHERE title LIKE '%첫 세션%'").all();
  database.close();
  assert.equal(hit.length, 1);
});

test('an index from 0.1.2 (old files table, no index_version) is rebuilt', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: day1 });
  await store.record({ kind: '메모', title: '옛 색인 메모', project: '게임A', conversation_title: '옛 색인' }, { sessionId: 'old-idx', turnId: 't1', client: 'Codex' });
  await rm(join(root, 'index.sqlite'), { force: true });
  const old = new DatabaseSync(join(root, 'index.sqlite'));
  old.exec(`CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE files (path TEXT PRIMARY KEY, modified_ms INTEGER NOT NULL);
    CREATE TABLE items (id TEXT PRIMARY KEY, file TEXT NOT NULL, anchor TEXT, modified_ms INTEGER, kind TEXT, status TEXT, project TEXT, date TEXT, title TEXT, conversation_title TEXT, tags TEXT, supersedes TEXT, superseded_by TEXT, transcript_link TEXT, body TEXT);`);
  old.close();
  await store.refreshIndex();
  assert.equal(indexRows(root).length, 1);
});
