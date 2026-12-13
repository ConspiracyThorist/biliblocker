import { zlog } from './log';

/**
 * 标签预取。
 *
 * 标签得按 bvid 现查，不能像其它维度那样从 feed 里直接拿。为了避免拖慢首屏，
 * 这里只在页面 load 之后、空闲时才开始，并且：
 *  - 只有配置了标签规则才真正发请求（`enabled`），否则一次都不查
 *  - 只查进入过视口的卡片（IntersectionObserver），滚动加载的新卡片也会持续观察
 *  - 并发 3、每个请求之间 120ms 冷却（照抄 biliHoyoFairy 的取值）
 *  - 每页上限 60 次，超了就只用已有缓存
 *  - 同一个 bvid 最多试 2 次：空结果可能是接口抖动，不能一次失败就永久放弃
 */

export interface TagPrefetchOptions {
  doc?: Document;
  cardSelector: string;
  bvidOf: (card: Element) => string;
  fetchTags: (bvid: string) => Promise<string[]>;
  /** 拿到标签后回调（一般在这里判断规则并隐藏卡片） */
  onTags: (bvid: string, tags: string[]) => void;
  /** 只有返回 true 才发请求（没配标签规则时省掉全部请求） */
  enabled?: () => boolean;
  limit?: number;
  concurrency?: number;
  gapMs?: number;
}

export interface TagPrefetchHandle {
  /** 立刻开始（load 之后会自动调用一次，重复调用无副作用） */
  start: () => void;
  /** 配置变了（例如刚加了一条标签规则）：重新扫一遍当前卡片 */
  refresh: () => void;
  stop: () => void;
}

const MAX_ATTEMPTS = 2;

export function prefetchTags(opts: TagPrefetchOptions): TagPrefetchHandle {
  const doc = opts.doc ?? document;
  const win = doc.defaultView;
  const limit = opts.limit ?? 120;
  const concurrency = opts.concurrency ?? 2;
  const gapMs = opts.gapMs ?? 150;

  /** 已经成功拿到结果的 bvid（不再请求） */
  const done = new Set<string>();
  /** 试过几次（失败可重试，最多 MAX_ATTEMPTS 次） */
  const attempts = new Map<string, number>();
  const queue: string[] = [];
  let active = 0;
  let started = false;
  let stopped = false;

  const shouldRun = (): boolean => !stopped && (opts.enabled ? opts.enabled() : true);

  const pump = (): void => {
    if (!shouldRun()) return;
    while (active < concurrency && queue.length) {
      const bvid = queue.shift()!;
      active += 1;
      opts
        .fetchTags(bvid)
        .then((tags) => {
          if (stopped) return;
          if (tags.length > 0) {
            done.add(bvid);
            opts.onTags(bvid, tags);
            return;
          }
          // 空结果：可能是这个视频真的没标签，也可能是接口抖动，允许再试一次
          const n = (attempts.get(bvid) ?? 0) + 1;
          attempts.set(bvid, n);
          if (n < MAX_ATTEMPTS) queue.push(bvid);
        })
        .catch(() => undefined)
        .finally(() => {
          setTimeout(() => {
            active -= 1;
            pump();
          }, gapMs);
        });
    }
  };

  const enqueue = (card: Element): void => {
    const bvid = opts.bvidOf(card);
    if (stopped || !bvid || done.has(bvid) || queue.includes(bvid)) return;
    // 已经被别的规则藏掉的卡不用再查标签：省请求，也省得白判
    if (card.closest('[data-zbb="1"]')) return;
    if (done.size >= limit) {
      zlog('tag', 'prefetch 已达上限', { limit, skipped: bvid });
      return;
    }
    queue.push(bvid);
    pump();
  };

  let observer: IntersectionObserver | null = null;

  const scan = (): void => {
    if (!shouldRun() || !doc.documentElement) return;
    const cards = Array.from(doc.querySelectorAll(opts.cardSelector));
    if (!win || typeof win.IntersectionObserver !== 'function') {
      for (const card of cards) enqueue(card);
      return;
    }
    if (!observer) {
      observer = new win.IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            observer?.unobserve(entry.target);
            enqueue(entry.target);
          }
        },
        { rootMargin: '200px' },
      );
    }
    for (const card of cards) observer.observe(card);
  };

  /** 只装一次观察循环：refresh 早于 start 时也要能装起来 */
  let loop = false;
  const ensureLoop = (): void => {
    if (loop || stopped) return;
    loop = true;
    // 持续观察之后新出现的卡片（滚动加载）；没配标签规则时 shouldRun 为假，自然停手
    setInterval(() => {
      if (stopped || doc.hidden) return;
      scan();
    }, 2000);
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
    const idle = (win as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void } | null)
      ?.requestIdleCallback;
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
    stop: () => {
      stopped = true;
      observer?.disconnect();
    },
  };
}
