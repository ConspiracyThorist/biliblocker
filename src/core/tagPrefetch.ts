import type { TagResult } from './tags';

/**
 * 标签预取（触发层）。
 *
 * 标签得按 bvid 现查，不能像其它维度那样从 feed 里直接拿。这里只负责决定「什么时候去查」，
 * 限速/缓存/去重/冷却/熔断都在 core/tags.ts 的统一取数层里（悬停也共用那一层）：
 *  - 只有配置了标签规则才真正发请求（`enabled`），否则一次都不查
 *  - 只查进入过视口的卡片（IntersectionObserver），滚动加载的新卡片也会持续观察
 *  - **没有每页总次数上限**：视口里的卡都会进入取数队列，直到拿到确定结论
 *  - 瞬时失败不记为已完成，下一轮扫描会再试（取数层会先冷却/熔断，避免打爆）
 *  - 已被其它规则隐藏的卡不再查标签
 */

export interface TagPrefetchOptions {
  doc?: Document;
  cardSelector: string;
  bvidOf: (card: Element) => string;
  /** 取卡片标题，仅用于「未确定卡片提示」展示，可取不到 */
  titleOf?: (card: Element) => string;
  fetchTags: (bvid: string) => Promise<TagResult>;
  /** 拿到标签后回调（一般在这里判断规则并隐藏卡片） */
  onTags: (bvid: string, tags: string[]) => void;
  /** 只有返回 true 才发请求（没配标签规则时省掉全部请求） */
  enabled?: () => boolean;
  /** 测试用：重新观察卡片的间隔，默认 2000ms */
  scanIntervalMs?: number;
}

export interface TagPrefetchHandle {
  /** 立刻开始（load 之后会自动调用一次，重复调用无副作用） */
  start: () => void;
  /** 配置变了（例如刚加了一条标签规则）：重新扫一遍当前卡片 */
  refresh: () => void;
  stop: () => void;
  /** 诊断：当前页面标签查询的确定性状态 */
  getStatus: () => {
    done: number;
    pending: Array<{ bvid: string; title: string }>;
    failed: Array<{ bvid: string; title: string }>;
  };
}

export function prefetchTags(opts: TagPrefetchOptions): TagPrefetchHandle {
  const doc = opts.doc ?? document;
  const win = doc.defaultView;
  const scanIntervalMs = opts.scanIntervalMs ?? 2000;

  /** 已经拿到确定结果的 bvid（不再请求） */
  const done = new Set<string>();
  /** 请求进行中的 bvid（避免同一张卡重复调用取数层） */
  const pending = new Set<string>();
  const pendingInfo = new Map<string, { bvid: string; title: string }>();
  const failed = new Map<string, { bvid: string; title: string }>();
  let started = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let observer: IntersectionObserver | null = null;

  const shouldRun = (): boolean => !stopped && (opts.enabled ? opts.enabled() : true);

  const fetchCard = (card: Element): void => {
    if (stopped || !shouldRun()) return;
    if (card.closest('[data-zbb="1"]')) return;
    const bvid = opts.bvidOf(card);
    if (!bvid || done.has(bvid) || pending.has(bvid)) return;
    pending.add(bvid);
    const title = (opts.titleOf?.(card) ?? '').slice(0, 60);
    pendingInfo.set(bvid, { bvid, title });
    opts
      .fetchTags(bvid)
      .then((result) => {
        pending.delete(bvid);
        pendingInfo.delete(bvid);
        if (stopped || !result.ok) {
          // 瞬时失败：不记完成，下一轮扫描重试
          if (!stopped && !result.ok) failed.set(bvid, { bvid, title });
          return;
        }
        failed.delete(bvid);
        done.add(bvid);
        if (result.tags.length) opts.onTags(bvid, result.tags);
      })
      .catch(() => {
        pending.delete(bvid);
        pendingInfo.delete(bvid);
        failed.set(bvid, { bvid, title });
      });
  };

  const scan = (): void => {
    if (!shouldRun() || !doc.documentElement) return;
    const cards = Array.from(doc.querySelectorAll(opts.cardSelector));
    if (!win || typeof win.IntersectionObserver !== 'function') {
      for (const card of cards) fetchCard(card);
      return;
    }
    if (!observer) {
      observer = new win.IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            observer?.unobserve(entry.target);
            fetchCard(entry.target);
          }
        },
        { rootMargin: '200px' },
      );
    }
    for (const card of cards) observer.observe(card);
  };

  /** 只装一次观察循环：refresh 早于 start 时也要能装起来 */
  const ensureLoop = (): void => {
    if (timer || stopped) return;
    timer = setInterval(() => {
      if (stopped || doc.hidden) return;
      scan();
    }, scanIntervalMs);
  };

  const start = (): void => {
    if (started || stopped || !doc.documentElement) return;
    started = true;
    scan();
    ensureLoop();
  };

  const refresh = (): void => {
    if (stopped) return;
    scan();
    ensureLoop();
  };

  /**
   * 首屏优先，但不能只靠 requestIdleCallback：
   * 后台标签页 / 无头环境里空闲回调可能长期不触发，那样预取永远不开始——
   * 表现就是「标签规则有时生效有时不生效」。所以再挂一个定时兜底，谁先到谁启动。
   */
  const scheduleStart = (): void => {
    const idle = (win && (win as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback) || null;
    if (idle) idle(start, { timeout: 2500 });
    setTimeout(start, 2000);
  };

  if (doc.readyState === 'complete') {
    scheduleStart();
  } else {
    win?.addEventListener?.('load', scheduleStart);
  }

  return {
    start,
    refresh,
    getStatus: () => {
      const pendingList = [...pendingInfo.values()];
      const failedList = [...failed.values()].filter((x) => !pendingInfo.has(x.bvid));
      return { done: done.size, pending: pendingList, failed: failedList };
    },
    stop: () => {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      observer?.disconnect();
      observer = null;
    },
  };
}
