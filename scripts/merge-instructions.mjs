// 전역 AGENTS.md · CLAUDE.md에 aimem 기록 기준 블록을 넣거나, 이미 있으면 새 내용으로 바꾼다. 블록 밖의 글은 그대로 둔다.
// 사용: node merge-instructions.mjs <대상 파일> <블록 파일(scripts/aimem-agents.md)>
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const START = '<!-- aimem-memory-instructions -->';
const END = '<!-- /aimem-memory-instructions -->';
const BOM = String.fromCharCode(0xfeff);
const [targetPath, blockPath] = process.argv.slice(2);
if (!targetPath || !blockPath) {
  process.stderr.write('usage: merge-instructions.mjs <target .md> <block .md>\n');
  process.exit(1);
}
const stripBom = (value) => (value.startsWith(BOM) ? value.slice(1) : value);
const text = existsSync(targetPath) ? stripBom(readFileSync(targetPath, 'utf8')) : '';
const eol = text.includes('\r\n') ? '\r\n' : '\n';
const block = stripBom(readFileSync(blockPath, 'utf8')).trim().replace(/\r?\n/g, eol);

let next;
const start = text.indexOf(START);
if (start < 0) {
  next = `${`${text.trimEnd()}${eol}${eol}${block}`.trimStart()}${eol}`;
} else {
  let end = text.indexOf(END, start);
  if (end >= 0) {
    end += END.length;
  } else {
    // 0.2.1까지 넣은 블록은 끝 표시가 없다: 시작 표시 줄, "## 기억 (aimem)" 줄, 이어지는 0.2.1 기록 기준 줄까지가 블록이다.
    // 그 뒤에 사용자가 이어 붙인 "- " 줄은 남긴다.
    const OLD_LINES = new Set([
      '- 사용자가 방향 · 결정 · 일하는 방식 지시를 말하면 aimem의 memory_record로 남긴다. 잡담 · 한 번 묻고 끝나는 질문은 남기지 않는다.',
      '- 오래 가는 큰 줄기는 "방향", 내가 일하는 방식은 "지시", 구체적인 선택은 "결정", 사실 · 참고는 "메모"로 남긴다.',
      '- 남기기 전에 memory_recall로 같은 주제가 있는지 찾는다. 있으면 memory_supersede로 바꾼다.',
      '- 대화 원문은 자동으로 저장되니 옮겨 적지 않는다. 대신 "왜"와 "버린 안"을 대화에서 나온 그대로 짧게 적는다.',
      '- 지난 결정이나 이유를 묻거나 근거가 필요하면 먼저 memory_recall을 한다.',
      '- 남겼으면 한 줄로 알린다: "기억에 남김: <제목>".',
    ]);
    const lines = text.slice(start).split(/\r?\n/);
    let count = 1;
    if (lines[count]?.trim() === '## 기억 (aimem)') count += 1;
    while (count < lines.length && OLD_LINES.has(lines[count].trimEnd())) count += 1;
    end = start + lines.slice(0, count).join(eol).length;
  }
  next = text.slice(0, start) + block + text.slice(end);
}
if (next !== text) writeFileSync(targetPath, next, 'utf8');
