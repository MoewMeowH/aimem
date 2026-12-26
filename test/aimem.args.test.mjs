// 0.3.1: AI가 배열 칸에 글 하나를 넣어도 한 글자씩 쪼개지지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';

// 임시 기억 폴더로 진짜 stdio 서버를 띄운다. call은 도구 답의 글을 돌려주고, 오류 답이면 던진다.
async function startServer(t) {
  const root = await mkdtemp(join(tmpdir(), 'aimem-args-'));
  const env = { ...process.env, AIMEM_ROOT: root };
  delete env.CLAUDE_CODE_SESSION_ID;
  const child = spawn(process.execPath, [join(process.cwd(), 'aimem.mjs'), 'serve'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.stdin.end());
  const waiting = new Map();
  let buffer = '';
  let next = 0;
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) { const message = JSON.parse(line); waiting.get(message.id)(message); }
  });
  const call = async (name, args) => {
    const id = ++next;
    const answer = new Promise((done) => waiting.set(id, done));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`);
    const message = await answer;
    if (message.error) throw new Error(message.error.message);
    return message.result.content[0].text;
  };
  const idOf = (text) => text.match(/[0-9]{8}-[0-9a-f]{4}/)[0];
  const bodyOf = async (id) => JSON.parse(await call('memory_get', { id })).body.split('\n').filter((line) => line.startsWith('- '));
  return { root, call, idOf, bodyOf };
}

test('a plain string in rejected or notes is kept whole, in aliases or tags it is split at commas', async (t) => {
  const { call, idOf, bodyOf } = await startServer(t);
  const id = idOf(await call('memory_record', {
    kind: '결정', title: '글 하나', project: 'p', rejected: '일부만 고침, 그대로 두기 · 나중에', notes: '메모 하나, 둘',
    aliases: '5-H, Phase5H, 경로 거리', tags: '전투, UI',
  }));
  assert.deepEqual(await bodyOf(id), [
    '- **버린 안**: 일부만 고침, 그대로 두기 · 나중에', '- **태그**: 전투, UI', '- **다른 표현**: 5-H, Phase5H, 경로 거리', '- 메모 하나, 둘',
  ]);
});

test('arrays and an empty string are stored as before', async (t) => {
  const { call, idOf, bodyOf } = await startServer(t);
  const id = idOf(await call('memory_record', { kind: '결정', title: '배열', project: 'p', rejected: ['하나, 둘', '셋'], notes: '', aliases: ['몹', '몬스터'] }));
  assert.deepEqual(await bodyOf(id), ['- **버린 안**: 하나, 둘', '- **버린 안**: 셋', '- **다른 표현**: 몹, 몬스터']);
});

test('supersede, tag, recall, share and remove also take a plain string', async (t) => {
  const { root, call, idOf, bodyOf } = await startServer(t);
  const old = idOf(await call('memory_record', { kind: '메모', title: '옛것', project: 'p' }));
  const id = idOf(await call('memory_supersede', { old_id: old, kind: '메모', title: '새것', project: 'p', rejected: '안 하나' }));
  assert.deepEqual(await bodyOf(id), ['- **버린 안**: 안 하나', `- **대체**: ${old}번을 대체`]);

  await call('memory_tag', { id, add: '전투, 보스' });
  await call('memory_tag', { id, remove: '보스' });
  const found = JSON.parse(await call('memory_recall', { tags: '전투', include_transcript: false }));
  assert.deepEqual(found.items.map((item) => [item.id, item.tags]), [[id, ['전투']]]);

  await call('memory_share', { title: '묶음', ids: id, items: [{ kind: '결정', title: '묶음 안', project: 'p', rejected: '버린 글' }] });
  const [draft] = (await readdir(join(root, '공유'), { recursive: true })).filter((name) => name.endsWith('.md'));
  assert.deepEqual((await readFile(join(root, '공유', draft), 'utf8')).split('\n').filter((line) => line.startsWith('- **버린 안**')).sort(),
    ['- **버린 안**: 버린 글', '- **버린 안**: 안 하나']);

  assert.match(await call('memory_remove', { ids: id }), new RegExp(`기억을 지움: 새것 \\(${id}\\)`));
});
