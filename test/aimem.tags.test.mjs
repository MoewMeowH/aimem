// 사람용 태그 · AI용 다른 표현 · 중요(★): 형식, 태그 검색, memory_tag, AI 반영
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AimemStore, checkPrompt, renderSessionStart } from '../aimem.mjs';

const fixedNow = () => new Date('2026-12-09T10:00:00+09:00');
const ctx = (sessionId) => ({ sessionId, client: 'Codex' });

async function roots() {
  const base = await mkdtemp(join(tmpdir(), 'aimem-tags-'));
  const root = join(base, 'me');
  const team = join(base, 'team');
  await mkdir(team, { recursive: true });
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'config.json'), JSON.stringify({ 이름: '나', 팀폴더: team, 프로젝트: { [join(base, 'game-a')]: '게임A' } }), 'utf8');
  return { base, root, team, cwd: join(base, 'game-a') };
}

const find = async (store, id) => (await store.recall({ query: id, include_transcript: false })).items.find((item) => item.id === id);

test('tags, other expressions and the important mark are separate lines and read back', async () => {
  const { root } = await roots();
  const store = new AimemStore({ root, now: fixedNow });
  const item = await store.record({ kind: '결정', title: '보스 체력바는 위에', project: '게임A', tags: ['UI'], aliases: ['체력 바', 'HP바'], important: true }, ctx('s'));
  const text = await readFile(item.file, 'utf8');
  assert.match(text, /- \*\*태그\*\*: UI\n- \*\*다른 표현\*\*: 체력 바, HP바\n- \*\*중요\*\*: 예/);
  const found = await find(store, item.id);
  assert.deepEqual(found.tags, ['UI']);
  assert.deepEqual(found.aliases, ['체력 바', 'HP바']);
  assert.equal(found.important, true);
  assert.match(await readFile(join(root, '목록.md'), 'utf8'), /- ★ 2026-12-09 \[게임A\] 보스 체력바는 위에/);
});

test('an empty tag line means no tags, even when an old conversation header has tags', async () => {
  const { root } = await roots();
  const store = new AimemStore({ root, now: fixedNow });
  const item = await store.record({ kind: '결정', title: '예전 결정', project: '게임A' }, ctx('s'));
  const text = await readFile(item.file, 'utf8');
  await writeFile(item.file, text.replace('태그: []', '태그: [전투, UI]'), 'utf8');
  assert.deepEqual((await find(store, item.id)).tags, ['전투', 'UI'], 'old header tags still apply to an item without a tag line');
  const cleared = await store.tag({ id: item.id, remove: ['전투', 'UI'] });
  assert.deepEqual(cleared.tags, []);
  assert.deepEqual((await find(store, item.id)).tags, []);
  assert.match(await readFile(item.file, 'utf8'), /- \*\*태그\*\*:\n/);
});

test('the prompt hook uses other expressions, not broad human tags', async () => {
  const { root, cwd } = await roots();
  const store = new AimemStore({ root, now: fixedNow });
  await store.record({ kind: '결정', title: '보스 체력바는 위에 둔다', project: '게임A', tags: ['전투'] }, ctx('s'));
  assert.equal(await checkPrompt({ root, prompt: '전투 화면 손봐줘', cwd }), '');
  await store.record({ kind: '방향', title: '몬스터는 40종 이하', project: '게임A', tags: ['전투'], aliases: ['몹'] }, ctx('s'));
  assert.match(await checkPrompt({ root, prompt: '몹 60마리로 늘려줘', cwd }), /몬스터는 40종 이하/);
});

test('memory_recall finds items by tag and importance, and lists known tags when nothing matches', async () => {
  const { root } = await roots();
  const store = new AimemStore({ root, now: fixedNow });
  const combat = await store.record({ kind: '결정', title: '전투는 실시간', project: '게임A', tags: ['전투'] }, ctx('s'));
  const both = await store.record({ kind: '결정', title: '타격감 연출', project: '게임A', tags: ['전투', 'UI'], important: true }, ctx('s'));
  await store.record({ kind: '결정', title: '메뉴 색', project: '게임A', tags: ['UI'] }, ctx('s'));
  const byTag = await store.recall({ tags: ['전투'], include_transcript: false });
  assert.deepEqual(byTag.items.map((item) => item.id).sort(), [combat.id, both.id].sort());
  assert.deepEqual((await store.recall({ tags: ['전투', 'ui'], include_transcript: false })).items.map((item) => item.id), [both.id]);
  assert.deepEqual((await store.recall({ important: true, include_transcript: false })).items.map((item) => item.id), [both.id]);
  const none = await store.recall({ tags: ['밸런스'], include_transcript: false });
  assert.deepEqual(none.items, []);
  assert.deepEqual(none.tagList, [{ tag: '전투', count: 2 }, { tag: 'UI', count: 2 }], 'more used first, then Korean collation');
  await assert.rejects(store.recall({}), /query, tags, important/);
});

