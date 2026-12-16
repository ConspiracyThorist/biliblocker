import { cardOwner, extractTitle, hideCard, startScanner, unhideAll } from '../core/dom';
import { bvidFromCard, installCardActions } from '../core/cardActions';
import { fetchVideoTags, getTagDiagnostics } from '../core/tags';
import type { DevState } from '../core/panel';
import { prefetchTags } from '../core/tagPrefetch';
import { createTagRuntime, withTagRule } from '../core/tagRuntime';
import { compileComments, DEFAULT_COMMENT_RULES, installCommentFilter, type CommentFilterHandle, type CompiledComments } from '../core/comments';
import { unwrapSettings } from '../core/store';
import { setLogEnabled, setLogSink, zlog } from '../core/log';
import { installCommentImagePreload } from '../core/preload';
import { isFeedPage, isVideoPage } from '../core/scope';
import { preparePool, type HotEntry } from '../core/engine';
import { splitByFreshness, type PoolEntry } from '../core/pool';
import { extractCardInfo } from '../core/rules/domCard';
import { compileRulesCached, matchCard, type CompiledRules } from '../core/rules/rules';
import { type UpEntry } from '../core/ups';
import { mountWidget } from '../core/widget';
import {
  DEFAULT_SETTINGS,
  KEYS,
  RECORD_LIMIT,
  type HitRecord,
  type HotPool,
  type Settings,
  type Stats,
} from '../core/types';

/**
 * 隔离世界（默认 world）：负责 storage 读写、DOM 兜底层、右下角浮窗、以及与 MAIN world 的桥。
 * MAIN world 拿不到 chrome.storage，所以这里是唯一的数据源。
 */
let settings: Settings = { ...DEFAULT_SETTINGS };
/** 题库原文按新鲜度分两段：MAIN world 要自己重建 bigram 表，这里只负责传标题 */
let freshTitles: string[] = [];
let staleTitles: string[] = [];
/** 带索引的池子：DOM 兜底层用，和 MAIN world 的判定结论保持一致 */
let pool: HotEntry[] = [];
/** 编译好的规则；配置变更时重编 */
let rules: CompiledRules | null = null;
/** 编译好的评论规则 + 已装上的评论区过滤器 */
let commentRules: CompiledComments = compileComments(DEFAULT_COMMENT_RULES);
let commentFilter: CommentFilterHandle | null = null;
/** 扫描器；storage 监听可能先于它注册完成，所以允许暂时为空 */
let scanner: ReturnType<typeof startScanner> | null = null;
let tagPrefetch: ReturnType<typeof prefetchTags> | null = null;
let records: HitRecord[] = [];
let statsTotal = 0;
let sessionHits = 0;
let flushTimer = 0;
let loaded = false;
let widget: ReturnType<typeof mountWidget> | null = null;
let cardActions: ReturnType<typeof installCardActions> | null = null;
let ups: UpEntry[] = [];

/**
 * 日志落盘：开启「运行日志」后把最近 1000 条写进 storage，
 * 刷新页面也能回看；节流 800ms，避免每条日志都写一次。
 */
let logFlushTimer = 0;
setLogSink((entries) => {
  if (logFlushTimer) return;
  logFlushTimer = window.setTimeout(() => {
    logFlushTimer = 0;
    void chrome.storage.local.set({ 'zbb:log': { at: Date.now(), entries: entries.slice(-1000) } });
  }, 800);
});

function addUp(mid: number, name: string): void {
  if (ups.some((u) => u.mid === mid)) return;
  ups = [...ups, { mid, name, source: 'manual', addedAt: Date.now() }];
  void chrome.storage.local.set({
    [KEYS.ups]: { entries: ups, updatedAt: Date.now(), error: '' },
  });
  postState();
  widget?.refresh();
}

function logRules(): void {
  const r = settings.rules;
  zlog('rule', '配置生效', {
    enabled: settings.enabled,
    threshold: settings.threshold,
    minLen: settings.minLen,
    tagRules: r?.tags ?? [],
    keywords: r?.keywords?.length ?? 0,
    upNames: r?.upNames?.length ?? 0,
    uids: r?.uids?.length ?? 0,
    bvids: r?.bvids?.length ?? 0,
    whitelist: settings.whitelist?.length ?? 0,
    badgeKinds: r?.badgeKinds?.length ?? 0,
    hideAd: r?.hideAd ?? false,
    upBlockEnabled: settings.upBlockEnabled,
  });
}

