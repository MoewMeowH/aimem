import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';

import {
  AimemStore,
  convertClaudeRows,
  convertCodexRows,
  formatTranscript,
  renderSessionStart,
  saveTranscript,
  setupText,
  slugify,
} from '../aimem.mjs';

async function tempRoot() {
  return mkdtemp(join(tmpdir(), 'aimem-test-'));
}

const fixedNow = () => new Date('2026-12-08T09:30:00+09:00');

test('slugify removes Windows-invalid characters, limits length, and keeps Korean text', () => {
  assert.equal(slugify('전투: 방식 / 논의?'), '전투-방식-논의');
  assert.equal(slugify('가'.repeat(50)).length, 40);
});

test('records two decisions from one session in one conversation file', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow, userName: '보은' });

  const first = await store.record({
    kind: '결정',
    title: '전투는 실시간으로 한다',
    why: '한 판을 짧게 만들기 위해',
    rejected: ['턴제'],
    impact: '보스 패턴',
    project: '게임A',
    conversation_title: '전투 방식 논의',
  }, { sessionId: 'session-one', turnId: 'turn-1', client: 'Codex' });
  const second = await store.record({
    kind: '메모',
    title: '보스 시안은 공유 폴더에 있다',
    notes: ['기획/보스 폴더'],
    project: '게임A',
  }, { sessionId: 'session-one', turnId: 'turn-2', client: 'Codex' });

  assert.equal(first.file, second.file);
  const md = await readFile(first.file, 'utf8');
  assert.match(md, /## 결정/);
  assert.match(md, /전투는 실시간으로 한다/);
  assert.match(md, /## 메모/);
  assert.match(md, /보스 시안은 공유 폴더에 있다/);
  assert.doesNotMatch(md, /원문: \[턴/);

  const state = JSON.parse(await readFile(join(root, '상태', 'session-one.json'), 'utf8'));
  assert.equal(state.items.length, 2);
  assert.equal(state.items[0].turnId, 'turn-1');
});

test('records directions in the project direction file and links them from the conversation', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  const result = await store.record({
    kind: '방향',
    title: '몬스터는 40종 이하로 한다',
    why: 'Spine 성능',
    project: '게임A',
    conversation_title: '몬스터 규모 논의',
  }, { sessionId: 's-direction', turnId: 't3', client: 'Claude Code' });

  assert.equal(result.kind, '방향');
  const direction = await readFile(join(root, '방향', '게임A.md'), 'utf8');
  assert.match(direction, /## 방향[\s\S]*몬스터는 40종 이하로 한다/);
  const conversation = await readFile(result.conversationFile, 'utf8');
  assert.match(conversation, /## 방향 · 지시로 올린 것/);
  assert.match(conversation, /몬스터는 40종 이하로 한다/);
});

test('supersede keeps the old item, strikes its title, and links both items', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  const oldItem = await store.record({
    kind: '방향', title: '몬스터는 60종까지 만든다', project: '게임A', conversation_title: '초기 규모'
  }, { sessionId: 'old-session', turnId: 'old-turn', client: 'Codex' });

  const next = await store.supersede(oldItem.id, {
    kind: '방향', title: '몬스터는 40종 이하로 한다', why: '성능', project: '게임A', conversation_title: '규모 변경'
  }, { sessionId: 'new-session', turnId: 'new-turn', client: 'Codex' });

  const direction = await readFile(join(root, '방향', '게임A.md'), 'utf8');
  assert.match(direction, new RegExp(`~~몬스터는 60종까지 만든다~~[\\s\\S]*대체됨 → ${next.id}`));
  assert.match(direction, new RegExp(`${oldItem.id}번을 대체`));
  assert.match(direction, /## 지난 것/);
});

test('recall finds Korean two-character terms and excludes superseded items by default', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  const oldItem = await store.record({
    kind: '결정', title: '전투 방향은 턴제다', why: '초기 안', project: '게임A', conversation_title: '초기'
  }, { sessionId: 'r1', turnId: 't1', client: 'Codex' });
  await store.supersede(oldItem.id, {
    kind: '결정', title: '전투 방향은 실시간이다', why: '짧은 플레이', project: '게임A', conversation_title: '변경'
  }, { sessionId: 'r2', turnId: 't2', client: 'Codex' });

  const results = await store.recall({ query: '방향', project: '게임A' });
  assert.equal(results.items.length, 1);
  assert.equal(results.items[0].title, '전투 방향은 실시간이다');
  const all = await store.recall({ query: '방향', project: '게임A', include_superseded: true });
  assert.equal(all.items.length, 2);
});

test('keeps a rebuildable SQLite search index with item and transcript tables', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  await store.record({
    kind: '결정', title: 'RenderSprite 숫자 표시를 유지한다', project: '게임A', conversation_title: '표시 방식'
  }, { sessionId: 'sqlite-session', turnId: 't1', client: 'Codex' });

  const database = new DatabaseSync(join(root, 'index.sqlite'), { readOnly: true });
  const tables = database.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all().map((row) => row.name);
  assert.ok(tables.includes('items'));
  assert.ok(tables.includes('items_fts'));
  assert.ok(tables.includes('turns'));
  assert.ok(tables.includes('turns_fts'));
  assert.equal(database.prepare('SELECT count(*) AS count FROM items').get().count, 1);
  database.close();
});

