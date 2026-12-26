// aimem view: 이 PC에서만 · 열쇠 · Host · Origin 검사, 목록 읽기, 태그 · ★ 쓰기
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AimemStore, startViewer } from '../aimem.mjs';

const ctx = (sessionId) => ({ sessionId, client: 'Codex' });

async function setup({ reveal } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'aimem-viewer-'));
  const root = join(base, 'me');
  const team = join(base, 'team');
  await mkdir(team, { recursive: true });
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'config.json'), JSON.stringify({ 이름: '나', 팀폴더: team }), 'utf8');
  const store = new AimemStore({ root, userName: '나', teamRoot: team });
  const mine = await store.record({ kind: '결정', title: '<b>전투</b>는 실시간', why: '한 판 3분', project: '게임A', tags: ['전투'], aliases: ['배틀'], rejected: ['턴제'] }, ctx('s'));
  const shared = await store.record({ kind: '결정', title: '보스는 3종', project: '게임A' }, ctx('s'));
  await store.publish({ draft: (await store.share({ title: '공유', ids: [shared.id] }, ctx('s'))).file });
  const viewer = await startViewer({ root, reveal });
  return { root, team, store, mine, viewer };
}

function request(viewer, { method = 'GET', path = '/api/items', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: viewer.port, method, path, headers: { Host: `127.0.0.1:${viewer.port}`, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (chunk) => { text += chunk; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('the viewer listens on loopback and refuses other hosts, a wrong key and other origins', async () => {
  const { viewer } = await setup();
  try {
    assert.equal(viewer.server.address().address, '127.0.0.1');
    assert.equal((await request(viewer, { path: `/?t=${viewer.token}`, headers: { Host: `evil.example:${viewer.port}` } })).status, 403, 'DNS rebinding host');
    assert.equal((await request(viewer, { path: '/?t=wrong' })).status, 403);
    const page = await request(viewer, { path: `/?t=${viewer.token}` });
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'], /default-src 'none'/);
    assert.equal((await request(viewer)).status, 403, 'no key header');
    assert.equal((await request(viewer, { headers: { 'X-Aimem-Token': viewer.token, Origin: 'http://127.0.0.1:1' } })).status, 403, 'other origin');
    const write = { method: 'POST', path: '/api/item', body: '{"id":"x","tags":[]}' };
    assert.equal((await request(viewer, { ...write, headers: { 'Content-Type': 'text/plain' } })).status, 403, 'form-like post without key');
    assert.equal((await request(viewer, { ...write, headers: { 'X-Aimem-Token': viewer.token, 'Content-Type': 'text/plain' } })).status, 415);
  } finally { viewer.server.close(); }
});

test('the page script parses and never builds markup from memory text', async () => {
  const { viewer } = await setup();
  try {
    const page = (await request(viewer, { path: `/?t=${viewer.token}` })).text;
    const script = page.match(/<script>([\s\S]*)<\/script>/)[1];
    assert.doesNotThrow(() => new Function(script));
    assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|document\.write/);
  } finally { viewer.server.close(); }
});

test('the viewer lists personal and team items and writes only tags and the mark of personal items', async () => {
  const { viewer, mine, store } = await setup();
  const api = (options) => request(viewer, { ...options, headers: { 'X-Aimem-Token': viewer.token, 'Content-Type': 'application/json', ...(options?.headers || {}) } });
  try {
    const list = JSON.parse((await api()).text).items;
    const row = list.find((item) => item.id === mine.id);
    assert.deepEqual([row.tags, row.aliases, row.important, row.team, row.why], [['전투'], ['배틀'], false, false, '한 판 3분']);
    assert.match(row.details, /버린 안\*\*: 턴제/);
    const teamRow = list.find((item) => item.team);
    assert.ok(teamRow, 'team items are listed');

    const saved = await api({ method: 'POST', path: '/api/item', body: JSON.stringify({ id: mine.id, add: ['UI'], important: true }) });
    assert.equal(saved.status, 200, saved.text);
    const text = await readFile(mine.file, 'utf8');
    assert.match(text, /- \*\*태그\*\*: 전투, UI\n- \*\*중요\*\*: 예/);
    assert.match(text, /- \*\*다른 표현\*\*: 배틀/);
    assert.match(text, /### <b>전투<\/b>는 실시간/, 'title and other lines unchanged');

    assert.equal((await api({ method: 'POST', path: '/api/item', body: JSON.stringify({ id: teamRow.id, add: ['x'] }) })).status, 400);
    assert.equal((await api({ method: 'POST', path: '/api/item', body: JSON.stringify({ id: '20261209-ffff', add: ['x'] }) })).status, 409);

    // 뷰어가 쓰는 동안 같은 대화 파일에 기록이 들어와도 둘 다 남는다.
    const results = await Promise.all([
      ...Array.from({ length: 10 }, (_, n) => store.record({ kind: '결정', title: `동시 기록 ${n}`, project: '게임A' }, ctx('s'))),
      ...Array.from({ length: 10 }, (_, n) => api({ method: 'POST', path: '/api/item', body: JSON.stringify({ id: mine.id, add: [`태그${n}`] }) })),
    ]);
    for (const saved of results.slice(10)) assert.equal(saved.status, 200, saved.text);
    const after = await readFile(mine.file, 'utf8');
    assert.equal((after.match(/### 동시 기록 \d/g) || []).length, 10);
    const tagLine = after.match(/^- \*\*태그\*\*: (.*)$/m)[1].split(', ');
    assert.deepEqual(tagLine.slice(0, 2), ['전투', 'UI']);
    assert.deepEqual(tagLine.slice(2).sort(), Array.from({ length: 10 }, (_, n) => `태그${n}`), 'every concurrent add is kept');
  } finally { viewer.server.close(); }
});

test('viewer edits add or remove one tag against the file, so tags added elsewhere survive', async () => {
  const { viewer, mine, store } = await setup();
  const api = (body) => request(viewer, { method: 'POST', path: '/api/item', body: JSON.stringify(body), headers: { 'X-Aimem-Token': viewer.token, 'Content-Type': 'application/json' } });
  try {
    assert.deepEqual(JSON.parse((await api({ id: mine.id, add: ['UI'] })).text).tags, ['전투', 'UI']);
    await store.tag({ id: mine.id, add: ['AI가 단 태그'] });
    const removed = JSON.parse((await api({ id: mine.id, remove: ['UI'] })).text);
    assert.deepEqual(removed.tags, ['전투', 'AI가 단 태그']);
  } finally { viewer.server.close(); }
});

test('viewer bodies split inside a Korean character stay intact, and broken JSON is a 400', async () => {
  const { viewer, mine } = await setup();
  try {
    const bytes = Buffer.from(JSON.stringify({ id: mine.id, add: ['한글태그'] }), 'utf8');
    const cut = bytes.indexOf(Buffer.from('글', 'utf8')) + 1;
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: viewer.port, method: 'POST', path: '/api/item', headers: { Host: `127.0.0.1:${viewer.port}`, 'X-Aimem-Token': viewer.token, 'Content-Type': 'application/json', 'Content-Length': bytes.length } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.write(bytes.subarray(0, cut));
      setTimeout(() => req.end(bytes.subarray(cut)), 50);
    });
    assert.equal(status, 200);
    assert.match(await readFile(mine.file, 'utf8'), /- \*\*태그\*\*: 전투, 한글태그/);
    const broken = await request(viewer, { method: 'POST', path: '/api/item', body: '{"id":', headers: { 'X-Aimem-Token': viewer.token, 'Content-Type': 'application/json' } });
    assert.equal(broken.status, 400);
  } finally { viewer.server.close(); }
});

test('open folder reveals only the file of the memory id, personal or team, and needs the key', async () => {
  const opened = [];
  const { viewer, mine, team } = await setup({ reveal: (file) => opened.push(file) });
  const open = (body, headers = {}) => request(viewer, { method: 'POST', path: '/api/open', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'X-Aimem-Token': viewer.token, 'Content-Type': 'application/json', ...headers } });
  try {
    const teamRow = JSON.parse((await request(viewer, { headers: { 'X-Aimem-Token': viewer.token } })).text).items.find((item) => item.team);

    assert.equal((await open({ id: mine.id, path: 'C:\\Windows\\System32' })).status, 200);
    assert.equal((await open({ id: teamRow.id })).status, 200);
    assert.deepEqual(opened, [mine.file, join(team, ...teamRow.path.split('/'))], 'the path in the body is ignored');

    assert.equal((await open({ id: '20261210-ffff' })).status, 409);
    assert.equal((await open({ id: mine.id }, { 'X-Aimem-Token': 'wrong' })).status, 403);
    assert.equal((await open({ id: mine.id }, { Origin: 'http://127.0.0.1:1' })).status, 403);
    assert.equal((await open({ id: mine.id }, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await open('{"id":')).status, 400);
    assert.equal((await open('[1]')).status, 400);
    assert.equal(opened.length, 2);
  } finally { viewer.server.close(); }
});
