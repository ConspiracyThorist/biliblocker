import { matchTitle, type HotEntry } from './engine';
import type { MatchResult, Settings } from './types';

/** 首页卡片可能出现的选择器，按覆盖广度排 */
export const CARD_SELECTORS = [
  '.bili-video-card',
  '.feed-card',
  '.bili-video-card.is-rcmd',
  '.recommended-container .bili-video-card',
  // 首页「直播推荐」「番剧推荐」这类单卡：不是 .bili-video-card，单独占一格
  '.bili-live-card',
  '.floor-card.single-card',
  '.floor-single-card',
];

const TITLE_SELECTORS = ['.bili-video-card__info--tit', 'h3[class*="tit"]', 'a[title]'];

const STYLE_ID = 'zbb-style';

/**
 * B 站首页的「加载更多」锚点。绝对不能隐藏它：
 * 它是信息流继续加载的触发点，隐藏后页面就停在第一批卡片，再怎么滚都不出新内容。
 */
const LOAD_ANCHOR = '.load-more-anchor, [class*="load-more"], [class*="loadmore"]';

/** 元素本身是加载锚点，或者包着加载锚点 */
export const isLoadAnchor = (el: Element): boolean => el.matches(LOAD_ANCHOR) || !!el.querySelector(LOAD_ANCHOR);

export interface ScannerOptions {
  settings: () => Settings;
  hot: () => HotEntry[];
  onHit: (biliTitle: string, result: MatchResult) => void;
  /**
   * 每张卡片先过这里，返回 true 表示已处理（比如 UP 库命中被隐藏），
   * 不再走标题匹配。用来给宿主注入「拉黑这个 UP」按钮。
   */
  onCard?: (card: Element) => boolean | void;
}

export function extractTitle(card: Element): string {
  for (const sel of TITLE_SELECTORS) {
    const el = card.querySelector(sel);
    if (!el) continue;
    const text = (el.getAttribute('title') ?? el.textContent ?? '').trim();
    if (text) return text;
  }
  return '';
}

/**
 * 隐藏目标要选"最外层网格单元"，而不是卡片本身。
 * 只把卡片 display:none 的话，B 站的 masonry 列里会留下与卡片等高的空白洞。
 * 但也不能一路往上删——到了列容器（col_/container）就必须停，否则整列消失。
 */
export function hideCard(card: Element): void {
  const target = layoutItemOf(card);
  // 兜底：任何包含「加载更多」锚点的元素都不藏
  if (isLoadAnchor(target)) return;

  /*
   * 不用 display:none：B 站首页的「加载更多」是靠最后一张卡的位�置算的，
   * 一旦把末尾的卡设成 display:none，它的 offsetTop 变 0，判定永远不成立，
   * 信息流就卡在第一批不动了（实测滚动几屏都不出新卡）。
   * 改成「原地占位但高度归零」：仍在文档流里，offsetTop 正常，视觉上不占空间。
   */
  if (target instanceof HTMLElement) {
    target.style.setProperty('visibility', 'hidden', 'important');
    target.style.setProperty('pointer-events', 'none', 'important');
  }
  target.setAttribute('data-zbb', '1');
  flattenRowMargins(target);
}

/**
 * 同排卡片为什么会被「顶下去」40px：
 *
 * B 站给不同批次的卡片加了上下间距（实测有 0 / 24 / 40px 三种），本来是按批次整齐应用的。
 * 我们把其中几张藏掉之后，间距就落到剩下的卡片上，同一排里出现 40px 的高低差——
 * 用户看到的就是「某张卡片向下错位」。
 *
 * 处理：把同一网格容器里直接子项的上下外边距拉平。只动 margin，不动尺寸与位置算法，
 * 行高仍由 B 站自己的 grid-template-rows 决定。
 */
