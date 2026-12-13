/**
 * 拉视频标签。
 *
 * 首页 feed 的列表项里没有标签，只能按 bvid 现查。规则：
 *  - 成功的结果按 bvid 长期缓存（空数组也算成功：这个视频确实没标签）
 *  - 失败（网络错误 / 非 200 / 风控）**不缓存**，只进 30 秒冷却，避免一次抖动就让
 *    这个视频整个会话都拿不到标签——那会表现为「标签规则有时不生效」
 *  - 5 秒超时；失败返回空数组，不影响其它功能
 *  - 返回完整标签列表（上限 60）：屏蔽要按全部标签判定，展示层再截前 12 个，
 *    之前在这里就截 12 个，导致排在后面的标签永远匹配不到
 */

import { zlog } from './log';

const ENDPOINT = 'https://api.bilibili.com/x/tag/archive/tags?bvid=';
const COOLDOWN_MS = 30_000;
const MAX_TAGS = 60;

/** 成功结果（含空数组） */
const cache = new Map<string, string[]>();
/** 正在进行的请求：同一 bvid 并发去重 */
const inflight = new Map<string, Promise<string[]>>();
/** 失败冷却：只对失败生效，过期后可重试 */
const cooldown = new Map<string, number>();

/** 返回 null 表示这次请求失败（可重试），数组表示接口给了确定结果 */
async function request(bvid: string): Promise<string[] | null> {
  try {
    const res = await fetch(`${ENDPOINT}${encodeURIComponent(bvid)}`, {
      credentials: 'omit',
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(5000) : undefined,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { code?: number; data?: Array<{ tag_name?: string }> };
    if (json.code !== 0 || !Array.isArray(json.data)) return null;
    return json.data
      .map((t) => String(t.tag_name ?? '').trim())
      .filter(Boolean)
      .slice(0, MAX_TAGS);
  } catch {
    return null;
  }
}

/** 查一个视频的标签；成功结果只取一次，失败按冷却重试 */
export function fetchVideoTags(bvid: string): Promise<string[]> {
  if (!bvid) return Promise.resolve([]);
  const hit = cache.get(bvid);
  if (hit) return Promise.resolve(hit);

  const until = cooldown.get(bvid);
  if (until !== undefined) {
    if (Date.now() < until) {
      zlog('tag', `cooldown ${bvid}`);
      return Promise.resolve([]);
    }
    cooldown.delete(bvid);
  }

  const running = inflight.get(bvid);
  if (running) return running;

  zlog('tag', `fetch ${bvid}`);

  const task = request(bvid)
    .then((tags) => {
      if (tags) {
        cache.set(bvid, tags);
        zlog('tag', `ok ${bvid}`, { count: tags.length, tags: tags.slice(0, 20) });
        return tags;
      }
      cooldown.set(bvid, Date.now() + COOLDOWN_MS);
      zlog('tag', `fail ${bvid}`);
      return [] as string[];
    })
    .finally(() => {
      inflight.delete(bvid);
    });

  inflight.set(bvid, task);
  return task;
}

/** 仅供测试：清空所有缓存与冷却 */
export function resetTagCache(): void {
  cache.clear();
  inflight.clear();
  cooldown.clear();
}