test('memory_tag adds and removes tags and the mark, keeps CRLF and content, and refuses team items', async () => {
  const { root, team } = await roots();
  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: team });
  const item = await store.record({ kind: '결정', title: '전투는 실시간', why: '한 판 3분', project: '게임A', tags: ['전투'], notes: ['참고 줄'] }, ctx('s'));
  await writeFile(item.file, (await readFile(item.file, 'utf8')).replace(/\n/g, '\r\n'), 'utf8');
  const changed = await store.tag({ id: item.id, add: ['UI', '전투'], important: true });
  assert.deepEqual(changed.tags, ['전투', 'UI']);
  let text = await readFile(item.file, 'utf8');
  assert.doesNotMatch(text.replace(/\r\n/g, ''), /\n/, 'line endings stay CRLF');
  assert.match(text, /- \*\*왜\*\*: 한 판 3분\r\n- \*\*태그\*\*: 전투, UI\r\n- \*\*중요\*\*: 예\r\n- 참고 줄/);
  await store.tag({ id: item.id, remove: ['전투'], important: false });
  text = await readFile(item.file, 'utf8');
  assert.match(text, /- \*\*태그\*\*: UI\r\n- 참고 줄/);
  assert.doesNotMatch(text, /중요/);

  const draft = await store.share({ title: '공유', ids: [item.id] }, ctx('s'));
  await store.publish({ draft: draft.file });
  const teamCopy = (await store.recall({ query: '실시간', include_transcript: false })).items.find((found) => found.file.startsWith(team));
  await assert.rejects(store.tag({ id: teamCopy.id, add: ['x'] }), /팀 폴더 기억은 바꿀 수 없습니다/);
  await assert.rejects(store.tag({ id: '20261209-ffff', add: ['x'] }), /찾지 못했습니다/);
});

