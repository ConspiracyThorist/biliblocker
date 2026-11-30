/**
 * 规则页「快速添加」的解析。
 *
 * 老版本只靠正则猜类型：`2024` 被当成 UID、想加 UP 名得知道 `up:` 前缀，加错了还改不了。
 * 现在拆成「先选类型，再输入」：选了具体类型就不猜；自动模式只做保守判断。
 *
 * 判定规则的解释不写在界面上——那属于说明文字，统一收进「!」图标的 tooltip（见 AUTO_HINT）。
 *
 * 注意：`title:` / `up:` / `part:` 这些**作用域前缀**会被原样保留进关键词列表，
 * 由 `compileScopedKeywords` 解释（字段包含匹配），不要拆成前缀 + 值。
 */

export type QuickKind = 'auto' | 'keyword' | 'up' | 'uid' | 'bv' | 'regex' | 'partition' | 'allow' | 'tags';

export type QuickTarget = 'keyword' | 'up' | 'uid' | 'bv' | 'partition' | 'allow' | 'tags';

export interface QuickHit {
  /** 落到哪一类规则；keyword 里可能带 title: / up: / part: 作用域 */
  target: QuickTarget;
  /** 存进规则列表的值 */
  value: string;
}

export interface QuickParseResult {
  hits: QuickHit[];
  skipped: string[];
}

const KIND_LABEL: Record<QuickTarget | 'regex', string> = {
  keyword: '标题关键词',
  up: 'UP 主名',
  uid: 'UID',
  bv: 'BV 号',
  regex: '正则',
  partition: '分区',
  allow: '白名单',
  tags: '标签',
};

export function kindLabel(kind: QuickTarget | 'regex'): string {
  return KIND_LABEL[kind];
}

/** 自动模式的判定规则；只出现在「!」的 tooltip 里 */
export const AUTO_HINT =
  '自动判断：/…/ 当正则；BV 号当单视频；5 位以上纯数字当 UID；其余当标题关键词。写 up: / title: / part: 可限定匹配字段。';

/** `/pattern/flags`，允许 pattern 内出现转义斜杠 */
export function isRegexLiteral(text: string): boolean {
  if (text.length < 3 || text[0] !== '/') return false;
  for (let i = text.length - 1; i > 0; i -= 1) {
    if (text[i] !== '/') continue;
    let slashes = 0;
    for (let j = i - 1; j >= 0 && text[j] === '\\'; j -= 1) slashes += 1;
    if (slashes % 2 === 1) continue;
    if (!/^[dgimsuvy]*$/.test(text.slice(i + 1))) continue;
    return i > 1;
  }
  return false;
}

export function regexBody(text: string): string {
  const end = text.lastIndexOf('/');
  if (end <= 0) return text;
  return text.slice(1, end);
}

/** 把 `/pattern/flags` 还原成带斜杠的形式（存进关键词列表时要保留） */
export function asRegexLiteral(body: string): string {
  return body.startsWith('/') && isRegexLiteral(body) ? body : `/${body.replace(/\//g, '\\/')}/`;
}

function looksLikeBv(text: string): boolean {
  return /^BV[0-9A-Za-z]{6,}$/i.test(text);
}

const SCOPED = /^(title|up|part(?:ition)?)\s*[:：]\s*(\S[\s\S]*)$/i;

/** 单行解析。`kind` 为 'auto' 时才做判断。 */
export function parseQuickLine(raw: string, kind: QuickKind = 'auto'): QuickHit | null {
  const text = raw.trim();
  if (!text) return null;

  // 1) 作用域前缀：原样保留进关键词，由编译期解释
  if (SCOPED.test(text)) return { target: 'keyword', value: text };

  // 2) 其它显式前缀：uid: / bv: / allow: / re:
  const prefixed = text.match(/^(uid|bv|allow|re(?:gex)?)\s*[:：]\s*(.+)$/i);
  if (prefixed) {
    const token = prefixed[1].toLowerCase();
    const value = prefixed[2].trim();
    if (token === 'uid') return { target: 'uid', value };
    if (token === 'bv') return { target: 'bv', value };
    if (token === 'allow') return { target: 'allow', value };
    return { target: 'keyword', value: asRegexLiteral(value) };
  }

  // 3) 用户显式选了类型
  if (kind !== 'auto') {
    if (kind === 'regex') return { target: 'keyword', value: isRegexLiteral(text) ? text : asRegexLiteral(text) };
    return { target: kind, value: text };
  }

  // 4) 自动判断
  if (isRegexLiteral(text)) return { target: 'keyword', value: text };
  if (looksLikeBv(text)) return { target: 'bv', value: text };
  if (/^\d+$/.test(text) && text.length >= 5) return { target: 'uid', value: text };
  return { target: 'keyword', value: text };
}

/** 多行粘贴：逐行解析，空行忽略 */
export function parseQuickInput(text: string, kind: QuickKind = 'auto'): QuickParseResult {
  const hits: QuickHit[] = [];
  const skipped: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const hit = parseQuickLine(line, kind);
    if (hit) hits.push(hit);
    else skipped.push(line.trim());
  }
  return { hits, skipped };
}
