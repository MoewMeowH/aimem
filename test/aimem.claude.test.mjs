// 0.2.0: Claude Code 지원 — 턴 키(promptId) · /compact 요약 제외 · Claude 설치 · Git Bash 훅
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { AimemStore, convertClaudeRows, saveTranscript, setupText } from '../aimem.mjs';

const day1 = () => new Date('2026-12-08T09:30:00+09:00');
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';

async function tempRoot() {
  return mkdtemp(join(tmpdir(), 'aimem-claude-'));
}

// Claude transcript 행: 사용자 말(promptId), 선택적으로 도구 호출 · 결과, AI 답
function claudeTurn({ promptId, user, ai, toolUseId }) {
  const rows = [{ type: 'user', promptId, uuid: `u-${promptId}`, timestamp: '2026-12-08T00:30:00Z', message: { role: 'user', content: user } }];
  if (toolUseId) {
    rows.push({ type: 'assistant', uuid: `a-${toolUseId}`, message: { content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__aimem__memory_record', input: {} }] } });
    rows.push({ type: 'user', promptId, uuid: `r-${toolUseId}`, message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok' }] } });
  }
  rows.push({ type: 'assistant', uuid: `t-${promptId}`, message: { content: [{ type: 'text', text: ai }] } });
  return rows;
}

const jsonl = (rows) => `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;

function headings(text) {
  return [...text.matchAll(/^## 턴 (\d+)$/gm)].map((m) => Number(m[1]));
}

async function runProcess(command, args, { input, env } = {}) {
  const child = spawn(command, args, { env: env || process.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.stdin.end(input ?? '');
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  return { code, stdout, stderr };
}

test('Claude turns are keyed by promptId so turns without tools keep their number after a memory turn', async () => {
  const root = await tempRoot();
  const transcript = join(root, 'claude.jsonl');
  const store = new AimemStore({ root, now: day1 });
  const turns = [
    claudeTurn({ promptId: 'p1', user: '첫 말', ai: '첫 답', toolUseId: 'toolu_1' }),
    claudeTurn({ promptId: 'p2', user: '둘째 말', ai: '둘째 답' }),
    claudeTurn({ promptId: 'p3', user: '셋째 말', ai: '셋째 답' }),
    claudeTurn({ promptId: 'p4', user: '넷째 말', ai: '넷째 답', toolUseId: 'toolu_4' }),
    claudeTurn({ promptId: 'p5', user: '다섯째 말', ai: '다섯째 답' }),
  ];
  const stop = async (count) => {
    await writeFile(transcript, jsonl(turns.slice(0, count).flat()));
    return saveTranscript({ root, sessionId: 'claude-s', transcriptPath: transcript, cwd: root, now: day1 });
  };
  await store.record({ kind: '결정', title: '첫 결정', project: '게임A' }, { sessionId: 'claude-s', toolUseId: 'toolu_1', client: 'Claude Code' });
  for (const count of [1, 2, 3]) await stop(count);
  await store.record({ kind: '메모', title: '넷째 메모', project: '게임A' }, { sessionId: 'claude-s', toolUseId: 'toolu_4', client: 'Claude Code' });
  await stop(4);
  const last = await stop(5);
  assert.equal(last.error, undefined);
  const text = await readFile(last.transcriptFile, 'utf8');
  assert.deepEqual(headings(text), [1, 2, 3, 4, 5]);
  assert.equal((text.match(/둘째 말/g) || []).length, 1);
  const conversation = await readFile(join(root, JSON.parse(await readFile(join(root, '상태', 'claude-s.json'), 'utf8')).conversationFile), 'utf8');
  assert.match(conversation, /넷째 메모[\s\S]*원문: \[턴 4\]/);
});

test('Claude conversion skips the /compact summary and meta rows', () => {
  const rows = [
    ...claudeTurn({ promptId: 'p1', user: '압축 전 말', ai: '압축 전 답' }),
    { type: 'user', promptId: 'pc', uuid: 'c1', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued from a previous conversation...' } },
    { type: 'user', promptId: 'pc', uuid: 'c2', isMeta: true, message: { role: 'user', content: '<local-command-caveat>Caveat</local-command-caveat> 남은 글' } },
    { type: 'user', promptId: 'pc', uuid: 'c3', message: { role: 'user', content: '<command-name>/compact</command-name>' } },
    ...claudeTurn({ promptId: 'p2', user: '압축 뒤 말', ai: '압축 뒤 답' }),
  ];
  const { turns } = convertClaudeRows(rows);
  assert.deepEqual(turns.map((turn) => turn.user), ['압축 전 말', '압축 뒤 말']);
  assert.deepEqual(turns.map((turn) => turn.turnId), ['p1', 'p2']);
});

test('the Claude Stop hook command run through Git Bash receives stdin and saves the transcript', { skip: !existsSync(GIT_BASH) }, async () => {
  const root = await tempRoot();
  const store = new AimemStore({ root, now: day1 });
  const recorded = await store.record({ kind: '결정', title: '배시 결정', project: '게임A' }, { sessionId: 'bash-s', toolUseId: 'toolu_b', client: 'Claude Code' });
  const transcript = join(root, 'bash.jsonl');
  await writeFile(transcript, jsonl(claudeTurn({ promptId: 'pb', user: '배시 말', ai: '배시 답', toolUseId: 'toolu_b' })));
  const slash = (path) => path.replace(/\\/g, '/');
  const command = `node "${slash(join(process.cwd(), 'aimem.mjs'))}" hook save-transcript --root "${slash(root)}"`;
  const input = JSON.stringify({ session_id: 'bash-s', transcript_path: transcript, cwd: root, hook_event_name: 'Stop', prompt_id: 'pb' });
  const result = await runProcess(GIT_BASH, ['-c', command], { input });
  assert.equal(result.code, 0, result.stderr);
  assert.match(await readFile(recorded.file, 'utf8'), /원문: \[턴 1\]/);
  assert.ok(!existsSync(join(root, '상태', 'errors.log')));
});

test('setup claude prints settings with the hook matcher and tool permissions', () => {
  const text = setupText('claude', 'C:\\tools\\aimem\\aimem.mjs', 'C:\\Users\\me\\.aimem');
  const json = JSON.parse(text.slice(text.indexOf('{'), text.indexOf('\n}\n') + 2));
  assert.equal(json.hooks.SessionStart[0].matcher, 'startup|resume|clear|compact');
  assert.equal(json.hooks.Stop[0].hooks[0].command, 'node "C:/tools/aimem/aimem.mjs" hook save-transcript --root "C:/Users/me/.aimem"');
  assert.ok(json.permissions.allow.includes('mcp__aimem__memory_record'));
  assert.match(text, /claude mcp add --scope user aimem -e AIMEM_ROOT="C:\/Users\/me\/\.aimem"/);
});

test('installer -Client claude merges settings, keeps other hooks and permissions, and installs only once', { skip: process.platform !== 'win32' }, async () => {
  const root = await tempRoot();
  const claudeHome = join(root, '.claude');
  const memoryRoot = join(root, '.aimem');
  await mkdir(claudeHome, { recursive: true });
  await writeFile(join(claudeHome, 'settings.json'), JSON.stringify({
    model: 'opus',
    permissions: { allow: ['Bash(git status)'], deny: ['Read(.env)'] },
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: 'node "C:/old/aimem.mjs" hook save-transcript' }, { type: 'command', command: 'other-stop-hook' }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard' }] }],
    },
    note: '한글 <그대로> & 유지',
  }, null, 2));
  await writeFile(join(claudeHome, 'CLAUDE.md'), '# 내 지침\n');
  const realClaudeJson = join(homedir(), '.claude.json');

  for (let run = 0; run < 2; run++) {
    const result = await runProcess('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(process.cwd(), 'scripts', 'install-aimem.ps1'),
      '-SourceAimem', join(process.cwd(), 'aimem.mjs'), '-InstallDir', join(root, 'tools'), '-MemoryRoot', memoryRoot,
      '-Client', 'claude', '-ClaudeHome', claudeHome, '-ShortcutDir', join(root, 'desktop'), '-Apply']);
    assert.equal(result.code, 0, result.stderr + result.stdout);
  }

  const settings = JSON.parse(await readFile(join(claudeHome, 'settings.json'), 'utf8'));
  assert.equal(settings.model, 'opus');
  assert.equal(settings.note, '한글 <그대로> & 유지');
  assert.deepEqual(settings.permissions.deny, ['Read(.env)']);
  assert.equal(settings.permissions.allow.filter((rule) => rule === 'mcp__aimem__memory_record').length, 1);
  assert.ok(settings.permissions.allow.includes('Bash(git status)'));
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, 'guard');
  const stopCommands = settings.hooks.Stop.flatMap((entry) => entry.hooks.map((hook) => hook.command));
  assert.ok(stopCommands.includes('other-stop-hook'));
  assert.equal(stopCommands.filter((command) => command.includes('aimem.mjs')).length, 1);
  const slash = (path) => path.replace(/\\/g, '/');
  assert.ok(stopCommands.includes(`node "${slash(join(root, 'tools', 'aimem.mjs'))}" hook save-transcript --root "${slash(memoryRoot)}"`));
  assert.equal(settings.hooks.SessionStart.filter((entry) => entry.hooks.some((hook) => hook.command.includes('aimem.mjs'))).length, 1);
  assert.equal(settings.hooks.UserPromptSubmit.filter((entry) => entry.hooks.some((hook) => hook.command.includes('hook check-prompt'))).length, 1);
  assert.ok(settings.permissions.allow.includes('mcp__aimem__memory_share'));
  assert.ok(!settings.permissions.allow.includes('mcp__aimem__memory_publish'), 'publish asks the user first');
  assert.ok(!settings.permissions.allow.includes('mcp__aimem__memory_remove'), 'remove asks the user first');
  const claudeMd = await readFile(join(claudeHome, 'CLAUDE.md'), 'utf8');
  assert.match(claudeMd, /^# 내 지침/);
  assert.equal((claudeMd.match(/## 기억 \(aimem\)/g) || []).length, 1);
  assert.ok(existsSync(join(memoryRoot, 'config.json')));

  // MCP 등록은 임시 설정 폴더의 .claude.json에 들어가고(claude CLI가 있으면 CLAUDE_CONFIG_DIR로, 없으면 직접) 실제 ~/.claude.json은 그대로
  const claudeJson = JSON.parse(await readFile(join(claudeHome, '.claude.json'), 'utf8'));
  assert.equal(claudeJson.mcpServers.aimem.env.AIMEM_ROOT, memoryRoot);
  if (existsSync(realClaudeJson)) assert.ok(!(await readFile(realClaudeJson, 'utf8')).includes(JSON.stringify(memoryRoot).slice(1, -1)));
});

// claude 명령이 없는 PC(데스크톱 앱만): 설치기가 .claude.json에 aimem MCP 항목을 직접 더한다
function envWithoutClaude(extra = {}) {
  const env = { ...process.env, ...extra };
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'path');
  env[key] = env[key].split(';').filter((dir) => dir && !['claude.exe', 'claude.cmd', 'claude.ps1', 'claude'].some((name) => existsSync(join(dir, name)))).join(';');
  return env;
}

async function installClaude(root, { claudeHome, memoryRoot, env }) {
  return runProcess('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(process.cwd(), 'scripts', 'install-aimem.ps1'),
    '-SourceAimem', join(process.cwd(), 'aimem.mjs'), '-InstallDir', join(root, 'tools'), '-MemoryRoot', memoryRoot,
    '-Client', 'claude', '-ClaudeHome', claudeHome, '-ShortcutDir', join(root, 'desktop'), '-Apply'], { env });
}

test('installer without the claude CLI adds aimem to .claude.json next to the default config folder and keeps everything else', { skip: process.platform !== 'win32' }, async () => {
  const root = await tempRoot();
  const claudeHome = join(root, '.claude');
  const memoryRoot = join(root, '.aimem');
  const claudeJson = join(root, '.claude.json');
  const realClaudeJson = join(homedir(), '.claude.json');
  const original = { numStartups: 3, oauthAccount: { emailAddress: 'me@example.com' }, mcpServers: { other: { type: 'stdio', command: 'other', args: [] } }, projects: { 'C:/work': { allowedTools: [] } } };
  await writeFile(claudeJson, JSON.stringify(original, null, 2));
  // USERPROFILE을 임시 폴더로 바꿔 기본 설정 폴더 경로(%USERPROFILE%\.claude → %USERPROFILE%\.claude.json)를 시험한다
  const env = envWithoutClaude({ USERPROFILE: root });

  for (let run = 0; run < 2; run++) {
    const result = await installClaude(root, { claudeHome, memoryRoot, env });
    assert.equal(result.code, 0, result.stderr + result.stdout);
    assert.match(result.stdout, run === 0 ? /"aimem" registered/ : /"aimem" already registered/);
  }

  const text = await readFile(claudeJson, 'utf8');
  assert.ok(!text.endsWith('\n'), 'no trailing newline, as Claude writes it');
  const json = JSON.parse(text);
  assert.deepEqual(Object.keys(json), Object.keys(original));
  assert.deepEqual(json.oauthAccount, original.oauthAccount);
  assert.deepEqual(json.projects, original.projects);
  assert.deepEqual(json.mcpServers.other, original.mcpServers.other);
  assert.deepEqual(json.mcpServers.aimem, { type: 'stdio', command: 'node', args: [join(root, 'tools', 'aimem.mjs'), 'serve'], env: { AIMEM_ROOT: memoryRoot } });
  assert.ok((await readdir(root)).some((name) => name.startsWith('.claude.json.aimem-backup-')));
  assert.ok(!existsSync(join(claudeHome, '.claude.json')));
  if (existsSync(realClaudeJson)) assert.ok(!(await readFile(realClaudeJson, 'utf8')).includes(JSON.stringify(memoryRoot).slice(1, -1)));
});

test('installer without the claude CLI creates .claude.json in a custom config folder, keeps an aimem entry with another root, and stops on broken JSON', { skip: process.platform !== 'win32' }, async () => {
  const root = await tempRoot();
  const claudeHome = join(root, 'custom-claude');
  const memoryRoot = join(root, '.aimem');
  const claudeJson = join(claudeHome, '.claude.json');
  const env = envWithoutClaude();

  const first = await installClaude(root, { claudeHome, memoryRoot, env });
  assert.equal(first.code, 0, first.stderr + first.stdout);
  const created = await readFile(claudeJson, 'utf8');
  assert.equal(JSON.parse(created).mcpServers.aimem.env.AIMEM_ROOT, memoryRoot);

  const other = await installClaude(root, { claudeHome, memoryRoot: join(root, 'other-memory'), env });
  assert.equal(other.code, 0, other.stderr + other.stdout);
  assert.match(other.stdout, /WARNING: .*uses memory folder/);
  assert.equal(await readFile(claudeJson, 'utf8'), created);

  await writeFile(claudeJson, '{ "numStartups": 3, ');
  const broken = await installClaude(root, { claudeHome, memoryRoot, env });
  assert.notEqual(broken.code, 0);
  assert.match(broken.stderr + broken.stdout, /not valid JSON/);
  assert.equal(await readFile(claudeJson, 'utf8'), '{ "numStartups": 3, ');
});
