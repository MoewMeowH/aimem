// 0.3.0: 항목별 태그 · 팀 공유(초안 → 올리기 → 개인 정리) · UserPromptSubmit 충돌 알림 · 다른 PC 잠금 · 설치
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, utimes } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

import { AGENT_INSTRUCTIONS, AimemStore, checkPrompt, relevance, setupText } from '../aimem.mjs';

const fixedNow = () => new Date('2026-12-09T10:00:00+09:00');
const ctx = (sessionId) => ({ sessionId, client: 'Codex' });

async function roots() {
  const base = await mkdtemp(join(tmpdir(), 'aimem-share-'));
  const root = join(base, 'me');
  const team = join(base, 'team');
  await mkdir(team, { recursive: true });
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'config.json'), JSON.stringify({ 이름: '나', 팀폴더: team, 프로젝트: { [join(base, 'game-a')]: '게임A' } }), 'utf8');
  return { base, root, team, cwd: join(base, 'game-a') };
}

function run(args, input, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(process.cwd(), 'aimem.mjs'), ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

async function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) if (entry.isFile()) result.push(join(entry.parentPath ?? entry.path, entry.name));
  return result;
}

async function teamItem(store, team, query) {
  const found = await store.recall({ query, include_transcript: false });
  return found.items.find((item) => item.file.startsWith(team));
}

test('tags stay on each item, including later records in a conversation and directions', async () => {
  const { root } = await roots();
  const store = new AimemStore({ root, now: fixedNow });
  await store.record({ kind: '결정', title: '전투는 실시간', project: '게임A', tags: ['전투'] }, ctx('s'));
  const second = await store.record({ kind: '결정', title: '보스 체력바는 위에', project: '게임A', tags: ['UI', '체력 바'] }, ctx('s'));
  const direction = await store.record({ kind: '방향', title: '몬스터는 40종 이하', project: '게임A', tags: ['몹', '마리'] }, ctx('s'));
  const found = await store.recall({ query: '체력', include_transcript: false });
  assert.deepEqual(found.items.find((item) => item.id === second.id).tags, ['UI', '체력 바'], 'tags of the first record do not leak into later items');
  const untagged = await store.record({ kind: '결정', title: '타격음은 짧게', project: '게임A' }, ctx('s'));
  const quiet = await store.recall({ query: '타격음', include_transcript: false });
  assert.deepEqual(quiet.items.find((item) => item.id === untagged.id).tags, []);
  const byTag = await store.recall({ query: '몹', include_transcript: false });
  assert.deepEqual(byTag.items.map((item) => item.id), [direction.id]);
  assert.match(await readFile(direction.file, 'utf8'), /- \*\*태그\*\*: 몹, 마리/);
});

test('relevance finds overlapping wording and whole tags, and ignores unrelated requests', () => {
  const monsters = { title: '몬스터는 40종 이하로 한다', why: '저사양 기기 프레임과 Spine 성능 때문', aliases: ['몹', '마리'] };
  assert.ok(relevance('몬스터 60마리로 늘려줘', [monsters])[0] >= 0.9);
  assert.ok(relevance('몹 60마리로 늘려줘', [monsters])[0] >= 0.9);
  assert.ok(relevance('README 오타 고쳐줘', [monsters])[0] < 0.9);
  assert.ok(relevance('로그인 화면 버튼 색을 바꿔줘', [monsters])[0] < 0.9);
});

