import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const source = new URL('../aimem.mjs', import.meta.url);
const text = await readFile(source, 'utf8');
if (!text.includes("startMcpServer")) throw new Error('aimem.mjs가 완전하지 않습니다.');
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
await copyFile(source, new URL('../dist/aimem.mjs', import.meta.url));
console.log(`dist/aimem.mjs 생성 (${Buffer.byteLength(text)} bytes)`);