test('serializes concurrent writes to the same conversation file', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  const first = await store.record({ kind: '메모', title: '시작', project: '게임A', conversation_title: '동시 기록' }, { sessionId: 'lock-session', turnId: 't0', client: 'Codex' });
  await Promise.all([
    store.record({ kind: '메모', title: '동시 기록 A', project: '게임A' }, { sessionId: 'lock-session', turnId: 't1', client: 'Codex' }),
    store.record({ kind: '메모', title: '동시 기록 B', project: '게임A' }, { sessionId: 'lock-session', turnId: 't2', client: 'Codex' }),
  ]);
  const md = await readFile(first.file, 'utf8');
  assert.match(md, /동시 기록 A/);
  assert.match(md, /동시 기록 B/);
  const state = JSON.parse(await readFile(join(root, '상태', 'lock-session.json'), 'utf8'));
  assert.equal(state.items.length, 3);
});

test('reports malformed memory headings instead of silently indexing them', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  await mkdir(join(root, '방향'), { recursive: true });
  const malformed = join(root, '방향', '깨진파일.md');
  await writeFile(malformed, '---\n종류: 방향\n프로젝트: 게임A\n---\n\n## 방향\n\n### 상태 줄이 없는 항목\n');
  const result = await store.recall({ query: '상태' });
  assert.ok(result.broken.includes(malformed));
});

test('Claude conversion keeps user, AI, and choices while removing injected system blocks', () => {
  const rows = [
    { type: 'user', timestamp: '2026-12-08T00:00:00Z', sessionId: 'claude-session', message: { content: '<system-reminder>숨김</system-reminder>실시간으로 가자' } },
    { type: 'assistant', timestamp: '2026-12-08T00:00:01Z', message: { content: [
      { type: 'text', text: '보스 패턴을 바꿔야 합니다.' },
      { type: 'tool_use', id: 'ask-1', name: 'AskUserQuestion', input: { questions: [{ question: '전투 방식은?', options: [{ label: '실시간', description: '짧음' }, { label: '턴제', description: '전략적' }] }] } }
    ] } },
    { type: 'user', timestamp: '2026-12-08T00:00:02Z', message: { content: [{ type: 'tool_result', tool_use_id: 'ask-1' }] }, toolUseResult: { answers: { '전투 방식은?': '실시간' } } },
  ];
  const converted = convertClaudeRows(rows);
  const md = formatTranscript({ ...converted, title: '전투 논의', project: '게임A', client: 'Claude Code' });
  assert.match(md, /실시간으로 가자/);
  assert.match(md, /보스 패턴을 바꿔야 합니다/);
  assert.match(md, /\*\*\[고름\] 실시간\*\*/);
  assert.doesNotMatch(md, /숨김/);
  assert.equal(converted.turns.length, 1);
  assert.equal(converted.turns[0].toolUseIds[0], 'ask-1');
});