test('memory_share writes a draft in the personal 공유 folder only, without transcript links, and keeps it out of search', async () => {
  const { root, team } = await roots();
  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: team });
  const decision = await store.record({ kind: '결정', title: '전투는 실시간으로 한다', why: '한 판 3분', project: '게임A' }, ctx('s'));
  // 원문 링크가 붙은 상태를 흉내 낸다.
  const conversation = await readFile(decision.file, 'utf8');
  await writeFile(decision.file, conversation.replace('- **왜**: 한 판 3분', '- **왜**: 한 판 3분\n- 원문: [턴 1](x.원문.md#턴-1)'), 'utf8');
  const shared = await store.share({ title: '전투 방식 공유', ids: [decision.id], items: [{ kind: '메모', title: '보스 시안 위치' }] }, ctx('s'));
  assert.ok(shared.file.startsWith(join(root, '공유')));
  const draft = await readFile(shared.file, 'utf8');
  assert.match(draft, /상태: 검토 전/);
  assert.match(draft, /### 전투는 실시간으로 한다/);
  assert.match(draft, /### 보스 시안 위치/);
  assert.doesNotMatch(draft, /\[턴 1\]/);
  assert.deepEqual(await filesUnder(team), []);
  const found = await store.recall({ query: '실시간', include_transcript: false });
  assert.equal(found.items.length, 1, 'draft copy must not show up in search');
  const memo = await store.recall({ query: '보스 시안', include_transcript: false });
  assert.equal(memo.items.length, 1, 'a new item given to memory_share is also a personal memory');
});

test('memory_share rejects mixed projects, superseded items, and unknown ids', async () => {
  const { root, team } = await roots();
  const store = new AimemStore({ root, now: fixedNow, teamRoot: team });
  const a = await store.record({ kind: '결정', title: 'A', project: '게임A' }, ctx('s'));
  const b = await store.record({ kind: '결정', title: 'B', project: '게임B' }, ctx('t'));
  await assert.rejects(store.share({ title: '섞임', ids: [a.id, b.id] }), /한 프로젝트/);
  await assert.rejects(store.share({ title: '없음', ids: ['20261209-ffff'] }), /찾지 못했습니다/);
  await store.supersede(a.id, { kind: '결정', title: 'A2', project: '게임A' }, ctx('s'));
  await assert.rejects(store.share({ title: '대체됨', ids: [a.id] }), /대체된 기억/);
  await assert.rejects(store.share({ title: '빈것' }), /ids 또는 items/);
});

test('memory_share reports team directions that may overlap, without blocking', async () => {
  const { root, team } = await roots();
  const other = new AimemStore({ root: join(team, '..', 'other'), now: fixedNow, userName: '팀장', teamRoot: team });
  const theirs = await other.record({ kind: '방향', title: '몬스터는 40종 이하로 한다', why: '프레임', project: '게임A' }, ctx('o'));
  const draft = await other.share({ title: '팀 방향', ids: [theirs.id] }, ctx('o'));
  await other.publish({ draft: draft.file, include_directions: true });

  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: team });
  const mine = await store.record({ kind: '방향', title: '몬스터는 60종까지 만든다', project: '게임A' }, ctx('s'));
  const shared = await store.share({ title: '몬스터 수', ids: [mine.id] }, ctx('s'));
  assert.equal(shared.conflicts.length, 1);
  assert.match(shared.message, /겹칠 수 있는 팀 방향[\s\S]*몬스터는 40종 이하로 한다/);
});

