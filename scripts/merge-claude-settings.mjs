// Claude Code settings.json에 aimem 훅 · 도구 허용을 병합한다. 다른 설정 · 훅은 그대로 두고, 예전 aimem 훅만 새 명령으로 바꾼다.
// 사용: node merge-claude-settings.mjs <settings.json> <설치된 aimem.mjs> <기억 폴더>
// (Windows PowerShell 5.1은 큰따옴표가 든 인자를 그대로 넘기지 못해 명령은 여기서 만든다.)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const [settingsPath, aimemPath, memoryRoot] = process.argv.slice(2);
if (!settingsPath || !aimemPath || !memoryRoot) {
  process.stderr.write('usage: merge-claude-settings.mjs <settings.json> <aimem.mjs> <memory root>\n');
  process.exit(1);
}
// Claude Code는 Windows에서 훅 명령을 Git Bash로 돌린다 — 경로를 /로 바꿔 따옴표 안에서 그대로 읽히게 한다.
const slash = (path) => path.replace(/\\/g, '/');
const hookCommand = (name) => `node "${slash(aimemPath)}" hook ${name} --root "${slash(memoryRoot)}"`;
const sessionCommand = hookCommand('session-start');
const stopCommand = hookCommand('save-transcript');
const promptCommand = hookCommand('check-prompt');

// memory_publish(팀 폴더 쓰기) · memory_remove(기억 지우기)는 허용하지 않아 Claude Code가 사용자에게 묻는다.
const TOOLS = ['memory_record', 'memory_recall', 'memory_get', 'memory_supersede', 'memory_share', 'memory_tag']
  .map((name) => `mcp__aimem__${name}`);
const raw = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8').replace(/^﻿/, '') : '';
const settings = raw.trim() ? JSON.parse(raw) : {};

function withoutAimem(entries, needle) {
  const kept = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !Array.isArray(entry.hooks)) { kept.push(entry); continue; }
    const others = entry.hooks.filter((hook) => !(typeof hook?.command === 'string' && hook.command.includes('aimem.mjs') && hook.command.includes(needle)));
    if (others.length === entry.hooks.length) kept.push(entry);
    else if (others.length) kept.push({ ...entry, hooks: others });
  }
  return kept;
}

settings.hooks ??= {};
settings.hooks.SessionStart = [
  ...withoutAimem(settings.hooks.SessionStart, 'hook session-start'),
  { matcher: 'startup|resume|clear|compact', hooks: [{ type: 'command', command: sessionCommand, timeout: 30 }] },
];
settings.hooks.UserPromptSubmit = [
  ...withoutAimem(settings.hooks.UserPromptSubmit, 'hook check-prompt'),
  { hooks: [{ type: 'command', command: promptCommand, timeout: 30 }] },
];
settings.hooks.Stop = [
  ...withoutAimem(settings.hooks.Stop, 'hook save-transcript'),
  { hooks: [{ type: 'command', command: stopCommand, timeout: 30 }] },
];
settings.permissions ??= {};
const allow = Array.isArray(settings.permissions.allow) ? settings.permissions.allow : [];
settings.permissions.allow = [...allow, ...TOOLS.filter((tool) => !allow.includes(tool))];

writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
