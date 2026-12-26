// 0.3.2: 긴 요청 · 주소 때문에 관계없는 기억이 붙지 않고, 관계있는 기억은 붙는다
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AimemStore, checkPrompt, relevance } from '../aimem.mjs';

async function storeWith(items) {
  const base = await mkdtemp(join(tmpdir(), 'aimem-relevance-'));
  const root = join(base, 'me');
  const cwd = join(base, 'game-a');
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'config.json'), JSON.stringify({ 이름: '나', 프로젝트: { [cwd]: '게임A' } }), 'utf8');
  const store = new AimemStore({ root });
  for (const item of items) await store.record({ kind: '결정', project: '게임A', ...item }, { sessionId: 's', client: 'Codex' });
  return (prompt) => checkPrompt({ root, prompt, cwd });
}

const UNRELATED = [
  { title: '보스 체력바는 화면 위에 둔다', why: '아래쪽은 스킬 버튼이 가려서' },
  { title: '배경 음악은 전투가 끝나면 천천히 줄인다', why: '갑자기 끊기면 어색해서' },
  { title: '상점 아이콘은 둥근 모양으로 통일한다', why: '다른 화면과 맞추려고' },
];

test('a long request does not pull in unrelated memories', async () => {
  const ask = await storeWith(UNRELATED);
  const text = await ask('어제 말한 로그인 오류를 먼저 봐 줘. 화면이 하얗게 멈추는데 다른 사람은 괜찮다고 해서 내 계정만 그런 건지, 아니면 서버가 응답을 늦게 줘서 그런 건지 모르겠어. 끝나면 원인을 짧게 정리해서 알려 주고, 고치는 것은 내가 보고 나서 정할게.');
  assert.equal(text, '');
});

test('pieces of a web address do not count, but the name inside it does', () => {
  const items = [
    { title: '설명서는 https://docs.example.com/guide 에 모은다', why: '링크를 한곳에서 찾으려고' },
    { title: 'spriter 도구는 밖에서도 쓰게 한다' },
  ];
  const [address, name] = relevance('https://github.com/someone/spriter', items);
  assert.equal(address, 0);
  assert.ok(name >= 0.9);
});

test('.NET is a word, not the end of a web address', () => {
  const item = { title: '서버는 한 버전으로 맞춘다', aliases: ['.NET'] };
  assert.ok(relevance('.NET 버전을 올려줘', [item])[0] > relevance('버전을 올려줘', [item])[0]);
});

test('a related memory is found even when it is the only one', async () => {
  const ask = await storeWith([UNRELATED[0]]);
  assert.match(await ask('보스 체력바를 화면 아래로 옮겨줘'), /보스 체력바는/);
});

test('a word shared by every memory does not outrank the word that tells them apart', async () => {
  const ask = await storeWith(['전투', '상점', '도감', '우편', '길드'].map((name) => ({ title: `놀이마당 ${name} 화면은 파란색으로 한다` })));
  const first = (await ask('놀이마당 화면에서 도감 색을 바꿔줘')).split('\n').find((line) => line.startsWith('- '));
  assert.match(first, /도감/);
});

test('short names with digits match as a whole, and technical names are not cut like web addresses', () => {
  const score = (prompt, alias) => relevance(prompt, [{ title: '한곳으로 맞춘다', aliases: [alias] }])[0];
  assert.ok(score('S3에 올려줘', 'S3') >= 0.9);
  assert.ok(score('3D로 바꿔줘', '3D') >= 0.9);
  assert.equal(score('UI2 파일 지워줘', 'UI'), 0);
  assert.ok(score('ASP.NET 버전 올려줘', '.NET') >= 0.9);
});

test('an English alias matches from the start of a word, not inside another word', () => {
  const score = (prompt, alias) => relevance(prompt, [{ title: '한곳으로 맞춘다', aliases: [alias] }])[0];
  assert.equal(score('internet 연결을 봐줘', '.NET'), 0);
  assert.equal(score('dialog 닫아줘', 'log'), 0);
  assert.ok(score('logs 지워줘', 'log') >= 0.9);
  assert.ok(score('UnityTestRunner 돌려줘', 'unity test runner') >= 0.9);
});

test('a short alias of the shared memory does not match inside a team direction word', async () => {
  const base = await mkdtemp(join(tmpdir(), 'aimem-relevance-'));
  const team = join(base, 'team');
  await mkdir(team, { recursive: true });
  const lead = new AimemStore({ root: join(base, 'lead'), teamRoot: team });
  const directions = [];
  for (const item of [{ title: '실마리' }, { title: '적 수는 화면마다 정한다', aliases: ['마리'] }]) directions.push(await lead.record({ kind: '방향', project: '게임A', ...item }, { sessionId: 'l' }));
  const draft = await lead.share({ title: '방향', ids: directions.map((item) => item.id) }, { sessionId: 'l' });
  await lead.publish({ draft: draft.file, include_directions: true });
  const mine = new AimemStore({ root: join(base, 'me'), teamRoot: team });
  const item = await mine.record({ kind: '결정', title: '몬스터', project: '게임A', aliases: ['마리'] }, { sessionId: 'm' });
  const shared = await mine.share({ title: '공유', ids: [item.id] }, { sessionId: 'm' });
  assert.deepEqual(shared.conflicts.map(({ theirs }) => theirs.title), ['적 수는 화면마다 정한다']);
});
