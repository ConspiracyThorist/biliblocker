/**
 * 拉视频标签（统一取数层）。
 *
 * 首页 feed 的列表项里没有标签，只能按 bvid 现查。预取、悬停共用这一层：
 *  - 成功的结果按 bvid 长期缓存（空数组也算成功：这个视频确实没标签），缓存条数有上限（1200）
 *  - 瞬时失败（网络错误 / 非 200 / 非风控业务码 / 解析失败）**不缓存**，只进 30 秒冷却，
 *    冷却后由扫描/预取重试——不能一次抖动就让这个视频整个会话拿不到标签
 *  - B 站风控码（-352 / -412 / -509 / -799，或 HTTP 412）触发**全局熔断**：
 *    暂停所有标签请求并指数退避（2s → … → 60s），恢复正常后再放行队列
 *  - 全局队列：并发 2、请求之间 150ms 间隔；同一 bvid 并发只发一次（in-flight 合并）
 *  - 双源兜底：主源（x/tag/archive/tags）瞬时失败时，再试第二源
 *    （x/web-interface/view/detail/tag）；风控码 / HTTP 412 直接熔断，不走第二源
 *  - 5 秒超时
 *
 * 注意：这里没有「每页最多请求 N 次」的上限——请求量由实际浏览的卡片数决定。
 */

import { zlog } from './log';

type SourceName = 'primary' | 'fallback';

interface TagSource {
  name: SourceName;
  url: (bvid: string) => string;
}

const SOURCES: TagSource[] = [
  {
    name: 'primary',
    url: (bvid) => `https://api.bilibili.com/x/tag/archive/tags?bvid=${encodeURIComponent(bvid)}`,
  },
  {
    name: 'fallback',
    url: (bvid) => `https://api.bilibili.com/x/web-interface/view/detail/tag?bvid=${encodeURIComponent(bvid)}`,
  },
];
const COOLDOWN_MS = 30_000;
const MAX_TAGS = 60;
const CACHE_MAX = 1200;
const CONCURRENCY = 2;
const GAP_MS = 150;
const RISK_CODES = new Set([-352, -412, -509, -799]);
const RISK_BASE_MS = 2000;
const RISK_MAX_MS = 60_000;
const RISK_MAX_STRIKES = 6;

export interface TagResult {
  /** true = 拿到确定结论（标签数组，可能为空）；false = 瞬时失败/冷却中/熔断中，可重试 */
  ok: boolean;
  tags: string[];
}

export interface TagDiagnostics {
  cacheSize: number;
  queueLength: number;
  active: number;
  cooldownCount: number;
  riskStrikes: number;
  riskRemainingMs: number;
  /** 第二源兜底成功过的次数 */
  fallbackHits: number;
  /** 最近一次两个来源都失败时的上下文 */
  lastFailure?: {
    bvid: string;
    source: SourceName;
    reason: string;
    code?: number;
  };
}

interface Task {
  bvid: string;
  sourceIndex: number;
  resolve: (result: TagResult) => void;
}

type Attempt =
  | { kind: 'ok'; tags: string[]; code: number }
  | { kind: 'risk'; code: number }
  | { kind: 'transient'; reason: string; code?: number };

/** 成功结果（含空数组） */
const cache = new Map<string, string[]>();
/** 正在进行的请求：同一 bvid 并发去重 */
const inflight = new Map<string, Promise<TagResult>>();
/** 失败冷却：只对瞬时失败生效，过期后可重试 */
const cooldown = new Map<string, number>();

// ---- 全局请求队列（并发 + 间隔） ----
const queue: Task[] = [];
let active = 0;

// ---- 风控熔断 ----
let riskStrikes = 0;
let riskUntil = 0;
let riskTimer: ReturnType<typeof setTimeout> | null = null;
/** 测试用：所有排队/间隔定时器，reset 时清掉 */
const timers = new Set<ReturnType<typeof setTimeout>>();
let fallbackHits = 0;
let lastFailure: TagDiagnostics['lastFailure'];

function later(fn: () => void, ms: number): void {
  const t = setTimeout(() => {
    timers.delete(t);
    fn();
  }, ms);
  timers.add(t);
}

function riskBlocked(): boolean {
  return Date.now() < riskUntil;
}

function noteRisk(code: number, source: SourceName): void {
  riskStrikes = Math.min(riskStrikes + 1, RISK_MAX_STRIKES);
  const pause = Math.min(RISK_MAX_MS, RISK_BASE_MS * 2 ** (riskStrikes - 1));
  riskUntil = Date.now() + pause;
  zlog('tag', '风控熔断', { code, source, strikes: riskStrikes, pauseMs: pause });
  if (!riskTimer) {
    riskTimer = setTimeout(() => {
      riskTimer = null;
      pump();
    }, pause + 20);
    timers.add(riskTimer);
  }
}

function noteCode(code: number): void {
  if (code === 0 && riskStrikes && !riskBlocked()) riskStrikes = 0;
}

function remember(bvid: string, tags: string[]): void {
  if (cache.size >= CACHE_MAX && !cache.has(bvid)) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(bvid, tags);
}