function flattenRowMargins(target: Element): void {
  const grid = target.parentElement;
  if (!grid) return;
  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(grid) : null;
  if (!cs || (cs.display !== 'grid' && cs.display !== 'inline-grid')) return;
  for (const child of Array.from(grid.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const ccs = getComputedStyle(child);
    if (ccs.marginTop && ccs.marginTop !== '0px') child.style.setProperty('margin-top', '0px');
    if (ccs.marginBottom && ccs.marginBottom !== '0px') child.style.setProperty('margin-bottom', '0px');
  }
}

/** 父级是不是 grid / flex 布局容器（这类容器的子元素才有「格子」占位） */
function isLayoutContainer(el: Element): boolean {
  if (typeof getComputedStyle !== 'function') return false;
  const display = getComputedStyle(el).display;
  return display === 'grid' || display === 'inline-grid' || display.includes('flex');
}

/**
 * 找出真正占着「格子」的那一层。
 *
 * 首页卡片常见两层：grid 子项（.feed-card）+ 里面的 .bili-video-card。
 * 只隐藏里面那层，外层格子仍然占位、但内容空了——表现出来就是**首页卡片错位、留空洞**。
 * 所以从卡片往上收，直到某一层的父级是布局容器为止，那一层才是布局项。
 */
function layoutItemOf(card: Element): Element {
  let target = card;
  for (let i = 0; i < 3; i += 1) {
    const parent = target.parentElement;
    if (!parent || parent === document.body || parent === document.documentElement) break;
    // 父级是布局容器 → target 就是布局项，收手
    if (isLayoutContainer(parent)) break;

    const cls = typeof parent.className === 'string' ? parent.className : '';
    const looksLikeCell = /(^|[\s_-])(card|cell|item)([\s_-]|$)/i.test(cls);
    // 父级只装着这一张卡，或者它本身就是卡片单元 —— 都可以安全上收
    if (parent.childElementCount === 1 || looksLikeCell) {
      target = parent;
      continue;
    }
    break;
  }
  return target;
}

/**
 * 稀疏打包（grid-auto-flow: row）下，隐藏一个大格子后留下空洞，后面的卡片不会回填。
 * 试过把容器切成 dense 让卡片回填，结果更糟：B 站按「第几行」给卡片加了上下间距
 * （例如每三行 40px 的段落间距），卡片一旦被挪到别的行，间距就不匹配，
 * 同一行里的卡片会高低错开——这才是用户说的「错位」。
 * 所以这里不动 B 站的布局流，宁可留一点空，也不要让卡片跑位。
 */

/**
 * 把已经隐藏的卡片全部放出来。
 *
 * 用在「规则/开关变更」时：删掉一条规则、把某个 UP 移出黑名单、关掉关键词，
 * 已经隐藏的卡片必须当场恢复——否则用户看到的就是「删了还在」，
 * 这正是一份用户反馈里被点名的问题。
 */
export function unhideAll(doc: Document = document): void {
  doc.querySelectorAll('[data-zbb="1"]').forEach((el) => {
    el.removeAttribute('data-zbb');
    if (el instanceof HTMLElement) el.style.removeProperty('display');
  });
}

export function ensureStyle(doc: Document = document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = '[data-zbb="1"]{display:none!important}';
  // document_start 阶段 documentElement 可能还不存在，等下一轮再挂
  const root = doc.head ?? doc.documentElement;
  if (!root) return;
  root.appendChild(style);
}

export interface UpOwner {
  mid: number;
  name: string;
}

/** 卡片上的 UP 信息：mid 从空间链接里取，名字从作者节点取 */
export function cardOwner(card: Element): UpOwner | null {
  const link = card.querySelector('a[href*="space.bilibili.com"]');
  const href = link?.getAttribute('href') ?? '';
  const mid = Number(href.match(/space\.bilibili\.com\/(\d+)/)?.[1] ?? 0);
  if (!mid) return null;
  const name =
    card
      .querySelector('.bili-video-card__info--author, .up-name, [class*="author"]')
      ?.textContent?.trim() ?? '';
  return { mid, name: name.slice(0, 40) };
}

export interface Scanner {
  /** 立即扫一遍，用于"热榜列表刚到"时补扫已经渲染的卡片 */
  scan: () => void;
  /**
   * 忘掉「已经判过」的卡片，重新判一遍。
   * 配置变更（加/删规则、换强度、开关）后必须调用，否则已处理的卡片不会重新评估。
   */
  rescan: () => void;
  stop: () => void;
}

export function startScanner(opts: ScannerOptions): Scanner {
  let seen = new WeakSet<Element>();
  let timer = 0;
  let stopped = false;
  /** 本轮 mutation 新增的节点：只扫这些子树，避免每批都做全文档 querySelectorAll */
  const pending = new Set<Element>();
  const CARD_SEL = CARD_SELECTORS.join(',');

  /** 处理一张卡：挂按钮 + 首次标题匹配 */
  const handleCard = (card: Element, canMatch: boolean): void => {
    // 只处理最外层卡片：B 站卡片内部还有一堆 class 带 card 的包裹层
    //（__wrap / __info / __mask 等），逐个判会重复隐藏、把广告卡拆成碎片
    if (card !== card.closest(CARD_SEL)) return;
    // 加载锚点本身（或包着它）永远不处理
    if (isLoadAnchor(card)) return;
    // onCard 每轮都跑（幂等）：其它脚本重绘卡片时，按钮能被补回来
    if (opts.onCard?.(card) === true) return;
    if (!canMatch) return;
    // 只在真正判过之后才标记 seen：题库/规则还没就绪时不能把卡片「消费」掉，
    // 否则首屏那批卡片永远等不到重新判定（这正是「卡片没被隐藏」的成因之一）
    if (seen.has(card)) return;
    const title = extractTitle(card);
    if (!title) return; // 骨架卡：等它渲染出标题再判
    seen.add(card);
    const result = matchTitle(title, hot, settings);
    if (!result.hit) return;
    hideCard(card);
    opts.onHit(title, result);
  };

  /**
   * 首页「直播/番剧推荐」这类单卡会在原位先放一个 loor-skeleton 占位，
   * 数据被我们拦掉或一直不回来时就是一块空白灰框。超过 12 秒还空着就直接隐掉。
   */
  /**
   * 首页「直播/番剧推荐」这类单卡会先放一个 `.floor-skeleton` 占位。
   * 数据没回来时它就是一块空白灰框，看着像「卡片没被处理」。
   * 空的就隐掉；万一之后被填充了内容，再放出来。
   */
  const syncSkeletons = (): void => {
    for (const el of Array.from(document.querySelectorAll('.floor-skeleton'))) {
      const empty = !(el.textContent || '').trim() && !el.querySelector('a[href]');
      const target = layoutItemOf(el);
      if (empty) {
        if (target.getAttribute('data-zbb') !== '1') hideCard(el);
        continue;
      }
      if (target.getAttribute('data-zbb') === '1') {
        (target as HTMLElement).style.removeProperty('display');
        target.removeAttribute('data-zbb');
      }
    }
  };
  let settings = opts.settings();
  let hot = opts.hot();
  let canMatch = false;

  /** 全文档扫描：首次、定时补扫、配置变更时用 */
  const scan = (): void => {
    if (stopped || document.hidden) return;
    settings = opts.settings();
    hot = opts.hot();
    // 卡片上的「屏蔽此 UP」按钮与题库无关：题库为空也照样挂上。
    // 只有标题匹配需要题库与总开关。
    canMatch = settings.enabled && hot.length > 0;
    ensureStyle();
    syncSkeletons();
    document.querySelectorAll(CARD_SEL).forEach((card) => handleCard(card, canMatch));
  };

  /** 增量扫描：只处理新插入的子树（首屏渲染时 mutation 极多，这一步省掉大量全文档查询） */
  const scanPending = (): void => {
    if (stopped || document.hidden) return;
    if (pending.size === 0) return;
    settings = opts.settings();
    hot = opts.hot();
    canMatch = settings.enabled && hot.length > 0;
    for (const node of pending) {
      if (!node.isConnected) continue;
      if (node.matches(CARD_SEL)) handleCard(node, canMatch);
      node.querySelectorAll(CARD_SEL).forEach((card) => handleCard(card, canMatch));
    }
    pending.clear();
  };

  const schedule = (): void => {
    if (timer || stopped) return;
    timer = window.setTimeout(() => {
      timer = 0;
      scanPending();
    }, 200);
  };

  scan();

  const root = document.documentElement ?? document;
  const observer = new MutationObserver((muts) => {
    for (const mut of muts) {
      for (const node of mut.addedNodes) {
        if (node.nodeType === 1) pending.add(node as Element);
      }
    }
    if (pending.size) schedule();
  });
  observer.observe(root, { childList: true, subtree: true });

  // 前 60 秒定时补扫，兜住 masonry 重新布局、数据晚到的情况。
  // 2s 一次：mutation 已经覆盖了绝大多数新增，定时补扫只兜漏网的；标签页不可见时直接跳过。
  // 定时补扫只兜 mutation 漏掉的场景：前 16 秒每 2 秒一次，之后降到每 4 秒，省掉一半全文档查询
  let ticks = 0;
  const interval = window.setInterval(() => {
    if (document.hidden) return;
    ticks += 1;
    if (ticks > 8 && ticks % 2 === 1) return;
    scan();
  }, 2000);
  window.setTimeout(() => window.clearInterval(interval), 60_000);

  return {
    scan,
    rescan: () => {
      seen = new WeakSet<Element>();
      scan();
    },
    stop: () => {
      stopped = true;
      observer.disconnect();
      window.clearInterval(interval);
      if (timer) window.clearTimeout(timer);
    },
  };
}