/** 池子按新鲜度切两段：老条目在匹配时要更高的分数 */
function rebuild(entries: PoolEntry[]): void {
  // 首次加载不走 applySettings，日志开关要在这里也同步一次
  setLogEnabled(settings.debugLog === true);
  const split = splitByFreshness(entries, Date.now(), 7);
  freshTitles = split.fresh.map((e) => e.title);
  staleTitles = split.stale.map((e) => e.title);
  pool = preparePool(freshTitles, staleTitles);
  rules = compileRulesCached(settings.rules ?? DEFAULT_SETTINGS.rules);
  commentRules = compileComments(settings.comments ?? DEFAULT_COMMENT_RULES);
  // 标签规则可能刚被加上：让预取重新扫一遍当前卡片
  tagPrefetch?.refresh();
  logRules();
  // 题库/规则就绪后立刻补扫一次：否则首屏那批卡片要等 2 秒的定时补扫
  scanner?.scan();
}

function postState(): void {
  try {
    window.postMessage(
      {
        __zbb: 'ext',
        type: 'state',
        payload: {
          enabled: settings.enabled,
          threshold: settings.threshold,
          minLen: settings.minLen,
          whitelist: settings.whitelist,
          titles: freshTitles,
          staleTitles,
          // 规则要送进 MAIN world 由那边编译（编译产物含正则，不能直接跨世界传）
          rules: settings.rules,          blockedUps: settings.upBlockEnabled ? ups.map((entry) => entry.mid) : [],
          loaded: true,
        },
      },
      '*',
    );
  } catch {
    /* 页面导航中可能抛错，忽略 */
  }
}

function pushRecord(record: HitRecord): void {
  // 同一视频只记一次：网络层与 DOM 层可能各报一次（一层有对应题目、一层没有）
  const dup = records.some((r) => r.biliTitle === record.biliTitle);
  if (!dup) {
    records.unshift(record);
    if (records.length > RECORD_LIMIT) records = records.slice(0, RECORD_LIMIT);
    sessionHits += 1;
    statsTotal += 1;
  }
  widget?.refresh();
  if (flushTimer) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = 0;
    void chrome.storage.local.set({
      [KEYS.records]: records,
      [KEYS.stats]: { total: statsTotal },
    });
  }, 300);
}

function applySettings(next: Partial<Settings>): void {
  settings = { ...DEFAULT_SETTINGS, ...next };
  // 任何配置变更都要重编规则并把已隐藏的卡片放出来重新判定：
  // 删掉一条规则、把 UP 移出黑名单、换强度档位——已隐藏的卡片必须当场恢复，
  // 否则用户看到的就是「删了还在」（Greasyfork 反馈里被点名的问题）。
  rules = compileRulesCached(settings.rules ?? DEFAULT_SETTINGS.rules);
  commentRules = compileComments(settings.comments ?? DEFAULT_COMMENT_RULES);
  // 日志开关跟随配置；关掉时 zlog 是空操作
  setLogEnabled(settings.debugLog === true);
  // 页面作用域或预留开关变化时，启动/停止视频屏蔽
  syncVideoBlocking();
  logRules();
  // 标签规则可能刚被加上：让预取重新扫一遍当前卡片
  tagPrefetch?.refresh();
  unhideAll();
  scanner?.rescan();
  commentFilter?.rescan();
  syncPill();
  cardActions?.refresh();
  postState();
}

/** 悬浮窗开关：关掉就销毁，打开就重新挂 */
function syncPill(): void {
  if (settings.showPill === false) {
    widget?.destroy();
    widget = null;
    return;
  }
  mountUi();
}

/** 题库只有一种存储结构：entries + 元信息 */
function entriesOf(value: unknown): PoolEntry[] {
  const pool = value as HotPool | null;
  return Array.isArray(pool?.entries) ? pool.entries : [];
}

