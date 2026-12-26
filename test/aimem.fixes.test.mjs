// 0.1.4: 0.1.3 교차 리뷰에서 나온 문제의 회귀 시험
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { AimemStore, saveTranscript, setupText } from '../aimem.mjs';

const day1 = () => new Date('2026-12-08T09:30:00+09:00');
const day2 = () => new Date('2026-12-09T10:00:00+09:00');

async function tempRoot() {
  return mkdtemp(join(tmpdir(), 'aimem-fixes-'));
}

function codexRows(turns) {
  return turns.flatMap(({ turnId, user, ai }) => [
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: turnId, item: { type: 'UserMessage', content: [{ text: user }] } } },
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: turnId, item: { type: 'AgentMessage', phase: 'final_answer', content: [{ text: ai }] } } },
  ]).map((row) => JSON.stringify(row)).join('\n') + '\n';
}

function linkOf(text, title) {
  const match = text.match(new RegExp(`${title}[\\s\\S]*?원문: \\[턴 (\\d+)\\]\\(([^)]+)\\)`));
  return match ? { turn: Number(match[1]), link: match[2] } : null;
}

function headingCount(text, number) {
  return (text.match(new RegExp(`^## 턴 ${number}\\r?$`, 'gm')) || []).length;
}

async function runProcess(command, args, { input, env, cwd } = {}) {
  const child = spawn(command, args, { cwd, env: env || process.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.stdin.end(input ?? '');
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  return { code, stdout, stderr, pid: child.pid };
}

async function recordedSession(root, sessionId, turnId, extra = {}) {
  const store = new AimemStore({ root, now: day1, ...extra });
  const recorded = await store.record({ kind: '결정', title: `${sessionId} 결정`, project: '게임A', conversation_title: `${sessionId} 대화` },
    { sessionId, turnId, client: 'Codex' });
  return { store, recorded };
}

test('a Stop that wrote the transcript but not the state does not append the same turns again', async () => {
  const root = await tempRoot();
  await recordedSession(root, 'retry', 't1');
  const transcript = join(root, 'retry.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 't1', user: '첫 말', ai: '첫 답' }, { turnId: 't2', user: '둘째 말', ai: '둘째 답' }]));
  const statePath = join(root, '상태', 'retry.json');
  const before = await readFile(statePath, 'utf8');
  const first = await saveTranscript({ root, sessionId: 'retry', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
  // 원문만 쓰고 상태 저장 전에 끝난 것처럼 상태를 되돌린다.
  await writeFile(statePath, before);
  await saveTranscript({ root, sessionId: 'retry', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
  const text = await readFile(first.transcriptFile, 'utf8');
  assert.equal(headingCount(text, 1), 1);
  assert.equal(headingCount(text, 2), 1);
  assert.equal(headingCount(text, 3), 0);
});

test('overlapping Stops of one session give each turn one number', async () => {
  const root = await tempRoot();
  await recordedSession(root, 'overlap', 't1');
  const transcript = join(root, 'overlap.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 't1', user: '말 1', ai: '답 1' }]));
  await saveTranscript({ root, sessionId: 'overlap', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
  await writeFile(transcript, codexRows([1, 2, 3, 4].map((n) => ({ turnId: `t${n}`, user: `말 ${n}`, ai: `답 ${n}` }))));
  const results = await Promise.all([1, 2, 3].map(() => saveTranscript({ root, sessionId: 'overlap', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 })));
  for (const result of results) assert.equal(result.error, undefined);
  const text = await readFile(results[0].transcriptFile, 'utf8');
  for (const n of [1, 2, 3, 4]) assert.equal(headingCount(text, n), 1, `턴 ${n}`);
  assert.equal(headingCount(text, 5), 0);
  const state = JSON.parse(await readFile(join(root, '상태', 'overlap.json'), 'utf8'));
  assert.deepEqual(Object.values(state.turnMap).sort(), [1, 2, 3, 4]);
});

test('two sessions with the same title on the same day get separate conversation files', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: day1 });
  const input = { kind: '결정', project: '게임A', conversation_title: '같은 제목' };
  const [a, b] = await Promise.all([
    store.record({ ...input, title: '세션 A 결정' }, { sessionId: 'same-a', turnId: 'a1' }),
    store.record({ ...input, title: '세션 B 결정' }, { sessionId: 'same-b', turnId: 'b1' }),
  ]);
  assert.notEqual(a.conversationFile, b.conversationFile);
  assert.match(await readFile(a.conversationFile, 'utf8'), /세션 A 결정/);
  assert.match(await readFile(b.conversationFile, 'utf8'), /세션 B 결정/);
});

test('a duplicated id breaks only its file in the index and record warns instead of failing', async () => {
  const root = await tempRoot();
  const { store, recorded } = await recordedSession(root, 'dup', 'd1');
  const text = await readFile(recorded.file, 'utf8');
  const copy = join(root, '대화', '2026-12', 'copied.md');
  await writeFile(copy, text);
  const result = await store.record({ kind: '결정', title: '복사 뒤 결정', project: '게임A' }, { sessionId: 'dup-2', turnId: 'd2' });
  assert.match(result.message, /기억에 남김/);
  assert.match(result.message, /주의: 색인에 넣지 못한 파일/);
  const database = new DatabaseSync(join(root, 'index.sqlite'));
  try {
    const titles = database.prepare('SELECT title FROM items').all().map((row) => row.title);
    assert.ok(titles.includes('복사 뒤 결정'));
    assert.ok(titles.includes('dup 결정'));
  } finally { database.close(); }
});

test('memory_get accepts the transcript link exactly as written in a memory', async () => {
  const root = await tempRoot();
  const { store, recorded } = await recordedSession(root, 'links', 't1');
  await store.record({ kind: '방향', title: '방향 링크', project: '게임A' }, { sessionId: 'links', turnId: 't1' });
  const transcript = join(root, 'links.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 't1', user: '링크 말', ai: '링크 답' }]));
  await saveTranscript({ root, sessionId: 'links', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
  const fromConversation = linkOf(await readFile(recorded.file, 'utf8'), 'links 결정');
  const fromDirection = linkOf(await readFile(join(root, '방향', '게임A.md'), 'utf8'), '방향 링크');
  assert.ok(fromDirection.link.startsWith('../대화/'));
  for (const { link } of [fromConversation, fromDirection]) {
    const turn = await store.get(link);
    assert.match(turn?.content || '', /링크 말/);
  }
});

test('memory_get tells when a memory has no transcript link yet, and shows the link after Stop', async () => {
  const root = await tempRoot();
  const { store, recorded } = await recordedSession(root, 'nolink', 't1');
  assert.match((await store.get(recorded.id)).transcript, /원문 없음/);
  const transcript = join(root, 'nolink.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 't1', user: '말', ai: '답' }]));
  await saveTranscript({ root, sessionId: 'nolink', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
  assert.match((await store.get(recorded.id)).transcript, /원문: \[턴 1\]/);
});

test('Stop keeps team-folder items in the index', async () => {
  const root = await tempRoot();
  const team = await tempRoot();
  const teamStore = new AimemStore({ root: team, now: day1 });
  await teamStore.record({ kind: '방향', title: '팀 방향', project: '게임A' }, { sessionId: 'team', turnId: 'x' });
  await writeFile(join(root, 'config.json'), JSON.stringify({ 이름: '나', 팀폴더: team, 프로젝트: {} }));
  await recordedSession(root, 'with-team', 't1', { teamRoot: team });
  const transcript = join(root, 'team.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 't1', user: '말', ai: '답' }]));
  await saveTranscript({ root, sessionId: 'with-team', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
  const database = new DatabaseSync(join(root, 'index.sqlite'));
  try {
    assert.ok(database.prepare('SELECT title FROM items').all().some((row) => row.title === '팀 방향'));
  } finally { database.close(); }
});

test('a Stop with nothing new does not rewrite the conversation or item files', async () => {
  const root = await tempRoot();
  const { recorded } = await recordedSession(root, 'quiet', 't1');
  const transcript = join(root, 'quiet.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 't1', user: '말', ai: '답' }]));
  const first = await saveTranscript({ root, sessionId: 'quiet', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
  const before = [(await stat(recorded.file)).mtimeMs, (await stat(first.transcriptFile)).mtimeMs];
  await new Promise((r) => setTimeout(r, 50));
  await saveTranscript({ root, sessionId: 'quiet', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
  assert.deepEqual([(await stat(recorded.file)).mtimeMs, (await stat(first.transcriptFile)).mtimeMs], before);
});

test('when session_id is a turn id, the rollout is found through the session that recorded that turn', async () => {
  const root = await tempRoot();
  const codexHome = await tempRoot();
  const threadId = '01a2598b-1c06-78b3-b1fa-5811cd0a4400';
  const { recorded } = await recordedSession(root, threadId, 'desk-turn-1');
  const dir = join(codexHome, 'sessions', '2026', '12', '08');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `rollout-2026-12-08T09-30-00-${threadId}.jsonl`), codexRows([{ turnId: 'desk-turn-1', user: '데스크톱 말', ai: '데스크톱 답' }]));
  const result = await saveTranscript({ root, sessionId: 'desk-turn-1', transcriptPath: null, cwd: root, now: day1, codexHome });
  assert.equal(result.error, undefined);
  assert.ok(result.transcriptFile);
  assert.equal(linkOf(await readFile(recorded.file, 'utf8'), `${threadId} 결정`)?.turn, 1);
});

test('transcript front matter keeps the conversation project even when it has a colon', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: day1 });
  await store.record({ kind: '결정', title: '콜론 결정', project: '게임: 외전', conversation_title: '콜론' }, { sessionId: 'colon', turnId: 't1' });
  const transcript = join(root, 'colon.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 't1', user: '콜론 말', ai: '콜론 답' }]));
  await saveTranscript({ root, sessionId: 'colon', transcriptPath: transcript, cwd: join(root, 'elsewhere'), client: 'Codex', now: day1 });
  const found = await store.recall({ query: '콜론 말', project: '게임: 외전' });
  assert.equal(found.turns.length, 1);
});

test('transcripts saved with CRLF line endings are still readable and searchable', async () => {
  const root = await tempRoot();
  const { store } = await recordedSession(root, 'crlf', 't1');
  const transcript = join(root, 'crlf.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 't1', user: '윈도우 줄바꿈', ai: '답' }]));
  const saved = await saveTranscript({ root, sessionId: 'crlf', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
  await writeFile(saved.transcriptFile, (await readFile(saved.transcriptFile, 'utf8')).replace(/\n/g, '\r\n'));
  const name = relative(root, saved.transcriptFile);
  assert.match((await store.get(`${name}#턴-1`))?.content || '', /윈도우 줄바꿈/);
  assert.equal((await store.recall({ query: '윈도우 줄바꿈' })).turns.length, 1);
});

test('supersede refuses an item that is already superseded and records nothing', async () => {
  const root = await tempRoot();
  const { store, recorded } = await recordedSession(root, 'twice', 't1');
  const first = await store.supersede(recorded.id, { kind: '결정', title: '첫 대체' }, { sessionId: 'twice', turnId: 't2' });
  assert.match(first.message, /첫 대체/);
  await assert.rejects(store.supersede(recorded.id, { kind: '결정', title: '두 번째 대체' }, { sessionId: 'twice', turnId: 't3' }), /이미 대체된/);
  const { items } = await store.recall({ query: '두 번째 대체', include_superseded: true });
  assert.equal(items.length, 0);
});

test('setupText prints hook commands in the installed form', () => {
  const codex = setupText('codex', 'C:\\tools\\aimem\\aimem.mjs', 'C:\\Users\\me\\.aimem');
  assert.match(codex, /"command": "node \\"C:\/tools\/aimem\/aimem\.mjs\\" hook session-start --root \\"C:\/Users\/me\/\.aimem\\""/);
  assert.match(codex, /hook save-transcript --root/);
  assert.match(codex, /AIMEM_ROOT = "C:\/Users\/me\/\.aimem"/);
  const hooksJson = codex.slice(codex.indexOf('{'), codex.indexOf('\n}\n') + 2);
  assert.doesNotThrow(() => JSON.parse(hooksJson));
});

test('a lock left by a process that no longer exists is cleared without waiting 30 seconds', async () => {
  const root = await tempRoot();
  const { store } = await recordedSession(root, 'stale', 't1');
  const dead = await runProcess(process.execPath, ['-e', '']);
  const conversation = join(root, JSON.parse(await readFile(join(root, '상태', 'stale.json'), 'utf8')).conversationFile);
  await writeFile(`${conversation}.lock`, String(dead.pid));
  const started = Date.now();
  await store.record({ kind: '결정', title: '잠금 뒤 결정', project: '게임A' }, { sessionId: 'stale', turnId: 't2' });
  assert.ok(Date.now() - started < 3000, `${Date.now() - started}ms`);
  assert.match(await readFile(conversation, 'utf8'), /잠금 뒤 결정/);
});

test('a deleted transcript file of an earlier day is written again with its own turns', async () => {
  const root = await tempRoot();
  await recordedSession(root, 'days', 't1');
  const transcript = join(root, 'days.jsonl');
  const turn1 = { turnId: 't1', user: '첫날 말', ai: '첫날 답' };
  await writeFile(transcript, codexRows([turn1]));
  const first = await saveTranscript({ root, sessionId: 'days', transcriptPath: transcript, cwd: root, client: 'Codex', now: day1 });
  await writeFile(transcript, codexRows([turn1, { turnId: 't2', user: '둘째날 말', ai: '둘째날 답' }]));
  const second = await saveTranscript({ root, sessionId: 'days', transcriptPath: transcript, cwd: root, client: 'Codex', now: day2 });
  assert.notEqual(first.transcriptFile, second.transcriptFile);
  await rm(first.transcriptFile);
  await saveTranscript({ root, sessionId: 'days', transcriptPath: transcript, cwd: root, client: 'Codex', now: day2 });
  const restored = await readFile(first.transcriptFile, 'utf8');
  assert.equal(headingCount(restored, 1), 1);
  assert.doesNotMatch(restored, /둘째날 말/);
  assert.match(restored, /날짜: 2026-12-08/);
  assert.equal(headingCount(await readFile(second.transcriptFile, 'utf8'), 2), 1);
});

test('the Stop hook command run through PowerShell receives stdin and saves the transcript', { skip: process.platform !== 'win32' }, async () => {
  const root = await tempRoot();
  const { recorded } = await recordedSession(root, 'ps-stop', 't1');
  const transcript = join(root, 'ps.jsonl');
  await writeFile(transcript, codexRows([{ turnId: 't1', user: '파워셸 말', ai: '파워셸 답' }]));
  const command = `node "${join(process.cwd(), 'aimem.mjs')}" hook save-transcript --root "${root}"`;
  const input = JSON.stringify({ session_id: 'ps-stop', turn_id: 't1', transcript_path: transcript, cwd: join(root, '게임A'), hook_event_name: 'Stop' });
  const result = await runProcess('powershell', ['-NoProfile', '-Command', command], { input });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(linkOf(await readFile(recorded.file, 'utf8'), 'ps-stop 결정')?.turn, 1);
  assert.ok(!existsSync(join(root, '상태', 'errors.log')));
});

test('installer removes only aimem hooks from a shared entry and warns about a different MCP memory folder', { skip: process.platform !== 'win32' }, async () => {
  const root = await tempRoot();
  const codexHome = join(root, '.codex');
  const memoryRoot = join(root, '.aimem');
  await mkdir(codexHome, { recursive: true });
  await writeFile(join(codexHome, 'config.toml'), "[mcp_servers.aimem]\ncommand = 'node'\nargs = ['x.mjs', 'serve']\n\n[mcp_servers.aimem.env]\nAIMEM_ROOT = 'D:\\other'\n", 'utf8');
  await writeFile(join(codexHome, 'hooks.json'), JSON.stringify({ hooks: {
    Stop: [{ hooks: [
      { type: 'command', command: 'node "C:\\old\\aimem.mjs" hook save-transcript' },
      { type: 'command', command: 'other-stop-hook' },
    ] }],
  } }), 'utf8');
  const result = await runProcess('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(process.cwd(), 'scripts', 'install-aimem.ps1'),
    '-SourceAimem', join(process.cwd(), 'aimem.mjs'), '-InstallDir', join(root, 'tools'), '-CodexHome', codexHome, '-MemoryRoot', memoryRoot, '-ShortcutDir', join(root, 'desktop'), '-Apply']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout + result.stderr, /D:\\other/);
  const config = await readFile(join(codexHome, 'config.toml'), 'utf8');
  assert.match(config, /AIMEM_ROOT = 'D:\\other'/, 'existing aimem settings are kept');
  assert.match(config, /\[mcp_servers\.aimem\.tools\.memory_publish\]\r?\napproval_mode = "prompt"[\s\S]*\[mcp_servers\.aimem\.tools\.memory_remove\]\r?\napproval_mode = "prompt"/);
  const hooks = JSON.parse(await readFile(join(codexHome, 'hooks.json'), 'utf8'));
  const commands = hooks.hooks.Stop.flatMap((entry) => entry.hooks.map((hook) => hook.command));
  assert.ok(commands.includes('other-stop-hook'));
  assert.equal(commands.filter((command) => /aimem\.mjs/.test(command)).length, 1);
  assert.ok(commands.some((command) => command.includes(`--root "${memoryRoot}"`)));
});
