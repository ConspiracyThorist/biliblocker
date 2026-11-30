/**
 * 标签预取。
 *
 * 标签得按 bvid 现查，不能像其它维度那样从 feed 里直接拿。为了避免拖慢首屏，
 * 这里只在页面 load 之后、空闲时才开始，并且：
 *  - 只查进入过视口的卡片（IntersectionObserver）
 *  - 并发 3、每个请求之间 120ms 冷却（照抄 biliHoyoFairy 的取值）
 *  - 每页上限 40 次，超了就只用已有缓存
 *  - 同一个 bvid 只查一次（fetchTags 内部也有缓存）
 */

export interface TagPrefetchOptions {
  doc?: Document;
  cardSelector: string;
  bvidOf: (card: Element) => string;
  fetchTags: (bvid: string) => Promise<string[]>;
  /** 拿到标签后回调（一般在这里判断规则并隐藏卡片） */
  onTags: (bvid: string, tags: string[]) => void;
  limit?: number;
  concurrency?: number;
  gapMs?: number;
}

export interface TagPrefetchHandle {
  /** 立刻开始（load 之后会自动调用一次，重复调用无副作用） */
  start: () => void;
  stop: () => void;
}

export function prefetchTags(opts: TagPrefetchOptions): TagPrefetchHandle {
  const doc = opts.doc ?? document;
  const win = doc.defaultView;
  const limit = opts.limit ?? 40;
  const concurrency = opts.concurrency ?? 3;
  const gapMs = opts.gapMs ?? 120;

  const seen = new Set<string>();
  const queue: string[] = [];
  let active = 0;
  let started = false;
  let stopped = false;

  const pump = (): void => {
    if (stopped) return;
    while (active < concurrency && queue.length) {
      const bvid = queue.shift()!;
      active += 1;
      opts
        .fetchTags(bvid)
        .then((tags) => {
          if (!stopped) opts.onTags(bvid, tags);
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

  const enqueue = (bvid: string): void => {
    if (stopped || !bvid || seen.has(bvid) || seen.size >= limit) return;
    seen.add(bvid);
    queue.push(bvid);
    pump();
  };

  let observer: IntersectionObserver | null = null;

  const start = (): void => {
    if (started || stopped || !doc.documentElement) return;
    started = true;

    const scan = (): void => {
      const cards = Array.from(doc.querySelectorAll(opts.cardSelector));
      if (!win || typeof win.IntersectionObserver !== 'function') {
        // 没有 IntersectionObserver（老环境/测试）：直接按顺序查，仍然受 limit 限制
        for (const card of cards) enqueue(opts.bvidOf(card));
        return;
      }
      observer = new win.IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            observer?.unobserve(entry.target);
            enqueue(opts.bvidOf(entry.target));
          }
        },
        { rootMargin: '200px' },
      );
      for (const card of cards) observer.observe(card);
    };

    scan();
    // 之后新出现的卡片（滚动加载）也要补观察：每 2 秒扫一次，只在 30 秒内做
    const timer = setInterval(() => {
      if (stopped) return;
      const cards = Array.from(doc.querySelectorAll(opts.cardSelector));
      if (observer) for (const card of cards) observer.observe(card);
      else for (const card of cards) enqueue(opts.bvidOf(card));
    }, 2000);
    setTimeout(() => clearInterval(timer), 30_000);
  };

  // 首屏优先：等 load 之后再空闲时开始
  if (doc.readyState === 'complete') {
    (win as Window & { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback?.(start) ?? setTimeout(start, 1500);
  } else {
    win?.addEventListener?.('load', () => {
      (win as Window & { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback?.(start) ?? setTimeout(start, 1500);
    });
  }

  return {
    start,
    stop: () => {
      stopped = true;
      observer?.disconnect();
    },
  };
}