async function load(): Promise<void> {
  const data = await chrome.storage.local.get({
    [KEYS.settings]: DEFAULT_SETTINGS,
    [KEYS.hot]: null,
    [KEYS.records]: [],
    [KEYS.stats]: { total: 0 },
    [KEYS.ups]: null,
  });

  settings = unwrapSettings(data[KEYS.settings], DEFAULT_SETTINGS).data;
  rebuild(entriesOf(data[KEYS.hot]));
  records = (data[KEYS.records] as HitRecord[]) ?? [];
  statsTotal = (data[KEYS.stats] as Stats | undefined)?.total ?? 0;
  ups = (data[KEYS.ups] as { entries?: UpEntry[] } | null)?.entries ?? [];
  loaded = true;
  postState();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[KEYS.settings]) {
    applySettings(unwrapSettings(changes[KEYS.settings].newValue, DEFAULT_SETTINGS).data);
  }
  if (changes[KEYS.hot]) {
    rebuild(entriesOf(changes[KEYS.hot].newValue));
    // 题库变了要把已经判过的卡片重新过一遍，否则新入库的标题对旧卡片不生效
    unhideAll();
    scanner?.rescan();
    postState();
  }
  if (changes[KEYS.records]) {
    records = (changes[KEYS.records].newValue as HitRecord[]) ?? records;
  }
  if (changes[KEYS.ups]) {
    ups = (changes[KEYS.ups].newValue as { entries?: UpEntry[] } | null)?.entries ?? [];
    unhideAll();
    scanner?.rescan();
    postState();
  }
});

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window) return;
  const data = event.data as { __zbb?: string; type?: string; payload?: HitRecord } | null;
  if (!data || data.__zbb !== 'page') return;
  if (data.type === 'ready') {
    // 还没读完 storage 就先别回空列表，等 load 完成后它会主动 postState
    if (loaded) postState();
  } else if (data.type === 'hit' && data.payload) {
    pushRecord(data.payload);
  }
});

/**
 * 视频屏蔽的作用域：默认只在首页推荐流跑。
 *
 * 搜索 / 空间 / 热门 / 视频页相关推荐都用不同的卡片结构，无条件跑扫描
 * 只会拖慢这些页面且容易误伤。`blockOutsideFeed` 是为后续开关预留的字段，
 * 目前没有 UI，打开后才会放开到其它页面。
 */
const allowVideoBlocking = (): boolean => isFeedPage(window.location) || settings.blockOutsideFeed === true;