test('memory_publish writes decisions to the team 공유 folder with new ids and source, skips directions unless asked, and lists overlapping personal items', async () => {
  const { root, team } = await roots();
  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: team });
  const decision = await store.record({ kind: '결정', title: '전투는 실시간으로 한다', why: '한 판 3분', project: '게임A', tags: ['전투'] }, ctx('s'));
  const direction = await store.record({ kind: '방향', title: '몬스터는 40종 이하로 한다', why: '프레임', project: '게임A' }, ctx('s'));
  const shared = await store.share({ title: '전투 공유', ids: [decision.id, direction.id] }, ctx('s'));
  const published = await store.publish({ draft: shared.file });

  assert.ok(published.teamFile.startsWith(join(team, '공유')));
  const doc = await readFile(published.teamFile, 'utf8');
  assert.match(doc, /### 전투는 실시간으로 한다/);
  assert.match(doc, new RegExp(`- \\*\\*출처\\*\\*: ${decision.id} · 나`));
  assert.doesNotMatch(doc, new RegExp(`\\*id ${decision.id}`), 'team copy gets a new id');
  assert.doesNotMatch(doc, /원문/);
  assert.equal(existsSync(join(team, '방향')), false, 'directions are not written without include_directions');
  assert.match(published.message, /방향 · 지시 1개는 올리지 않았습니다/);
  assert.deepEqual(published.overlaps, [decision.id]);
  assert.match(published.message, /지울지, 백업하고 지울지, 그대로 둘지/);
  assert.match(await readFile(join(team, '목록.md'), 'utf8'), /전투는 실시간으로 한다/);
  assert.match(await readFile(shared.file, 'utf8'), /상태: 일부 올림/);

  // 남겨 둔 방향은 나중에 명시적으로 올릴 수 있고, 이미 올린 결정은 다시 올라가지 않는다.
  const second = await store.publish({ draft: shared.file, include_directions: true });
  assert.equal(second.teamFile, '');
  assert.match(await readFile(join(team, '방향', '게임A.md'), 'utf8'), /### 몬스터는 40종 이하로 한다[\s\S]*출처/);
  assert.match(await readFile(shared.file, 'utf8'), /상태: 올림 2026-12-09/);
  await assert.rejects(store.publish({ draft: shared.file }), /이미 모두 올린/);

  // 개인 + 팀 검색에서 id가 겹치지 않아 두 쪽이 모두 색인된다.
  const index = await store.refreshIndex();
  assert.deepEqual(index.broken, []);
});

test('memory_publish replaces a team direction only when asked, and refuses without a team folder or outside drafts', async () => {
  const { root, team } = await roots();
  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: team });
  const old = await store.record({ kind: '방향', title: '몬스터는 60종까지', project: '게임A' }, ctx('s'));
  const first = await store.publish({ draft: (await store.share({ title: '처음', ids: [old.id] }, ctx('s'))).file, include_directions: true });
  const teamOld = await teamItem(store, team, '60종');
  assert.ok(first.directionFile);
  const next = await store.supersede(old.id, { kind: '방향', title: '몬스터는 40종 이하로', project: '게임A' }, ctx('s'));
  const draft = await store.share({ title: '바꿈', ids: [next.id] }, ctx('s'));
  await store.publish({ draft: draft.file, include_directions: true, replaces: { [next.id]: teamOld.id } });
  const teamText = await readFile(join(team, '방향', '게임A.md'), 'utf8');
  assert.match(teamText, new RegExp(`~~몬스터는 60종까지~~\\n\\*id ${teamOld.id} · 대체됨 → `));
  assert.match(teamText, /## 지난 것[\s\S]*60종/);

  await assert.rejects(new AimemStore({ root, teamRoot: '' }).publish({ draft: draft.file }), /팀폴더가 없습니다/);
  await assert.rejects(store.publish({ draft: join(root, '방향', '게임A.md') }), /공유 초안을 찾지 못했습니다/);
  // 경로를 모르면 올릴 것이 남은 초안만 알려 준다 ("처음"은 모두 올림, "바꿈"은 방금 올림).
  const pending = await store.share({ title: '아직 안 올린 초안', ids: [next.id] }, ctx('s'));
  await assert.rejects(store.publish({}), (error) => error.message.includes(pending.file) && !error.message.includes('바꿈'));
});

