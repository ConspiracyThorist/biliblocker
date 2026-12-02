import type { MatchResult } from './types';

export interface PruneHooks {
  match: (title: string) => MatchResult;
  onHit: (title: string, result: MatchResult) => void;
  /** UP 库命中：返回 true 则整条移除，不再走标题匹配 */
  shouldDrop?: (item: unknown) => boolean;
  /**
   * 规则判定（关键词/UP/BV/分区/数值/卡片类型）：
   * 拿到整个列表项而不是标题，因为规则要看播放量、时长、UP、分区这些字段。
   * 返回非 null 表示命中。放在标题匹配之前——规则是用户显式配置的，优先级更高。
   */
  matchItem?: (item: unknown) => MatchResult | null;
}

/** B 站 feed 卡片一定带的字段，用来避免误剪评论区之类的无关数组 */
const CARD_KEYS = ['bvid', 'aid', 'goto', 'cid'];

/** 没有标题、但类型明确的卡片（广告 / 直播 / 番剧 / 漫画）：同样算卡，好让规则层按类型剪掉 */
const TYPED_GOTO = new Set(['ad', 'live', 'cm', 'bangumi', 'ogv', 'cinema', 'film']);

function looksLikeCard(el: unknown): el is { title: string } {
  if (!el || typeof el !== 'object' || Array.isArray(el)) return false;
  const obj = el as Record<string, unknown>;
  const hasTitle = typeof obj.title === 'string' && obj.title.trim() !== '';
  const typed = typeof obj.goto === 'string' && TYPED_GOTO.has(obj.goto.toLowerCase());
  if (!hasTitle && !typed) return false;
  return CARD_KEYS.some((k) => k in obj);
}

/**
 * 通用 JSON 剪枝：递归找"元素长得像视频卡片"的数组，命中则原地 splice 掉。
 *
 * 不做路径硬编码（data.item[].title），是因为 B 站换字段/换层级很常见；
 * 按"元素形状"识别，改层级不用改代码。解析失败由调用方原样放行。
 */
export function pruneFeed(root: unknown, hooks: PruneHooks): number {
  let removed = 0;
  const maxDepth = 14;

  const walk = (node: unknown, depth: number): void => {
    if (!node || typeof node !== 'object' || depth > maxDepth) return;

    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i -= 1) {
        const el = node[i];
        if (looksLikeCard(el)) {
          if (hooks.shouldDrop?.(el)) {
            node.splice(i, 1);
            removed += 1;
            continue;
          }
          const byRule = hooks.matchItem?.(el);
          if (byRule?.hit) {
            hooks.onHit(typeof el.title === 'string' ? el.title : '', byRule);
            node.splice(i, 1);
            removed += 1;
            continue;
          }
          const title = typeof el.title === 'string' ? el.title : '';
          if (!title) {
            walk(el, depth + 1);
            continue;
          }
          const result = hooks.match(title);
          if (result.hit) {
            hooks.onHit(el.title, result);
            node.splice(i, 1);
            removed += 1;
            continue;
          }
        }
        walk(el, depth + 1);
      }
      return;
    }

    for (const key of Object.keys(node as Record<string, unknown>)) {
      walk((node as Record<string, unknown>)[key], depth + 1);
    }
  };

  walk(root, 0);
  return removed;
}