test('Codex conversion reads only item_completed user and agent messages and joins choice replies', () => {
  const reply = '<send_user_message_question_reply>[{"questionItemId":"[\\"request_user_input_async\\",\\"call-1\\",0]","question":"색상은?","answer":"파랑"}]</send_user_message_question_reply>';
  const rows = [
    { type: 'response_item', payload: { role: 'user', content: '# AGENTS.md instructions' } },
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-a', item: { type: 'UserMessage', content: [{ text: '실제 사용자 말' }] } } },
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-a', item: { type: 'AgentMessage', phase: 'final_answer', id: 'call-1', content: [{ text: '답변' }], questions: [{ title: '색상은?', options: ['빨강', '파랑'] }] } } },
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-a', item: { type: 'UserMessage', content: [{ text: reply }] } } },
  ];
  const converted = convertCodexRows(rows);
  const md = formatTranscript({ ...converted, title: '색상 논의', project: '게임A', client: 'Codex' });
  assert.match(md, /실제 사용자 말/);
  assert.match(md, /\*\*\[고름\] 파랑\*\*/);
  assert.doesNotMatch(md, /AGENTS\.md/);
  assert.equal(converted.turns.length, 1);
  assert.equal(converted.turns[0].turnId, 'turn-a');
});

test('saveTranscript is incremental and fills the recorded item transcript link', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  const recorded = await store.record({
    kind: '결정', title: '전투는 실시간으로 한다', project: '게임A', conversation_title: '전투 논의'
  }, { sessionId: 'save-session', turnId: 'turn-save', client: 'Codex' });
  const transcript = join(root, 'codex.jsonl');
  const rows = [
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-save', item: { type: 'UserMessage', content: [{ text: '실시간으로 가자' }] } } },
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-save', item: { type: 'AgentMessage', phase: 'final_answer', content: [{ text: '반영할게요.' }] } } },
  ];
  await writeFile(transcript, rows.map(JSON.stringify).join('\n') + '\n');

  await saveTranscript({ root, sessionId: 'save-session', transcriptPath: transcript, cwd: join(root, '게임A'), client: 'Codex', now: fixedNow });
  await saveTranscript({ root, sessionId: 'save-session', transcriptPath: transcript, cwd: join(root, '게임A'), client: 'Codex', now: fixedNow });

  const state = JSON.parse(await readFile(join(root, '상태', 'save-session.json'), 'utf8'));
  const original = await readFile(join(root, state.transcriptFile), 'utf8');
  assert.equal((original.match(/## 턴 1/g) || []).length, 1);
  const conversation = await readFile(recorded.file, 'utf8');
  assert.match(conversation, /원문: \[턴 1\]/);
});

test('Stop hook turn IDs resolve to the MCP session and append turns to one transcript', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  const first = await store.record({
    kind: '결정', title: '첫 번째 결정', project: '게임A', conversation_title: '턴별 Stop 시험'
  }, { sessionId: 'thread-session', turnId: 'turn-one', client: 'Codex' });
  const second = await store.record({
    kind: '결정', title: '두 번째 결정', project: '게임A'
  }, { sessionId: 'thread-session', turnId: 'turn-two', client: 'Codex' });
  const firstTranscript = join(root, 'turn-one.jsonl');
  const secondTranscript = join(root, 'turn-two.jsonl');
  await writeFile(firstTranscript, [
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-one', item: { type: 'UserMessage', content: [{ text: '첫 번째 사용자 말' }] } } },
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-one', item: { type: 'AgentMessage', phase: 'final_answer', content: [{ text: '첫 번째 답' }] } } },
  ].map(JSON.stringify).join('\n') + '\n');
  await writeFile(secondTranscript, [
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-two', item: { type: 'UserMessage', content: [{ text: '두 번째 사용자 말' }] } } },
    { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'turn-two', item: { type: 'AgentMessage', phase: 'final_answer', content: [{ text: '두 번째 답' }] } } },
  ].map(JSON.stringify).join('\n') + '\n');

  await saveTranscript({ root, sessionId: 'turn-one', transcriptPath: firstTranscript, cwd: join(root, '게임A'), client: 'Codex', now: fixedNow });
  await saveTranscript({ root, sessionId: 'turn-two', transcriptPath: secondTranscript, cwd: join(root, '게임A'), client: 'Codex', now: fixedNow });

  const state = JSON.parse(await readFile(join(root, '상태', 'thread-session.json'), 'utf8'));
  assert.ok(state.transcriptFile);
  assert.equal(state.turnMap['turn-one'], 1);
  assert.equal(state.turnMap['turn-two'], 2);
  const transcript = await readFile(join(root, state.transcriptFile), 'utf8');
  assert.equal((transcript.match(/^## 턴 \d+$/gm) || []).length, 2);
  assert.match(transcript, /첫 번째 사용자 말/);
  assert.match(transcript, /두 번째 사용자 말/);
  const conversation = await readFile(first.file, 'utf8');
  assert.match(conversation, /첫 번째 결정[\s\S]*원문: \[턴 1\]/);
  assert.match(conversation, /두 번째 결정[\s\S]*원문: \[턴 2\]/);
  assert.equal(first.file, second.file);
});

test('SessionStart includes active directions and recent decisions and never exceeds 5000 characters', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  await store.record({ kind: '지시', title: '수치에는 시트 이름을 적는다', project: '게임A', conversation_title: '지시' }, { sessionId: 'h1', turnId: 't1', client: 'Codex' });
  for (let i = 0; i < 15; i++) {
    await store.record({ kind: '결정', title: `결정 ${i} ${'가'.repeat(400)}`, project: '게임A', conversation_title: `대화 ${i}` }, { sessionId: `h-${i + 2}`, turnId: `t-${i}`, client: 'Codex' });
  }
  const text = await renderSessionStart({ root, project: '게임A' });
  assert.match(text, /수치에는 시트 이름을 적는다/);
  assert.match(text, /## 최근 결정/);
  assert.ok(text.length <= 5000);
});

test('SessionStart CLI returns Codex hookSpecificOutput JSON', async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: fixedNow });
  await store.record({ kind: '결정', title: '시작 훅 결정', project: '게임A', conversation_title: '시작 훅' }, { sessionId: 'start-hook', turnId: 'turn-start', client: 'Codex' });
  const child = spawn(process.execPath, [join(process.cwd(), 'aimem.mjs'), 'hook', 'session-start'], {
    cwd: process.cwd(), env: { ...process.env, AIMEM_ROOT: root }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end(JSON.stringify({ cwd: join(root, '게임A'), source: 'startup' }));
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  assert.equal(code, 0, stderr);
  const output = JSON.parse(stdout);
  assert.equal(output.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(output.hookSpecificOutput.additionalContext, /시작 훅 결정/);
});

test('setupText shows global configuration without modifying user settings', () => {
  const codex = setupText('codex', 'C:/tools/aimem/aimem.mjs');
  assert.match(codex, /mcp_servers\.aimem/);
  assert.match(codex, /\/hooks/);
  assert.match(codex, /hook session-start/);
  assert.match(codex, /hook save-transcript/);
  assert.match(codex, /AGENTS\.md/);
  const claude = setupText('claude', 'C:/tools/aimem/aimem.mjs');
  assert.match(claude, /claude mcp add --scope user aimem/);
  assert.match(claude, /hook session-start/);
  assert.match(claude, /CLAUDE\.md/);
});

test('MCP stdio returns parseable JSON for initialize, record, and recall', async () => {
  const root = await tempRoot();
  const child = spawn(process.execPath, [join(process.cwd(), 'aimem.mjs'), 'serve'], {
    cwd: process.cwd(), env: { ...process.env, AIMEM_ROOT: root }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_record', arguments: { kind: '결정', title: 'integration check', project: 'test', conversation_title: 'stdio' }, _meta: { 'x-codex-turn-metadata': { session_id: 'stdio-session', turn_id: 'stdio-turn' } } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory_recall', arguments: { query: 'integration check', project: 'test' } } },
  ];
  child.stdin.end(messages.map(JSON.stringify).join('\n') + '\n');
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  assert.equal(exitCode, 0, stderr);
  const responses = stdout.trim().split('\n').map(JSON.parse);
  assert.equal(responses.length, 3);
  const id = responses[1].result.content[0].text.match(/[0-9]{8}-[0-9a-f]{4}/)?.[0];
  assert.ok(id);
  assert.match(responses[2].result.content[0].text, new RegExp(id));
});

test('installer preserves existing Codex settings and adds aimem only once', async () => {
  const root = await tempRoot();
  const codexHome = join(root, '.codex');
  const installDir = join(root, 'tools', 'aimem');
  const memoryRoot = join(root, '.aimem');
  await mkdir(codexHome, { recursive: true });
  await writeFile(join(codexHome, 'config.toml'), '[features]\nplugins = true\n', 'utf8');
  await writeFile(join(codexHome, 'hooks.json'), JSON.stringify({ hooks: {
    SessionStart: [{ hooks: [{ type: 'command', command: 'existing-hook' }] }],
    // 0.1.1 installer format — must be replaced, not kept
    Stop: [{ hooks: [{ type: 'command', command: '"C:\\Program Files\\nodejs\\node.exe" "C:\\tools\\aimem\\aimem.mjs" hook save-transcript' }] }],
  } }, null, 2), 'utf8');
  await writeFile(join(codexHome, 'AGENTS.md'), '# Existing instructions\n', 'utf8');

  const args = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(process.cwd(), 'scripts', 'install-aimem.ps1'),
    '-SourceAimem', join(process.cwd(), 'dist', 'aimem.mjs'), '-InstallDir', installDir,
    '-CodexHome', codexHome, '-MemoryRoot', memoryRoot, '-ShortcutDir', join(root, '바탕 화면'), '-Apply',
  ];
  for (let run = 0; run < 2; run++) {
    const child = spawn('powershell', args, { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    assert.equal(code, 0, stderr);
  }

  const config = await readFile(join(codexHome, 'config.toml'), 'utf8');
  assert.match(config, /\[features\][\s\S]*plugins = true/);
  assert.equal((config.match(/\[mcp_servers\.aimem\]/g) || []).length, 1);
  for (const tool of ['memory_publish', 'memory_remove']) {
    assert.equal((config.match(new RegExp(`\\[mcp_servers\\.aimem\\.tools\\.${tool}\\]\\r?\\napproval_mode = "prompt"`, 'g')) || []).length, 1, tool);
  }
  const hooks = JSON.parse(await readFile(join(codexHome, 'hooks.json'), 'utf8'));
  assert.ok(hooks.hooks.SessionStart.some((entry) => entry.hooks.some((hook) => hook.command === 'existing-hook')));
  assert.equal(hooks.hooks.SessionStart.filter((entry) => entry.hooks.some((hook) => /aimem\.mjs.*hook session-start/.test(hook.command))).length, 1);
  assert.equal(hooks.hooks.Stop.filter((entry) => entry.hooks.some((hook) => /aimem\.mjs.*hook save-transcript/.test(hook.command))).length, 1);
  assert.equal(hooks.hooks.UserPromptSubmit.filter((entry) => entry.hooks.some((hook) => /aimem\.mjs.*hook check-prompt/.test(hook.command))).length, 1);
  const agents = await readFile(join(codexHome, 'AGENTS.md'), 'utf8');
  assert.match(agents, /Existing instructions/);
  assert.equal((agents.match(/## 기억 \(aimem\)/g) || []).length, 1);
  const memoryConfig = JSON.parse(await readFile(join(memoryRoot, 'config.json'), 'utf8'));
  assert.equal(memoryConfig['이름'], process.env.USERNAME);
  assert.ok(hooks.hooks.Stop.some((entry) => entry.hooks.some((hook) => hook.command.includes(`--root "${memoryRoot}"`))));
  assert.ok(existsSync(join(installDir, 'aimem.mjs')));
  const viewerCmd = await readFile(join(installDir, 'aimem-viewer.cmd'), 'utf8');
  assert.ok(viewerCmd.includes(`"${join(installDir, 'aimem.mjs')}" view --root "${memoryRoot}"`), viewerCmd);
  assert.ok(existsSync(join(root, '바탕 화면', 'aimem 기억.lnk')));

  // Codex 0.174 on Windows runs hook commands as `powershell -NoProfile -Command <command>`.
  const sessionCommand = hooks.hooks.SessionStart.flatMap((entry) => entry.hooks).find((hook) => /hook session-start/.test(hook.command)).command;
  const hookChild = spawn('powershell', ['-NoProfile', '-Command', sessionCommand], { stdio: ['pipe', 'pipe', 'pipe'] });
  hookChild.stdin.end(JSON.stringify({ cwd: root, source: 'startup' }));
  let hookOut = '';
  let hookErr = '';
  hookChild.stdout.setEncoding('utf8').on('data', (chunk) => { hookOut += chunk; });
  hookChild.stderr.setEncoding('utf8').on('data', (chunk) => { hookErr += chunk; });
  assert.equal(await new Promise((done) => hookChild.on('close', done)), 0, hookErr);
  assert.equal(JSON.parse(hookOut).hookSpecificOutput.hookEventName, 'SessionStart');
});