test('memory_remove deletes personal items with an optional backup and refuses team items', async () => {
  const { root, team } = await roots();
  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: team });
  const a = await store.record({ kind: '결정', title: '지울 결정', why: '이유', project: '게임A' }, ctx('s'));
  const b = await store.record({ kind: '결정', title: '남길 결정', project: '게임A' }, ctx('s'));
  const draft = await store.share({ title: '공유', ids: [b.id] }, ctx('s'));
  await store.publish({ draft: draft.file });
  const shared = await teamItem(store, team, '남길');

  await assert.rejects(store.remove({ ids: [shared.id] }), /팀 폴더 기억은 지울 수 없습니다/);
  const removed = await store.remove({ ids: [a.id], backup: true });
  const conversation = await readFile(a.conversationFile, 'utf8');
  assert.doesNotMatch(conversation, /### 지울 결정/);
  assert.match(conversation, /남길 결정/);
  assert.match(await readFile(removed.backupFile, 'utf8'), /### 지울 결정[\s\S]*이유/);
  const found = await store.recall({ query: '지울 결정', include_transcript: false });
  assert.equal(found.items.length, 0, 'backup copy is not searched');
  await store.remove({ ids: [b.id] });
  assert.equal(existsSync(join(root, '백업', '2026-12-09.md')), true);
});

test('Stop hook still works for a session whose item was removed', async () => {
  const { root } = await roots();
  const store = new AimemStore({ root, now: fixedNow });
  const item = await store.record({ kind: '결정', title: '곧 지울 결정', project: '게임A' }, { sessionId: 'gone', turnId: 'turn-1', client: 'Codex' });
  await store.remove({ ids: [item.id] });
  const rollout = join(root, 'rollout.jsonl');
  const row = (type, text) => ({ type: 'event_msg', timestamp: '2026-12-09T01:00:00Z', payload: { type: 'item_completed', turn_id: 'turn-1',
    item: { id: `${type}-1`, type, content: [{ type: 'text', text }] } } });
  await writeFile(rollout, [row('UserMessage', '결정하자'), row('AgentMessage', '알겠습니다')].map((r) => JSON.stringify(r)).join('\n'), 'utf8');
  const { saveTranscript } = await import('../aimem.mjs');
  const result = await saveTranscript({ root, sessionId: 'gone', transcriptPath: rollout, client: 'Codex', now: fixedNow });
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.turns, 1);
});

test('checkPrompt passes related valid items from personal and team folders, once each, and nothing for unrelated requests', async () => {
  const { root, team, cwd } = await roots();
  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: team });
  const monsters = await store.record({ kind: '방향', title: '몬스터는 40종 이하로 한다', why: '저사양 프레임 때문', project: '게임A', aliases: ['몹', '마리'] }, ctx('s'));
  await store.record({ kind: '결정', title: '전투는 실시간으로 한다', why: '한 판 3분', project: '게임A' }, ctx('s'));
  await store.record({ kind: '방향', title: '몬스터는 100종', project: '게임B', aliases: ['몹'] }, ctx('t'));
  const old = await store.record({ kind: '결정', title: '몬스터 체력은 두 배', project: '게임A' }, ctx('s'));
  await store.supersede(old.id, { kind: '결정', title: '보스 체력은 세 배', project: '게임A' }, ctx('s'));
  await store.publish({ draft: (await store.share({ title: '몬스터', ids: [monsters.id] }, ctx('s'))).file, include_directions: true });

  const text = await checkPrompt({ root, prompt: '몹 60마리로 늘려줘', cwd });
  assert.match(text, /몬스터는 40종 이하로 한다 — 저사양 프레임 때문/);
  assert.match(text, /\[방향 · 팀\]/);
  assert.equal((text.match(/몬스터는 40종 이하로 한다/g) || []).length, 1, 'personal copy of a shared item is merged');
  assert.doesNotMatch(text, /100종/, 'other project');
  assert.doesNotMatch(text, /두 배/, 'superseded');
  assert.match(text, /이번만 예외인지 기준을 바꾸는 것인지/);
  assert.equal(await checkPrompt({ root, prompt: 'README 오타 고쳐줘', cwd }), '');
  assert.equal(await checkPrompt({ root, prompt: '   ', cwd }), '');
});