function startVideoBlocking(): void {
  if (scanner) return;
  scanner = startScanner({
  settings: () => settings,
  hot: () => pool,
  onCard: (card) => {
    // 规则层（关键词/UP/UID/BV/分区/数值/卡片类型）：按 DOM 抽到的信息判，
    // 与 MAIN world 的网络层用同一套 matchCard，两层结论一致。
    if (settings.enabled && rules) {
      // 角标识别要遍历全卡节点，只有开了「广告卡 / 漫画卡」才付这份成本
      const info = extractCardInfo(card, { detectAd: rules.hideAd || rules.badgeKinds.size > 0 });
      // 标签只有联网查到过才有；没查到就不参与判定（响应层永远拿不到标签）
      const cardBvid = bvidFromCard(card);
      info.tags = tagRuntime.tagsOf(cardBvid);
      // 配了标签规则却还没拿到这个视频的标签：记一次，方便判断「是没查还是没匹配」
      if (!info.tags.length && !rules.tags.empty) logMissingTags(cardBvid);
      const hit = matchCard(info, rules);
      if (hit) {
        zlog('hide', hit.reason, { title: (info.title || '').slice(0, 40) });
        pushRecord({
          biliTitle: info.title || extractTitle(card) || '（无标题广告位）',
          zhihuTitle: '',
          score: 1,
          reason: 'rule',
          detail: hit.reason,
          layer: 'dom',
          at: Date.now(),
        });
        hideCard(card);
        return true;
      }
      // 走到这里说明规则层没命中：记下原因（标签没查到 vs 查到了但没规则匹配）
      logPass(info, cardBvid, info.tags.length ? 'no-rule' : 'no-tags');
    }

    const owner = cardOwner(card);
    if (!owner) return false;
    // UP 库命中：整张卡片藏掉，不再走标题匹配
    if (settings.upBlockEnabled && ups.some((entry) => entry.mid === owner.mid)) {
      zlog('hide', `UP:${owner.mid}`, { title: (extractTitle(card) || '').slice(0, 40) });
      hideCard(card);
      return true;
    }
    return false;
  },
  onHit: (biliTitle, result) => {
    pushRecord({
      biliTitle,
      zhihuTitle: result.zhihuTitle,
      score: result.score,
      reason: result.reason === 'none' ? 'dice' : result.reason,
      detail: result.detail,
      layer: 'dom',
      at: Date.now(),
    });
  },
});

void load().then(() => {
  // 列表到达时可能已经有卡片渲染出来了，补扫一遍，别等到下一个定时周期
  scanner?.scan();
  widget?.refresh();
});

/** 标签运行时：按 bvid 缓存标签，命中规则就隐藏对应卡片（与油猴版共用） */
const tagRuntime = createTagRuntime({
  getRules: () => rules,
  record: (title, reason) =>
    pushRecord({
      biliTitle: title,
      zhihuTitle: '',
      score: 1,
      reason: 'rule',
      detail: reason,
      layer: 'dom',
      at: Date.now(),
    }),
});

/** 点标签 → 加进「标签」规则，并把已知标签的卡片立刻重判 */
/** 已记录过「缺标签」的 bvid，避免每轮扫描刷屏 */
const missingTagLogged = new Set<string>();
/** 已记录过「未命中」的 bvid，避免每轮扫描刷屏 */
const passLogged = new Set<string>();

/**
 * 记一条「这张卡为什么没被拦」：只看一次，避免滚动/重扫把日志刷爆。
 * why 的取值：no-tags（没查到标签）/ no-rule（查到了但没规则匹配）/ disabled（开关关）。
 */
function logPass(info: { title?: string; tags?: string[] }, bvid: string, why: string): void {
  if (!bvid || passLogged.has(bvid)) return;
  passLogged.add(bvid);
  if (passLogged.size > 1000) passLogged.clear();
  zlog('pass', `未命中 ${bvid}`, {
    title: (info.title || '').slice(0, 40),
    tags: info.tags?.length ?? 0,
    why,
  });
}
function logMissingTags(bvid: string): void {
  if (!bvid || missingTagLogged.has(bvid) || missingTagLogged.size > 500) return;
  missingTagLogged.add(bvid);
  zlog('tag', 'no-tags', { bvid });
}

function addTag(word: string): void {
  const w = word.trim();
  if (!w) return;
  const current = settings.rules ?? DEFAULT_SETTINGS.rules;
  const next = withTagRule(current, w);
  if (next === current) return;
  // 必须带上完整 settings：applySettings 会以 DEFAULT_SETTINGS 为底做合并，
  // 只传 { rules } 会把阈值、白名单等其它配置短暂重置成默认值。
  applySettings({ ...settings, rules: next });
  tagRuntime.reapplyAll((tags) => tags.includes(w));
  tagPrefetch?.refresh();
  try {
    chrome.runtime.sendMessage({ type: 'PATCH_SETTINGS', patch: { rules: next } });
  } catch {
    /* 扩展上下文失效时本地已生效 */
  }
}

/** 悬停「不看这个」：只屏蔽当前视频（写入 BV 规则，可在规则页移除） */
function blockVideo(bvid: string): void {
  const bv = bvid.trim();
  if (!bv) return;
  const current = settings.rules ?? DEFAULT_SETTINGS.rules;
  if (current.bvids.includes(bv)) return;
  const next = { ...current, bvids: [...current.bvids, bv] };
  applySettings({ ...settings, rules: next });
  try {
    chrome.runtime.sendMessage({ type: 'PATCH_SETTINGS', patch: { rules: next } });
  } catch {
    /* 扩展上下文失效时本地已生效 */
  }
}

// 卡片悬停操作：整个页面只有一个浮层，由它自己跟随指针定位。
// 这样 B 站重渲染卡片不会把按钮删掉，浮层盖住封面也能顺带挡住「悬停播放预览」。
cardActions = installCardActions({
  cardSelector: '.bili-video-card, .feed-card',
  settings: () => ({
    showCardActions: settings.showCardActions !== false,
    showCardTags: settings.showCardTags !== false,
  }),
  ownerOf: cardOwner,
  bvidOf: bvidFromCard,
  onBlockUp: (owner) => {
    addUp(owner.mid, owner.name);
    unhideAll();
    scanner?.rescan();
  },
  onBlockVideo: blockVideo,
  onAddTag: addTag,
  fetchTags: (bvid) =>
    fetchVideoTags(bvid).then((result) => {
      if (!result.ok) throw new Error('标签加载失败');
      tagRuntime.apply(bvid, result.tags);
      return result.tags;
    }),
});

// 标签预取：load 之后空闲时才跑，只查视口内卡片；没有每页次数上限（限速在 core/tags 取数层）
tagPrefetch = prefetchTags({
  cardSelector: '.bili-video-card, .feed-card',
  bvidOf: bvidFromCard,
  titleOf: (card) => extractTitle(card) || '',
  fetchTags: fetchVideoTags,
  onTags: (bvid, tags) => tagRuntime.apply(bvid, tags),
  // 没配标签规则就一次都不查，省掉无用请求
  enabled: () => (settings.rules ?? DEFAULT_SETTINGS.rules).tags.length > 0,
});
}

