/**
 * 拉视频标签。
 *
 * 首页 feed 的列表项里没有标签，只能按 bvid 现查。这里做三件事：
 *  - 只查一次：按 bvid 缓存结果（含失败，避免反复打接口）
 *  - 5 秒超时：接口卡住时不要把浮层一直写着「加载中」
 *  - 失败就返回空数组：标签是锦上添花，不能影响别的功能
 */

const ENDPOINT = 'https://api.bilibili.com/x/tag/archive/tags?bvid=';

const cache = new Map<string, Promise<string[]>>();

async function request(bvid: string): Promise<string[]> {
  const res = await fetch(`${ENDPOINT}${encodeURIComponent(bvid)}`, {
    credentials: 'omit',
    signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(5000) : undefined,
  });
  if (!res.ok) return [];
  const json = (await res.json()) as { code?: number; data?: Array<{ tag_name?: string }> };
  if (json.code !== 0 || !Array.isArray(json.data)) return [];
  return json.data
    .map((t) => String(t.tag_name ?? '').trim())
    .filter(Boolean)
    .slice(0, 12);
}

/** 查一个视频的标签；同一个 bvid 只真正请求一次 */
export function fetchVideoTags(bvid: string): Promise<string[]> {
  if (!bvid) return Promise.resolve([]);
  const hit = cache.get(bvid);
  if (hit) return hit;
  const task = request(bvid).catch(() => [] as string[]);
  cache.set(bvid, task);
  return task;
}

/** 仅供测试：清空缓存 */
export function resetTagCache(): void {
  cache.clear();
}
