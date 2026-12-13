/**
 * 标签运行时：两个壳（扩展 / 油猴）共用的「按 bvid 记标签 → 命中规则就隐藏卡片」逻辑。
 *
 * 之前这段在两个入口各写了一遍，字段少改一处就会漂移；这里收成一份，
 * 具体差异（规则从哪来、记录怎么写、卡片怎么隐藏）用回调注入。
 */
import { extractTitle, hideCard } from './dom';
import { zlog } from './log';
import type { Settings } from './types';
import { extractCardInfo } from './rules/domCard';
import { matchCard, type CompiledRules } from './rules/rules';

export interface TagRuntimeOptions {
  /** 取当前编译后的规则；为 null 表示还没就绪 */
  getRules: () => CompiledRules | null;
  /** 记录一次命中（两个壳的记录存储不同） */
  record: (title: string, reason: string) => void;
  /** 卡片选择器，默认与扫描器一致 */
  cardSelector?: string;
  doc?: Document;
  /** 隐藏卡片，默认走 core/dom 的 hideCard */
  hide?: (card: Element) => void;
}

export interface TagRuntime {
  tagsOf: (bvid: string) => string[];
  /** 记下某个视频的标签（预取/悬停都会调用） */
  remember: (bvid: string, tags: string[]) => void;
  /** 收下标签后，对页面上同一个 bvid 的卡片补一次判定 */
  apply: (bvid: string, tags: string[]) => void;
  /** 设置面板改了标签规则后，把已经缓存过的标签重判一遍 */
  reapplyAll: (matched: (tags: string[]) => boolean) => void;
  size: () => number;
}

const DEFAULT_SELECTOR = '.bili-video-card, .feed-card';

export function createTagRuntime(opts: TagRuntimeOptions): TagRuntime {
  const doc = opts.doc ?? document;
  const selector = opts.cardSelector ?? DEFAULT_SELECTOR;
  const cache = new Map<string, string[]>();
  const hide = opts.hide ?? hideCard;

  const cardsFor = (bvid: string): Element[] =>
    Array.from(doc.querySelectorAll(`a[href*="${bvid}"]`))
      .map((a) => a.closest(selector))
      .filter((el): el is Element => !!el);

  const judge = (bvid: string, tags: string[]): void => {
    const rules = opts.getRules();
    if (!tags.length || !rules) return;
    for (const card of cardsFor(bvid)) {
      if (card.getAttribute('data-zbb') === '1') continue;
      const info = extractCardInfo(card, { detectAd: false });
      info.tags = tags;
      const hit = matchCard(info, rules);
      zlog('tag', `judge ${bvid}`, { tagCount: tags.length, hit: hit?.reason ?? null, tags: tags.slice(0, 20) });
      if (!hit) continue;
      opts.record(info.title || extractTitle(card), hit.reason);
      hide(card);
    }
  };

  return {
    tagsOf: (bvid) => (bvid ? (cache.get(bvid) ?? []) : []),
    remember: (bvid, tags) => {
      if (bvid) cache.set(bvid, tags);
    },
    apply: (bvid, tags) => {
      if (!bvid) return;
      cache.set(bvid, tags);
      judge(bvid, tags);
    },
    reapplyAll: (matched) => {
      for (const [bvid, tags] of cache) if (matched(tags)) judge(bvid, tags);
    },
    size: () => cache.size,
  };
}

/** 把标签加进规则（返回新规则；已存在则原样返回） */
export function withTagRule(rules: Settings['rules'], word: string): Settings['rules'] {
  const w = word.trim();
  if (!w || rules.tags.includes(w)) return rules;
  return { ...rules, tags: [...rules.tags, w] };
}