test('check-prompt CLI returns UserPromptSubmit JSON, prints nothing when unrelated, and never fails the prompt', async () => {
  const { root, cwd } = await roots();
  const store = new AimemStore({ root, now: fixedNow });
  await store.record({ kind: '방향', title: '몬스터는 40종 이하로 한다', project: '게임A', aliases: ['몹'] }, ctx('s'));
  const hit = await run(['hook', 'check-prompt', '--root', root], JSON.stringify({ prompt: '몹 60마리로 늘려줘', cwd, hook_event_name: 'UserPromptSubmit' }));
  assert.equal(hit.code, 0, hit.stderr);
  const output = JSON.parse(hit.stdout);
  assert.equal(output.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(output.hookSpecificOutput.additionalContext, /몬스터는 40종 이하로 한다/);

  const miss = await run(['hook', 'check-prompt', '--root', root], JSON.stringify({ prompt: '오늘 날씨', cwd }));
  assert.equal(miss.code, 0);
  assert.equal(miss.stdout, '');

  const broken = await run(['hook', 'check-prompt', '--root', root], '{not json');
  assert.equal(broken.code, 0);
  assert.equal(broken.stdout, '');
  assert.match(await readFile(join(root, '상태', 'errors.log'), 'utf8'), /check-prompt/);
});

test('a lock held by another computer is not cleared before 30 seconds, but an old one is', async () => {
  const { root } = await roots();
  const store = new AimemStore({ root, now: fixedNow });
  const first = await store.record({ kind: '결정', title: '첫 결정', project: '게임A' }, ctx('lock'));
  const lock = `${first.conversationFile}.lock`;
  await writeFile(lock, '999999@OTHER-PC');
  await assert.rejects(
    (async () => { const quick = new AimemStore({ root, now: fixedNow }); await quick.record({ kind: '결정', title: '막힘', project: '게임A' }, ctx('lock')); })(),
    /파일 잠금 시간 초과/,
  );
  const old = new Date(Date.now() - 60_000);
  await utimes(lock, old, old);
  await store.record({ kind: '결정', title: '풀린 뒤 결정', project: '게임A' }, ctx('lock'));
  assert.match(await readFile(first.conversationFile, 'utf8'), /풀린 뒤 결정/);
});

test('setup text and installer instructions carry the prompt hook, new tools, and the same instruction block', async () => {
  const codex = setupText('codex', 'C:/tools/aimem/aimem.mjs', 'C:/Users/me/.aimem');
  assert.match(codex, /"UserPromptSubmit"[\s\S]*hook check-prompt/);
  const claude = setupText('claude', 'C:/tools/aimem/aimem.mjs', 'C:/Users/me/.aimem');
  const json = JSON.parse(claude.match(/# ~\/\.claude\/settings\.json[^\n]*\n([\s\S]*?\n})\n/)[1]);
  assert.match(json.hooks.UserPromptSubmit[0].hooks[0].command, /hook check-prompt/);
  assert.ok(json.permissions.allow.includes('mcp__aimem__memory_share'));
  for (const tool of ['memory_publish', 'memory_remove']) {
    assert.ok(!json.permissions.allow.includes(`mcp__aimem__${tool}`), `${tool} asks the user first`);
    assert.match(codex, new RegExp(`\\[mcp_servers\\.aimem\\.tools\\.${tool}\\]\\napproval_mode = "prompt"`));
  }
  assert.equal((await readFile(join(process.cwd(), 'scripts', 'aimem-agents.md'), 'utf8')).trim(), AGENT_INSTRUCTIONS);
});

test('merge-instructions replaces an old 0.2.1 block (no end marker) and keeps the rest', async () => {
  const { base } = await roots();
  const target = join(base, 'AGENTS.md');
  const old = '# 내 규칙\r\n\r\n<!-- aimem-memory-instructions -->\r\n## 기억 (aimem)\r\n- 지난 결정이나 이유를 묻거나 근거가 필요하면 먼저 memory_recall을 한다.\r\n- 남겼으면 한 줄로 알린다: "기억에 남김: <제목>".\r\n- 내가 붙인 줄\r\n\r\n## 다른 절\r\n- 그대로\r\n';
  await writeFile(target, old, 'utf8');
  for (let i = 0; i < 2; i++) {
    const result = await new Promise((resolve) => {
      const child = spawn(process.execPath, [join(process.cwd(), 'scripts', 'merge-instructions.mjs'), target, join(process.cwd(), 'scripts', 'aimem-agents.md')]);
      child.on('close', resolve);
    });
    assert.equal(result, 0);
  }
  const text = await readFile(target, 'utf8');
  assert.doesNotMatch(text, /먼저 memory_recall을 한다\.\r\n- 남겼으면/);
  assert.match(text, /<!-- \/aimem-memory-instructions -->\r\n- 내가 붙인 줄\r\n/, 'a user line right after the old block is kept');
  assert.equal((text.match(/<!-- aimem-memory-instructions -->/g) || []).length, 1);
  assert.match(text, /memory_publish/);
  assert.match(text, /^# 내 규칙\r\n/);
  assert.match(text, /\r\n\r\n## 다른 절\r\n- 그대로\r\n$/);
  assert.doesNotMatch(text.replace(/\r\n/g, ''), /\n/, 'line endings follow the file');
});

// 0.3.0 리뷰 뒤 고친 것
test('short tags match whole words (with a particle), not parts of other words', () => {
  const item = (aliases) => ({ title: 'zz', aliases });
  assert.ok(relevance('UI를 바꿔줘', [item(['UI'])])[0] >= 0.9);
  assert.ok(relevance('몹을 늘려줘', [item(['몹'])])[0] >= 0.9);
  assert.ok(relevance('60마리로 늘려줘', [item(['마리'])])[0] >= 0.9);
  assert.ok(relevance('build guide 고쳐줘', [item(['UI'])])[0] < 0.9);
  assert.ok(relevance('오늘 몹시 덥다', [item(['몹'])])[0] < 0.9);
  assert.ok(relevance('실마리를 찾자', [item(['마리'])])[0] < 0.9);
  assert.ok(relevance('보스 체력 바를 위로', [item(['체력 바'])])[0] >= 0.9);
});

test('memory_share copies tags kept only in an old conversation header onto the item', async () => {
  const { root, team } = await roots();
  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: team });
  const legacy = await store.record({ kind: '결정', title: '전투는 실시간으로 한다', project: '게임A' }, ctx('s'));
  const text = await readFile(legacy.file, 'utf8');
  await writeFile(legacy.file, text.replace('태그: []', '태그: [전투, 실시간]'), 'utf8');
  const shared = await store.share({ title: '예전 태그', ids: [legacy.id] }, ctx('s'));
  assert.match(await readFile(shared.file, 'utf8'), /- \*\*태그\*\*: 전투, 실시간/);
  const published = await store.publish({ draft: shared.file });
  assert.match(await readFile(published.teamFile, 'utf8'), /- \*\*태그\*\*: 전투, 실시간/);
});

test('an item already on the team is not published twice, even after a failed run, and is not its own conflict', async () => {
  const { root, team } = await roots();
  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: team });
  const decision = await store.record({ kind: '결정', title: '전투는 실시간으로 한다', project: '게임A' }, ctx('s'));
  const direction = await store.record({ kind: '방향', title: '몬스터는 40종 이하로 한다', why: '프레임', project: '게임A' }, ctx('s'));
  const first = await store.share({ title: '처음', ids: [decision.id, direction.id] }, ctx('s'));
  await store.publish({ draft: first.file, include_directions: true });

  const again = await store.share({ title: '다시', ids: [decision.id, direction.id] }, ctx('s'));
  assert.deepEqual(again.conflicts, [], 'the team copy of the same item is not an overlap');
  const second = await store.publish({ draft: again.file, include_directions: true });
  assert.match(second.message, /이미 팀에 있는 항목 2개/);
  assert.equal((await readFile(join(team, '방향', '게임A.md'), 'utf8')).match(/### 몬스터는 40종 이하로 한다/g).length, 1);
  const teamDocs = (await filesUnder(join(team, '공유'))).filter((file) => file.endsWith('.md'));
  assert.equal(teamDocs.length, 1);
  assert.match(await readFile(again.file, 'utf8'), /상태: 올림 2026-12-09/);

  // 팀에 쓴 뒤 초안 표시 전에 멈춘 경우: 다시 올려도 두 번 들어가지 않는다.
  const fresh = await store.record({ kind: '방향', title: '보스는 3종', project: '게임A' }, ctx('s'));
  const third = await store.share({ title: '중단', ids: [fresh.id] }, ctx('s'));
  const draftText = await readFile(third.file, 'utf8');
  await store.publish({ draft: third.file, include_directions: true });
  await writeFile(third.file, draftText, 'utf8');
  await store.publish({ draft: third.file, include_directions: true });
  assert.equal((await readFile(join(team, '방향', '게임A.md'), 'utf8')).match(/### 보스는 3종/g).length, 1);
});

test('publish and remove refuse a team folder that overlaps the personal folder', async () => {
  const { root } = await roots();
  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: join(root, '팀') });
  await mkdir(join(root, '팀'), { recursive: true });
  const item = await store.record({ kind: '결정', title: '아무 결정', project: '게임A' }, ctx('s'));
  await assert.rejects(store.remove({ ids: [item.id] }), /겹칩니다/);
  const draft = await store.share({ title: '겹침', ids: [item.id] }, ctx('s'));
  await assert.rejects(store.publish({ draft: draft.file }), /겹칩니다/);
});

test('publish with nothing to publish leaves the draft and the team folder alone', async () => {
  const { root, team } = await roots();
  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: team });
  const direction = await store.record({ kind: '방향', title: '몬스터는 40종 이하로 한다', project: '게임A' }, ctx('s'));
  const draft = await store.share({ title: '방향만', ids: [direction.id] }, ctx('s'));
  await assert.rejects(store.publish({ draft: draft.file }), /올릴 결정 · 메모가 없습니다[\s\S]*include_directions/);
  assert.match(await readFile(draft.file, 'utf8'), /상태: 검토 전/);
  assert.deepEqual(await filesUnder(team), []);
  await assert.rejects(store.publish({ draft: draft.file, include_directions: true, replaces: { '20261209-ffff': '20261209-eeee' } }), /replaces/);
});

test('memory_share checks projects before recording new items', async () => {
  const { root, team } = await roots();
  const store = new AimemStore({ root, now: fixedNow, teamRoot: team });
  const a = await store.record({ kind: '결정', title: 'A 결정', project: '게임A' }, ctx('s'));
  await assert.rejects(store.share({ title: '섞임', project: '게임B', ids: [a.id], items: [{ kind: '메모', title: '새로 적을 메모' }] }, ctx('s')), /한 프로젝트/);
  const found = await store.recall({ query: '새로 적을 메모', include_transcript: false });
  assert.equal(found.items.length, 0);
});

test('memory_remove drops the conversation link of a removed direction and reports only what it removed', async () => {
  const { root, team } = await roots();
  const store = new AimemStore({ root, now: fixedNow, teamRoot: team });
  const direction = await store.record({ kind: '방향', title: '몬스터는 40종 이하로 한다', project: '게임A' }, ctx('s'));
  await store.record({ kind: '방향', title: '전투는 실시간', project: '게임A' }, ctx('s'));
  const removed = await store.remove({ ids: [direction.id] });
  assert.deepEqual(removed.removed, [direction.id]);
  const conversation = await readFile(direction.conversationFile, 'utf8');
  assert.doesNotMatch(conversation, /- 몬스터는 40종 이하로 한다 → /);
  assert.match(conversation, /- 전투는 실시간 → /);
});