async function request(bvid: string, source: TagSource): Promise<Attempt> {
  let res: Response;
  try {
    res = await fetch(source.url(bvid), {
      credentials: 'omit',
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(5000) : undefined,
    });
  } catch {
    return { kind: 'transient', reason: 'network' };
  }
  // B 站风控有时直接返回 HTTP 412
  if (res.status === 412) return { kind: 'risk', code: -412 };
  if (!res.ok) return { kind: 'transient', reason: `http ${res.status}`, code: res.status };

  let json: { code?: number; data?: Array<{ tag_name?: string }> };
  try {
    json = (await res.json()) as typeof json;
  } catch {
    return { kind: 'transient', reason: 'parse' };
  }

  const code = Number(json.code ?? NaN);
  if (RISK_CODES.has(code)) return { kind: 'risk', code };
  if (code === 0) {
    if (!Array.isArray(json.data)) return { kind: 'transient', reason: 'shape', code };
    const tags = json.data
      .map((t) => String(t.tag_name ?? '').trim())
      .filter(Boolean)
      .slice(0, MAX_TAGS);
    return { kind: 'ok', tags, code };
  }
  // 非风控业务码不能当成「确定没标签」，否则一次临时错误会被永久缓存成空结果
  return { kind: 'transient', reason: 'code', code: Number.isFinite(code) ? code : undefined };
}

async function runTask(task: Task): Promise<void> {
  const source = SOURCES[task.sourceIndex];
  zlog('tag', `fetch ${task.bvid}`, { source: source.name });
  const outcome = await request(task.bvid, source);
  if (outcome.kind === 'ok') {
    noteCode(outcome.code);
    remember(task.bvid, outcome.tags);
    if (source.name === 'fallback') fallbackHits += 1;
    lastFailure = undefined;
    zlog('tag', `ok ${task.bvid}`, {
      source: source.name,
      count: outcome.tags.length,
      tags: outcome.tags.slice(0, 20),
      ...(outcome.code !== 0 ? { code: outcome.code } : {}),
    });
    task.resolve({ ok: true, tags: outcome.tags });
    return;
  }
  if (outcome.kind === 'risk') {
    noteRisk(outcome.code, source.name);
    task.resolve({ ok: false, tags: [] });
    return;
  }
  if (task.sourceIndex + 1 < SOURCES.length) {
    zlog('tag', `retry ${task.bvid}`, {
      source: source.name,
      reason: outcome.reason,
      ...(outcome.code !== undefined ? { code: outcome.code } : {}),
    });
    // 放回队列头部、按原有间隔重新调度，仍受并发/熔断约束
    queue.unshift({ ...task, sourceIndex: task.sourceIndex + 1 });
    return;
  }
  cooldown.set(task.bvid, Date.now() + COOLDOWN_MS);
  lastFailure = {
    bvid: task.bvid,
    source: source.name,
    reason: outcome.reason,
    ...(outcome.code !== undefined ? { code: outcome.code } : {}),
  };
  zlog('tag', `fail ${task.bvid}`, {
    source: source.name,
    reason: outcome.reason,
    ...(outcome.code !== undefined ? { code: outcome.code } : {}),
    retryAfterMs: COOLDOWN_MS,
  });
  task.resolve({ ok: false, tags: [] });
}

function pump(): void {
  if (riskBlocked()) {
    if (!riskTimer) {
      const wait = Math.max(0, riskUntil - Date.now()) + 20;
      riskTimer = setTimeout(() => {
        riskTimer = null;
        pump();
      }, wait);
      timers.add(riskTimer);
    }
    return;
  }
  while (active < CONCURRENCY && queue.length) {
    const task = queue.shift()!;
    active += 1;
    void runTask(task).finally(() => {
      later(() => {
        active -= 1;
        pump();
      }, GAP_MS);
    });
  }
}

/**
 * 查一个视频的标签。
 * 返回 ok=false 表示这次没拿到确定结论（失败/冷却中/熔断中），调用方应稍后重试，
 * 不能把它当作「这个视频没有标签」。
 */
export function fetchVideoTags(bvid: string): Promise<TagResult> {
  if (!bvid) return Promise.resolve({ ok: false, tags: [] });

  if (cache.has(bvid)) return Promise.resolve({ ok: true, tags: cache.get(bvid)! });

  const running = inflight.get(bvid);
  if (running) return running;

  if (riskBlocked()) return Promise.resolve({ ok: false, tags: [] });

  const until = cooldown.get(bvid);
  if (until !== undefined) {
    if (Date.now() < until) return Promise.resolve({ ok: false, tags: [] });
    cooldown.delete(bvid);
  }

  let resolve!: (result: TagResult) => void;
  const promise = new Promise<TagResult>((r) => {
    resolve = r;
  });
  inflight.set(bvid, promise);
  // 任务完成时先清 in-flight，再兑现 promise
  queue.push({
    bvid,
    sourceIndex: 0,
    resolve: (result) => {
      inflight.delete(bvid);
      resolve(result);
    },
  });
  pump();
  return promise;
}

/** 仅供测试：清空所有缓存、冷却、队列与熔断状态 */
export function resetTagCache(): void {
  cache.clear();
  inflight.clear();
  cooldown.clear();
  queue.length = 0;
  riskStrikes = 0;
  riskUntil = 0;
  active = 0;
  fallbackHits = 0;
  lastFailure = undefined;
  for (const t of timers) clearTimeout(t);
  timers.clear();
  riskTimer = null;
}

/** 诊断用：当前标签取数层的状态（面板「开发者选项」展示） */
export function getTagDiagnostics(): TagDiagnostics {
  const now = Date.now();
  let cooldownCount = 0;
  for (const until of cooldown.values()) if (until > now) cooldownCount += 1;
  return {
    cacheSize: cache.size,
    queueLength: queue.length,
    active,
    cooldownCount,
    riskStrikes,
    riskRemainingMs: Math.max(0, riskUntil - now),
    fallbackHits,
    ...(lastFailure ? { lastFailure: { ...lastFailure } } : {}),
  };
}
