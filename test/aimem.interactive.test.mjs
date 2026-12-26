// 0.2.1: 대화형 Claude — Stop 때 아직 안 적힌 마지막 AI 답 · /clear 뒤 새 세션
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, utimes, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AimemStore, followClearedSession, saveTranscript } from '../aimem.mjs';

const day1 = () => new Date('2026-12-08T09:30:00+09:00');

function claudeTurn({ promptId, user, ai, toolUseId, before }) {
  const rows = [{ type: 'user', promptId, uuid: `u-${promptId}`, timestamp: '2026-12-08T00:30:00Z', message: { role: 'user', content: user } }];
  if (before) rows.push({ type: 'assistant', uuid: `b-${promptId}`, message: { content: [{ type: 'text', text: before }] } });
  if (toolUseId) {
    rows.push({ type: 'assistant', uuid: `a-${toolUseId}`, message: { content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__aimem__memory_record', input: {} }] } });
    rows.push({ type: 'user', promptId, uuid: `r-${toolUseId}`, message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok' }] } });
  }
  if (ai) rows.push({ type: 'assistant', uuid: `t-${promptId}`, message: { content: [{ type: 'text', text: ai }] } });
  return rows;
}

const jsonl = (rows) => `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;
const headings = (text) => [...text.matchAll(/^## 턴 (\d+)$/gm)].map((m) => Number(m[1]));

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'aimem-interactive-'));
  const store = new AimemStore({ root, now: day1 });
  await store.record({ kind: '메모', title: '기억', project: '게임A' }, { sessionId: 's1', toolUseId: 'toolu_1', client: 'Claude Code' });
  return { root, transcript: join(root, 'claude.jsonl') };
}

test('the last AI answer missing from the transcript at Stop is filled from last_assistant_message', async () => {
  const { root, transcript } = await setup();
  // Stop 때 기록 파일에는 마지막 AI 답 행이 아직 없다.
  await writeFile(transcript, jsonl(claudeTurn({ promptId: 'p1', user: '기억해 줘', toolUseId: 'toolu_1' })));
  const result = await saveTranscript({
    root, sessionId: 's1', transcriptPath: transcript, cwd: root, now: day1,
    promptId: 'p1', lastAssistantMessage: '기억에 남김: 기억\n\n[[icon:완료]]',
  });
  assert.equal(result.error, undefined);
  const text = await readFile(result.transcriptFile, 'utf8');
  assert.match(text, /\*\*AI\*\*\n> 기억에 남김: 기억/);
  assert.doesNotMatch(text, /icon:/);
});

test('last_assistant_message already in the transcript is not added twice', async () => {
  const { root, transcript } = await setup();
  await writeFile(transcript, jsonl(claudeTurn({ promptId: 'p1', user: '기억해 줘', toolUseId: 'toolu_1', ai: '기억에 남김: 기억' })));
  const result = await saveTranscript({
    root, sessionId: 's1', transcriptPath: transcript, cwd: root, now: day1, promptId: 'p1', lastAssistantMessage: '기억에 남김: 기억',
  });
  const text = await readFile(result.transcriptFile, 'utf8');
  assert.equal((text.match(/기억에 남김: 기억/g) || []).length, 1);
});

test('a turn written before its last rows arrived is rewritten on a later Stop, other turns untouched', async () => {
  const { root, transcript } = await setup();
  const turn1Partial = claudeTurn({ promptId: 'p1', user: '기억해 줘', before: '찾아볼게요', toolUseId: 'toolu_1' });
  await writeFile(transcript, jsonl(turn1Partial));
  const first = await saveTranscript({ root, sessionId: 's1', transcriptPath: transcript, cwd: root, now: day1 });
  assert.doesNotMatch(await readFile(first.transcriptFile, 'utf8'), /남겼어요/);
  // 다음 턴의 Stop: 턴 1의 마지막 답이 이제 적혀 있다.
  const full = [
    ...claudeTurn({ promptId: 'p1', user: '기억해 줘', before: '찾아볼게요', toolUseId: 'toolu_1', ai: '남겼어요' }),
    ...claudeTurn({ promptId: 'p2', user: '둘째 말', ai: '둘째 답' }),
  ];
  await writeFile(transcript, jsonl(full));
  const second = await saveTranscript({ root, sessionId: 's1', transcriptPath: transcript, cwd: root, now: day1 });
  const text = await readFile(second.transcriptFile, 'utf8');
  assert.deepEqual(headings(text), [1, 2]);
  assert.match(text, /## 턴 1[\s\S]*찾아볼게요[\s\S]*남겼어요[\s\S]*## 턴 2[\s\S]*둘째 답/);
  // 바뀐 게 없으면 다시 쓰지 않는다.
  const third = await saveTranscript({ root, sessionId: 's1', transcriptPath: transcript, cwd: root, now: day1 });
  assert.equal(await readFile(third.transcriptFile, 'utf8'), text);
});

async function claudeProjects() {
  const configDir = await mkdtemp(join(tmpdir(), 'aimem-claude-config-'));
  const project = join(configDir, 'projects', 'C--work');
  await mkdir(project, { recursive: true });
  const base = Date.now();
  // mtime은 순서를 정하려고 base 뒤 초 단위로 준다.
  const write = async (id, { parent, second = 0, extra = '' } = {}) => {
    const rows = [{ type: 'mode', mode: 'normal', sessionId: id }];
    if (parent) rows.push({ type: 'derived-from', v: 1, sessionId: id, sessions: [{ type: 'claude_code_session', id: parent, via: 'clear' }] });
    rows.push({ type: 'user', promptId: `p-${id}`, message: { role: 'user', content: `말 ${extra}` } });
    const path = join(project, `${id}.jsonl`);
    await writeFile(path, jsonl(rows));
    const at = (base + second * 1000) / 1000;
    await utimes(path, at, at);
  };
  return { configDir, write, since: base - 60_000 };
}

test('MCP follows /clear to the most recently written session of the clear family', async () => {
  const { configDir, write, since } = await claudeProjects();
  await write('s0', { second: 1 });
  await write('s1', { parent: 's0', second: 2 });
  await write('s2', { parent: 's1', second: 3 });
  await write('other', { parent: 'unrelated', second: 4 });
  assert.equal(await followClearedSession('s0', { configDir, since }), 's2');
  assert.equal(await followClearedSession('missing', { configDir, since }), 'missing');
});

test('after /resume back to the first session, memories go to the first session again', async () => {
  const { configDir, write, since } = await claudeProjects();
  await write('s1', { parent: 's0', second: 1 });
  await write('s0', { second: 2 });
  assert.equal(await followClearedSession('s0', { configDir, since }), 's0');
});

test('the session whose transcript has this tool call wins over a newer sibling', async () => {
  const { configDir, write, since } = await claudeProjects();
  await write('s0', { second: 1 });
  await write('mine', { parent: 's0', second: 2, extra: 'toolu_mine' });
  await write('other-window', { parent: 's0', second: 3 });
  assert.equal(await followClearedSession('s0', { configDir, since, toolUseId: 'toolu_mine' }), 'mine');
});

test('clear sessions older than the MCP process are ignored', async () => {
  const { configDir, write, since } = await claudeProjects();
  await write('s0', { second: 1 });
  await write('old', { parent: 's0', second: -3600 });
  assert.equal(await followClearedSession('s0', { configDir, since }), 's0');
  assert.equal(await followClearedSession('s0', { configDir: join(configDir, 'none'), since }), 's0');
});

test('memories recorded after /clear go to a new conversation file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aimem-interactive-'));
  const { configDir, write, since } = await claudeProjects();
  await write('s0', { second: 1 });
  const store = new AimemStore({ root, now: day1 });
  await store.record({ kind: '메모', title: '클리어 전', conversation_title: '같은 제목' }, { sessionId: await followClearedSession('s0', { configDir, since }), client: 'Claude Code' });
  await write('s1', { parent: 's0', second: 2 });
  const after = await store.record({ kind: '메모', title: '클리어 뒤', conversation_title: '같은 제목' }, { sessionId: await followClearedSession('s0', { configDir, since }), client: 'Claude Code' });
  const before = JSON.parse(await readFile(join(root, '상태', 's0.json'), 'utf8'));
  const next = JSON.parse(await readFile(join(root, '상태', 's1.json'), 'utf8'));
  assert.notEqual(before.conversationFile, next.conversationFile);
  assert.equal(join(root, next.conversationFile), after.conversationFile);
  assert.deepEqual(next.items.map((item) => item.id), [after.id]);
});

test('MCP serve: record after /clear goes to the new session, and back to the first after /resume', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aimem-interactive-'));
  const configDir = await mkdtemp(join(tmpdir(), 'aimem-claude-config-'));
  const project = join(configDir, 'projects', 'C--work');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 's0.jsonl'), jsonl([{ type: 'mode', sessionId: 's0' }]));
  const script = fileURLToPath(new URL('../aimem.mjs', import.meta.url));
  const child = spawn(process.execPath, [script, 'serve'], {
    env: { ...process.env, AIMEM_ROOT: root, CLAUDE_CODE_SESSION_ID: 's0', CLAUDE_CONFIG_DIR: configDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  const replies = async (count) => {
    while (stdout.split('\n').filter(Boolean).length < count) await new Promise((r) => setTimeout(r, 50));
  };
  const call = (id, title, toolUseId) => child.stdin.write(`${JSON.stringify({
    jsonrpc: '2.0', id, method: 'tools/call',
    params: { name: 'memory_record', arguments: { kind: '메모', title }, _meta: { 'claudecode/toolUseId': toolUseId } },
  })}\n`);
  // 서버가 뜬 뒤에 쓴 세션 기록만 따라가므로, 첫 답이 올 때까지 기다린다.
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'ping' })}\n`);
  await replies(1);
  // /clear: 새 세션 기록에 이번 도구 호출이 적혀 있다.
  await writeFile(join(project, 's1.jsonl'), jsonl([
    { type: 'derived-from', sessionId: 's1', sessions: [{ id: 's0', via: 'clear' }] },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_a', name: 'mcp__aimem__memory_record' }] } },
  ]));
  call(1, '클리어 뒤', 'toolu_a');
  await replies(2);
  // /resume s0: 처음 세션 기록에 이번 도구 호출이 적힌다.
  await writeFile(join(project, 's0.jsonl'), jsonl([
    { type: 'mode', sessionId: 's0' },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_b', name: 'mcp__aimem__memory_record' }] } },
  ]));
  call(2, '돌아온 뒤', 'toolu_b');
  await replies(3);
  child.stdin.end();
  await new Promise((r) => child.on('close', r));
  assert.doesNotMatch(stdout, /"error"/);
  const s1 = JSON.parse(await readFile(join(root, '상태', 's1.json'), 'utf8'));
  const s0 = JSON.parse(await readFile(join(root, '상태', 's0.json'), 'utf8'));
  assert.deepEqual(s1.items.map((item) => item.toolUseId), ['toolu_a']);
  assert.deepEqual(s0.items.map((item) => item.toolUseId), ['toolu_b']);
});

test('fillLastAnswer adds a short last answer found earlier in the turn, but not the previous turn answer', async () => {
  const { root, transcript } = await setup();
  await writeFile(transcript, jsonl([
    ...claudeTurn({ promptId: 'p0', user: '앞 말', ai: '앞 답' }),
    ...claudeTurn({ promptId: 'p1', user: '기억해 줘', before: '네 찾아볼게요', toolUseId: 'toolu_1' }),
  ]));
  const first = await saveTranscript({ root, sessionId: 's1', transcriptPath: transcript, cwd: root, now: day1, promptId: 'p1', lastAssistantMessage: '네' });
  assert.match(await readFile(first.transcriptFile, 'utf8'), /> 네 찾아볼게요\n\n> 네\n/);
  await writeFile(transcript, jsonl([
    ...claudeTurn({ promptId: 'p0', user: '앞 말', ai: '앞 답' }),
    ...claudeTurn({ promptId: 'p1', user: '기억해 줘', before: '네 찾아볼게요', toolUseId: 'toolu_1', ai: '네' }),
    ...claudeTurn({ promptId: 'p2', user: '도구만', toolUseId: 'toolu_2' }),
  ]));
  const second = await saveTranscript({ root, sessionId: 's1', transcriptPath: transcript, cwd: root, now: day1, promptId: 'p2', lastAssistantMessage: '네' });
  const text = await readFile(second.transcriptFile, 'utf8');
  assert.doesNotMatch(text.split('## 턴 3')[1], /\*\*AI\*\*/);
});

test('a CRLF transcript keeps CRLF when a grown turn is rewritten', async () => {
  const { root, transcript } = await setup();
  await writeFile(transcript, jsonl(claudeTurn({ promptId: 'p1', user: '기억해 줘', toolUseId: 'toolu_1' })));
  const first = await saveTranscript({ root, sessionId: 's1', transcriptPath: transcript, cwd: root, now: day1 });
  await writeFile(first.transcriptFile, (await readFile(first.transcriptFile, 'utf8')).replace(/\n/g, '\r\n'));
  await writeFile(transcript, jsonl(claudeTurn({ promptId: 'p1', user: '기억해 줘', toolUseId: 'toolu_1', ai: '남겼어요' })));
  await saveTranscript({ root, sessionId: 's1', transcriptPath: transcript, cwd: root, now: day1 });
  const text = await readFile(first.transcriptFile, 'utf8');
  assert.match(text, /남겼어요/);
  assert.doesNotMatch(text, /[^\r]\n/);
});
