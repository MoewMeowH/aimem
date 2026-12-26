// Claude Code 사용자 범위 MCP(.claude.json의 mcpServers)에 aimem을 더한다. claude 명령이 없는 PC(데스크톱 앱만)에서 설치기가 쓴다.
// 사용: node merge-claude-mcp.mjs <.claude.json> <설치된 aimem.mjs> <기억 폴더>
// 이 파일에는 로그인 정보 · 프로젝트 상태도 들어 있어 aimem 항목만 더하고, 다른 키 · 순서 · 끝 줄바꿈 유무는 그대로 둔다.
// 항목 모양은 `claude mcp add --scope user aimem -e AIMEM_ROOT=... -- node <aimem.mjs> serve`가 쓰는 것과 같다.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BOM = String.fromCharCode(0xfeff);
const [jsonPath, aimemPath, memoryRoot] = process.argv.slice(2);
if (!jsonPath || !aimemPath || !memoryRoot) {
  process.stderr.write('usage: merge-claude-mcp.mjs <.claude.json> <aimem.mjs> <memory root>\n');
  process.exit(1);
}
let raw = existsSync(jsonPath) ? readFileSync(jsonPath, 'utf8') : '';
if (raw.startsWith(BOM)) raw = raw.slice(1);
let config;
try {
  config = raw.trim() ? JSON.parse(raw) : {};
} catch (error) {
  process.stderr.write(`${jsonPath} is not valid JSON; not changed (${error.message})\n`);
  process.exit(1);
}
if (!config || typeof config !== 'object' || Array.isArray(config)) {
  process.stderr.write(`${jsonPath} is not a JSON object; not changed\n`);
  process.exit(1);
}

const existing = config.mcpServers?.aimem;
if (existing) {
  // 이미 등록된 것은 다시 쓰지 않는다 (claude mcp get으로 확인하는 경로와 같은 동작). 기억 폴더가 다르면 알리기만 한다.
  const root = existing.env?.AIMEM_ROOT || '';
  if (!root || resolve(root).toLowerCase() !== resolve(memoryRoot).toLowerCase()) {
    process.stdout.write(`WARNING: Claude MCP server "aimem" in ${jsonPath} uses memory folder "${root || '(default)'}" but hooks will use "${memoryRoot}". Not changed.\n`);
  } else {
    process.stdout.write(`Claude MCP server "aimem" already registered: ${jsonPath}\n`);
  }
  process.exit(0);
}

config.mcpServers = { ...(config.mcpServers || {}), aimem: { type: 'stdio', command: 'node', args: [aimemPath, 'serve'], env: { AIMEM_ROOT: memoryRoot } } };
const newline = raw === '' || raw.endsWith('\n') ? '\n' : '';
writeFileSync(jsonPath, `${JSON.stringify(config, null, 2)}${newline}`, 'utf8');
process.stdout.write(`Claude MCP server "aimem" registered: ${jsonPath}\n`);