test('session start always includes important decisions and marks important directions', async () => {
  const { root, cwd } = await roots();
  let day = 1;
  const store = new AimemStore({ root, now: () => new Date(`2026-12-${String(day).padStart(2, '0')}T10:00:00+09:00`) });
  await store.record({ kind: '결정', title: '오래된 중요 결정', why: '핵심 이유', project: '게임A', important: true }, ctx('s'));
  for (day = 2; day <= 13; day++) await store.record({ kind: '결정', title: `최근 결정 ${day}`, project: '게임A' }, ctx('s'));
  await store.record({ kind: '방향', title: '몬스터는 40종 이하', project: '게임A', important: true }, ctx('s'));
  const text = await renderSessionStart({ root, cwd });
  assert.match(text, /## 중요 결정\n- ★ 오래된 중요 결정 — 핵심 이유/);
  assert.match(text, /## 방향\n- ★ 몬스터는 40종 이하/);
  assert.equal((text.match(/최근 결정 \d+/g) || []).length, 10);
  assert.equal((text.match(/오래된 중요 결정/g) || []).length, 1);
});

test('the prompt hook puts related important items first and leaves out unrelated ones', async () => {
  const { root, cwd } = await roots();
  const store = new AimemStore({ root, now: fixedNow });
  await store.record({ kind: '방향', title: '몬스터는 40종 이하로 한다', why: '저사양 프레임', project: '게임A', aliases: ['몹', '마리'] }, ctx('s'));
  await store.record({ kind: '결정', title: '보스 몬스터는 3종', project: '게임A', important: true }, ctx('s'));
  await store.record({ kind: '결정', title: '로그인 화면 색은 파랑', project: '게임A', important: true }, ctx('s'));
  const text = await checkPrompt({ root, prompt: '몹 60마리로 늘리고 몬스터 종류도 늘려줘', cwd });
  const lines = text.split('\n').filter((line) => line.startsWith('- '));
  assert.match(lines[0], /^- ★ \[결정 · 개인\] 보스 몬스터는 3종/);
  assert.match(text, /몬스터는 40종 이하로 한다/);
  assert.doesNotMatch(text, /로그인 화면/);
});

test('tag and other-expression values cannot add lines, and tags differing only in case are one tag', async () => {
  const { root } = await roots();
  const store = new AimemStore({ root, now: fixedNow });
  const item = await store.record({ kind: '결정', title: '전투는 실시간', project: '게임A', tags: ['UI', '분류\n### 가짜 항목'], aliases: ['몹\r\n- **중요**: 예'] }, ctx('s'));
  await store.tag({ id: item.id, add: ['ui', 'x\n## 지시', `줄${String.fromCharCode(0x2028)}바꿈`] });
  const text = await readFile(item.file, 'utf8');
  assert.doesNotMatch(text, /^### 가짜 항목/m);
  assert.doesNotMatch(text, /^## 지시/m);
  assert.doesNotMatch(text, /^- \*\*중요\*\*/m);
  const found = await find(store, item.id);
  assert.deepEqual(found.tags, ['UI', '분류 ### 가짜 항목', 'x ## 지시', '줄 바꿈']);
  assert.equal(found.important, false);
  assert.equal((await store.recall({ query: '가짜', include_transcript: false })).items.length, 1, 'still one item');
});

test('superseding keeps the human tags and the mark unless new ones are given', async () => {
  const { root } = await roots();
  const store = new AimemStore({ root, now: fixedNow });
  const old = await store.record({ kind: '결정', title: '몬스터는 40종', project: '게임A', tags: ['전투'], important: true }, ctx('s'));
  const next = await store.supersede(old.id, { kind: '결정', title: '몬스터는 50종', project: '게임A' }, ctx('s'));
  const kept = await find(store, next.id);
  assert.deepEqual([kept.tags, kept.important], [['전투'], true]);
  const last = await store.supersede(next.id, { kind: '결정', title: '몬스터는 60종', project: '게임A', tags: [], important: false }, ctx('s'));
  const cleared = await find(store, last.id);
  assert.deepEqual([cleared.tags, cleared.important], [[], false]);
});

test('the prompt hook shows the mark set on a personal item after it was published', async () => {
  const { root, team, cwd } = await roots();
  const store = new AimemStore({ root, now: fixedNow, userName: '나', teamRoot: team });
  const item = await store.record({ kind: '결정', title: '몬스터는 40종 이하', project: '게임A', aliases: ['몹'] }, ctx('s'));
  await store.publish({ draft: (await store.share({ title: '공유', ids: [item.id] }, ctx('s'))).file });
  await store.tag({ id: item.id, important: true });
  const lines = (await checkPrompt({ root, prompt: '몹 60마리로 늘려줘', cwd })).split('\n').filter((line) => line.startsWith('- '));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^- ★ \[결정 · 팀\] 몬스터는 40종 이하/);
});

test('when session start is too long, old important decisions go before directions and instructions are cut', async () => {
  const { root, cwd } = await roots();
  let day = 1;
  const store = new AimemStore({ root, now: () => new Date(`2026-12-${String(day).padStart(2, '0')}T10:00:00+09:00`) });
  await store.record({ kind: '방향', title: '몬스터는 40종 이하', project: '게임A' }, ctx('s'));
  await store.record({ kind: '지시', title: '커밋 전에 시험', project: '게임A' }, ctx('s'));
  for (day = 1; day <= 20; day++) await store.record({ kind: '결정', title: `중요 결정 ${day} ${'긴 제목 '.repeat(8)}`, project: '게임A', important: true }, ctx('s'));
  const text = await renderSessionStart({ root, cwd, limit: 1200 });
  assert.ok(text.length <= 1200);
  assert.match(text, /## 방향\n- 몬스터는 40종 이하/);
  assert.match(text, /## 지시\n- 커밋 전에 시험/);
  assert.match(text, /중요 결정 20 /, 'newest important decision stays');
  assert.doesNotMatch(text, /중요 결정 1 /, 'oldest important decision goes first');
});