function stopVideoBlocking(): void {
  scanner?.stop();
  scanner = null;
  cardActions?.stop();
  cardActions = null;
  tagPrefetch?.stop();
  tagPrefetch = null;
  unhideAll();
}

/** 开发者选项用的诊断快照：当前页面上还没拿到确定标签结果的卡片 + 标签取数层状态 */
function buildDevState(): DevState | undefined {
  const status = tagPrefetch?.getStatus();
  if (!status) return undefined;
  return {
    unresolved: [
      ...status.pending.map((u) => ({ ...u, state: 'pending' as const })),
      ...status.failed.map((u) => ({ ...u, state: 'failed' as const })),
    ],
    tag: { ...getTagDiagnostics() },
    updatedAt: Date.now(),
  };
}

/** 按当前页面与配置决定跑不跑视频屏蔽；后续加开关时只改 allowVideoBlocking */
function syncVideoBlocking(): void {
  if (allowVideoBlocking()) startVideoBlocking();
  else stopVideoBlocking();
}

syncVideoBlocking();

// 评论区过滤只跟播放页有关：其它页面没有评论组件，装了也是白挂一层 shadow 钩子。
// 必须在 document-start 装（评论组件是 Web Component，attachShadow 钩子晚了收不到影子树）。
if (isVideoPage(window.location)) {
  installCommentImagePreload({ enabled: () => settings.preloadCommentImages !== false });

  commentFilter = installCommentFilter({
    getRules: () => commentRules,
    // 评论命中不计入视频拦截记录，避免把两件事混在一个计数里
    onHit: () => {},
  });
}

/** 右下角浮窗：只显示「已拦截 / 累计」，点开才看最近 5 条 */
/** 播放页的当前视频：迷你面板里「屏蔽此 UP」用；非播放页返回 undefined */
function currentVideo(): { title: string; up: string; uid: string } | undefined {
  if (!/\/(video|bangumi)\//.test(location.pathname)) return undefined;
  const titleEl = document.querySelector('h1.video-title, .video-title, h1') as HTMLElement | null;
  const title = (titleEl?.textContent ?? document.title.replace(/[_\-]\s*哔哩哔哩.*$/, '')).trim();
  const upA = document.querySelector(
    'a.up-name, a.up-name__text, a[href*="space.bilibili.com"]',
  ) as HTMLAnchorElement | null;
  const uid = (upA?.getAttribute('href')?.match(/space\.bilibili\.com\/(\d+)/) ?? [])[1] ?? '';
  return { title: title || '当前视频', up: (upA?.textContent ?? '').trim(), uid };
}

function mountUi(): void {
  if (widget || !document.documentElement) return;
  if (settings.showPill === false) return;
  widget = mountWidget({
    getSession: () => sessionHits,
    getTotal: () => statsTotal,
    getPool: () => pool.length,
    getRecords: () => records,
    getCurrent: currentVideo,
    onBlockUp: (uid, name) => {
      const mid = Number(uid);
      if (!Number.isFinite(mid) || mid <= 0) return;
      addUp(mid, name);
      unhideAll();
      scanner?.rescan();
    },
    onAllow: (record) => {
      const whitelist = [...settings.whitelist, record.biliTitle];
      settings = { ...settings, whitelist };
      records = records.filter((r) => r.biliTitle !== record.biliTitle);
      // 只发改动字段，由 background 单写者落盘（rev 校验 + 合并）
      try {
        chrome.runtime.sendMessage({ type: 'PATCH_SETTINGS', patch: { whitelist } });
      } catch {
        /* 扩展上下文失效时不影响已生效的本地状态 */
      }
      void chrome.storage.local.set({ [KEYS.records]: records });
      postState();
      widget?.refresh();
    },
    onOpenSettings: () => {
      try {
        chrome.runtime.sendMessage({ type: 'OPEN_PANEL' });
      } catch {
        /* 扩展上下文失效（比如被重载）时忽略 */
      }
    },
  });
}

if (document.documentElement) mountUi();
else document.addEventListener('DOMContentLoaded', mountUi, { once: true });

try {
  chrome.runtime?.onMessage?.addListener((message: { type?: string }, _sender, sendResponse) => {
    if (message?.type === 'GET_DEV_STATE') {
      sendResponse({ ok: true, dev: buildDevState() ?? null });
      return true;
    }
    return false;
  });
} catch {
  /* 最小环境（冒烟测试 / 扩展上下文失效）下没有 onMessage */
}
