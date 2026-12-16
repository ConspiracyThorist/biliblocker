import { cardOwner, extractTitle, hideCard, startScanner, unhideAll } from '../core/dom';
import { bvidFromCard, installCardActions } from '../core/cardActions';
import { fetchVideoTags, getTagDiagnostics } from '../core/tags';
import { prefetchTags } from '../core/tagPrefetch';
import type { DevState } from '../core/panel';
import { createTagRuntime, withTagRule } from '../core/tagRuntime';
import { extractCardInfo } from '../core/rules/domCard';
import { matchCard } from '../core/rules/rules';
import { preparePool, type HotEntry } from '../core/engine';
import { installFeedHook } from '../core/hook';
import { compileRulesCached, type CompiledRules } from '../core/rules/rules';
import { compileComments, DEFAULT_COMMENT_RULES, installCommentFilter, type CommentFilterHandle, type CompiledComments } from '../core/comments';
import { createSettingsStore, unwrapSettings } from '../core/store';
import { setLogEnabled, zlog } from '../core/log';
import { installCommentImagePreload } from '../core/preload';
import { isFeedPage, isVideoPage } from '../core/scope';
import { parseRss, pickTitles } from '../core/hotparse';
import { mergeUps, parseUpsFile, type UpEntry } from '../core/ups';
import {
  mergePool,
  parseSeed,
  prunePool,
  replaceOrigin,
  splitByFreshness,
  type PoolEntry,
} from '../core/pool';
import {
  DEFAULT_SETTINGS,
  KEYS,
  RECORD_LIMIT,
  REMOTE_MAX_BYTES,
  type HitRecord,
  type HotPool,
  type Settings,
  type Stats,
} from '../core/types';
import { mountWidget } from '../core/widget';

/**
 * 油猴壳。与扩展壳的差别只在外围：
 * - 取数走 GM_xmlhttpRequest（能自定义 UA，且跨域）
 * - 存储走 GM_getValue / GM_setValue
 * - hook 挂到 unsafeWindow 上，才拿得到页面自己的 fetch
 * 匹配、剪枝、DOM 兜底、浮窗全部复用 core，保证两个版本行为一致。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HOT_MAX_AGE = 30 * 60 * 1000;
const SEED_MAX_AGE = 20 * 60 * 60 * 1000;

const win = (typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window) as Window;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = GM_getValue<string>(key, '');
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    GM_setValue(key, JSON.stringify(value));
  } catch {
    /* 存储失败不影响本次会话 */
  }
}

/** 设置存储：与扩展版共用 core/store，油猴这边用 GM 存储做 IO */
const settingsStore = createSettingsStore(
  {
    get: async (key) => readJson<unknown>(key, undefined),
    set: async (key, value) => writeJson(key, value),
  },
  DEFAULT_SETTINGS,
);

const state = {
  settings: unwrapSettings(readJson<unknown>(KEYS.settings, null), DEFAULT_SETTINGS).data as Settings,
  /** 带索引的题库池：一次建好，拦截层和兜底层共用 */
  hot: [] as HotEntry[],
  /** 编译好的规则过滤 */
  rules: null as CompiledRules | null,
  /** 编译好的评论规则 */
  comments: compileComments(DEFAULT_COMMENT_RULES) as CompiledComments,
  pool: readJson<HotPool | null>(KEYS.hot, null),
  records: readJson<HitRecord[]>(KEYS.records, []),
  stats: readJson<Stats>(KEYS.stats, { total: 0 }),
  ups: readJson<{ entries: UpEntry[]; updatedAt: number }>(KEYS.ups, { entries: [], updatedAt: 0 }),
};

/** UP 库命中的 mid 集合；开关关掉时返回空集合 */
function blockedMids(): Set<number> {
  if (!state.settings.upBlockEnabled) return new Set();
  return new Set(state.ups.entries.map((entry) => entry.mid));
}

function addUp(mid: number, name: string): void {
  if (state.ups.entries.some((entry) => entry.mid === mid)) return;
  state.ups = {
    entries: [...state.ups.entries, { mid, name, source: 'manual', addedAt: Date.now() }],
    updatedAt: Date.now(),
  };
  writeJson(KEYS.ups, state.ups);
  widget?.refresh();
}

let sessionHits = 0;
let widget: ReturnType<typeof mountWidget> | null = null;
/** 这个 widget 实例是否是因为「隐藏胶囊、仅从菜单打开」而挂的 */
let widgetHidePill = false;
/** 评论区过滤器；配置变更后要 rescan */
let commentFilter: CommentFilterHandle | null = null;

/**
 * 播放页的当前视频信息：面板里「屏蔽此 UP」用。
 * 只在播放/番剧页返回，首页返回 undefined——那个场景下没有「当前视频」。
 */
function currentVideo(): { title: string; up: string; uid: string } | undefined {
  if (!/\/(video|bangumi)\//.test(location.pathname)) return undefined;
  const titleEl = document.querySelector('h1.video-title, .video-title, h1') as HTMLElement | null;
  const title = (titleEl?.textContent ?? document.title.replace(/[_\-]\s*哔哩哔哩.*$/, '')).trim();
  const upA = document.querySelector(
    'a.up-name, a.up-name__text, a[href*="space.bilibili.com"]',
  ) as HTMLAnchorElement | null;
  const uid = (upA?.getAttribute('href')?.match(/space\.bilibili\.com\/(\d+)/) ?? [])[1] ?? '';
  const up = (upA?.textContent ?? '').trim();
  return { title: title || '当前视频', up, uid };
}

/** 题库只有一种存储结构：entries + 元信息 */
function poolEntries(): PoolEntry[] {
  const raw = state.pool;
  return Array.isArray(raw?.entries) ? raw.entries : [];
}

function rebuild(): void {
  setLogEnabled(state.settings.debugLog === true);
  const split = splitByFreshness(poolEntries(), Date.now(), 7);
  state.hot = preparePool(
    split.fresh.map((e) => e.title),
    split.stale.map((e) => e.title),
  );
  state.rules = compileRulesCached(state.settings.rules ?? DEFAULT_SETTINGS.rules);
  state.comments = compileComments(state.settings.comments ?? DEFAULT_COMMENT_RULES);
  commentFilter?.rescan();
}

function allEntries(): HotEntry[] {
  return state.hot;
}

function saveSettings(patch: Partial<Settings>): void {
  // 与扩展版同构：只写改动的字段，由 store 在最新配置上合并
  void settingsStore.patch(patch).then((env) => {
    state.settings = env.data;
  });
}

function savePool(): void {
  writeJson(KEYS.hot, state.pool);
}

function addRecord(record: HitRecord): void {
  const dup = state.records.some(
    (r) => r.biliTitle === record.biliTitle && r.zhihuTitle === record.zhihuTitle,
  );
  if (!dup) {
    state.records.unshift(record);
    state.records = state.records.slice(0, RECORD_LIMIT);
    sessionHits += 1;
    state.stats = { total: state.stats.total + 1 };
    writeJson(KEYS.records, state.records);
    writeJson(KEYS.stats, state.stats);
  }
  widget?.refresh();
}

function gmFetch(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      method: 'GET',
      url,
      timeout: 12_000,
      headers: {
        accept: 'application/json, text/plain, */*',
        'accept-language': 'zh-CN,zh;q=0.9',
        'user-agent': UA,
      },
      onload: (res) => {
        if (res.status >= 200 && res.status < 300) resolve(res.responseText);
        else reject(new Error(`HTTP ${res.status}`));
      },
      onerror: () => reject(new Error('网络错误')),
      ontimeout: () => reject(new Error('超时')),
    });
  });
}

interface Source {
  name: string;
  url: string;
  rss?: boolean;
}

function sources(): Source[] {
  const list: Source[] = [
    { name: '知乎热榜', url: 'https://api.zhihu.com/topstory/hot-list?limit=50&reverse_order=0' },
    {
      name: '知乎热榜(登录态)',
      url: 'https://www.zhihu.com/api/v3/feed/topstory/hot-lists/total?limit=50',
    },
  ];
  const rsshub = state.settings.rsshub.trim().replace(/\/+$/, '');
  if (rsshub) list.push({ name: 'RSSHub', url: `${rsshub}/zhihu/hotlist`, rss: true });
  return list;
}

async function refreshHot(force = false): Promise<void> {
  if (!force && state.pool?.updatedAt && Date.now() - state.pool.updatedAt < HOT_MAX_AGE) return;

  const errors: string[] = [];
  for (const source of sources()) {
    try {
      const text = await gmFetch(source.url);
      const titles = source.rss ? parseRss(text) : pickTitles(JSON.parse(text));
      if (titles.length >= 5) {
        const now = Date.now();
        const merged = mergePool(
          poolEntries(),
          titles.map((title) => ({ title, origin: 'hot' as const })),
          now,
        );
        state.pool = {
          ...(state.pool ?? { entries: [], updatedAt: 0, source: 'none', error: '' }),
          entries: prunePool(merged, now, {
            maxAgeDays: state.settings.poolDays,
            maxEntries: state.settings.poolMax,
          }),
          updatedAt: now,
          source: source.name,
          error: '',
        };
        savePool();
        rebuild();
        widget?.refresh();
        return;
      }
      errors.push(`${source.name}: 只拿到 ${titles.length} 条`);
    } catch (err) {
      errors.push(`${source.name}: ${(err as Error).message}`);
    }
  }

  state.pool = {
    ...(state.pool ?? { entries: [], updatedAt: 0, source: 'none', error: '' }),
    error: errors.join(' | '),
  };
  savePool();
  widget?.refresh();
}

/** 远端种子：整批替换 remote 条目 */
async function syncSeed(force = false): Promise<void> {
  const urls = (state.settings.remoteSeedUrls ?? []).filter(Boolean);
  if (!urls.length) return;
  if (!force && state.pool?.remote?.at && Date.now() - state.pool.remote.at < SEED_MAX_AGE) return;

  const errors: string[] = [];
  for (const url of urls) {
    try {
      const text = await gmFetch(url);
      const titles = parseSeed(text.slice(0, REMOTE_MAX_BYTES));
      if (titles.length < 10) throw new Error(`只解析到 ${titles.length} 条`);
      const now = Date.now();
      const entries = replaceOrigin(poolEntries(), 'remote', titles, now);
      state.pool = {
        ...(state.pool ?? { entries: [], updatedAt: 0, source: 'none', error: '' }),
        entries: prunePool(entries, now, {
          maxAgeDays: state.settings.poolDays,
          maxEntries: state.settings.poolMax,
        }),
        remote: { at: now, count: titles.length, error: '' },
      };
      savePool();
      rebuild();
      widget?.refresh();
      return;
    } catch (err) {
      errors.push(`${url}: ${(err as Error).message}`);
    }
  }

  state.pool = {
    ...(state.pool ?? { entries: [], updatedAt: 0, source: 'none', error: '' }),
    remote: { at: 0, count: 0, error: errors.join(' | ') },
  };
  savePool();
  widget?.refresh();
}

const UPS_MAX_AGE = 20 * 60 * 60 * 1000;

/** 同步远端 UP 库：auto 条目整批替换，手动拉黑的保留 */
async function syncUps(force = false): Promise<void> {
  const urls = (state.settings.remoteUpsUrls ?? []).filter(Boolean);
  if (!urls.length) return;
  if (!force && state.ups.updatedAt && Date.now() - state.ups.updatedAt < UPS_MAX_AGE) return;

  for (const url of urls) {
    try {
      const text = await gmFetch(url);
      const remote = parseUpsFile(text.slice(0, REMOTE_MAX_BYTES));
      if (!remote.length) throw new Error('没有解析到条目');
      state.ups = { entries: mergeUps(state.ups.entries, remote), updatedAt: Date.now() };
      writeJson(KEYS.ups, state.ups);
      rebuild();
      widget?.refresh();
      return;
    } catch {
      /* 换下一个源 */
    }
  }
}

// ---- 拦截层（主路径）----
installFeedHook({
  win,
  ready: Promise.resolve(),
  getState: () => ({ settings: state.settings, hot: allEntries(), rules: state.rules, blockedUps: blockedMids() }),
  onHit: (biliTitle, result) => {
    addRecord({
      biliTitle,
      zhihuTitle: result.zhihuTitle,
      score: result.score,
      reason: result.reason === 'none' ? 'dice' : result.reason,
      layer: 'net',
      at: Date.now(),
    });
  },
});

// ---- DOM 兜底 ----
let scanner: ReturnType<typeof startScanner> | null = null;
let cardActions: ReturnType<typeof installCardActions> | null = null;
let tagPrefetch: ReturnType<typeof prefetchTags> | null = null;

/** 默认只在首页推荐流跑视频屏蔽；blockOutsideFeed 是给后续开关预留的字段 */
const allowVideoBlocking = (): boolean =>
  isFeedPage(window.location) || state.settings.blockOutsideFeed === true;

function startVideoBlocking(): void {
  if (scanner) return;
  scanner = startScanner({
  settings: () => state.settings,
  hot: () => allEntries(),
  onCard: (card) => {
    // 规则层（关键词/UP/UID/BV/分区/数值/卡片类型）：与扩展版一致，先判规则再判标题
    if (state.settings.enabled && state.rules) {
      const info = extractCardInfo(card, { detectAd: state.rules.hideAd || state.rules.badgeKinds.size > 0 });
      info.tags = tagRuntime.tagsOf(bvidFromCard(card));
      const hit = matchCard(info, state.rules);
      if (hit) {
        zlog('hide', hit.reason, { title: (info.title || '').slice(0, 40) });
        addRecord({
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
    }
    const owner = cardOwner(card);
    if (!owner) return false;
    const blocked = blockedMids();
    if (blocked.size > 0 && blocked.has(owner.mid)) {
      hideCard(card);
      return true;
    }
    return false;
  },
  onHit: (biliTitle, result) => {
    addRecord({
      biliTitle,
      zhihuTitle: result.zhihuTitle,
      score: result.score,
      reason: result.reason === 'none' ? 'dice' : result.reason,
      layer: 'dom',
      at: Date.now(),
    });
  },
});

// ---- 卡片悬停操作（与扩展同一套 core/cardActions）----
/** 标签运行时：按 bvid 缓存标签，命中规则就隐藏卡片（与扩展版共用） */
const tagRuntime = createTagRuntime({
  getRules: () => state.rules,
  record: (title, reason) =>
    addRecord({
      biliTitle: title,
      zhihuTitle: '',
      score: 1,
      reason: 'rule',
      detail: reason,
      layer: 'dom',
      at: Date.now(),
    }),
});

/** 点标签 → 加进「标签」规则，并把已知标签的卡片当场重判 */
function addTag(word: string): void {
  const w = word.trim();
  if (!w) return;
  const rules = state.settings.rules ?? DEFAULT_SETTINGS.rules;
  const next = withTagRule(rules, w);
  if (next === rules) return;
  state.settings = { ...state.settings, rules: next };
  saveSettings({ rules: next });
  rebuild();
  tagRuntime.reapplyAll((tags) => tags.includes(w));
  tagPrefetch?.refresh();
  unhideAll();
  scanner?.rescan();
  widget?.refresh();
}

/** 悬停「不看这个」：只屏蔽当前视频（写入 BV 规则，可在规则页移除） */
function blockVideo(bvid: string): void {
  const bv = bvid.trim();
  if (!bv) return;
  const rules = state.settings.rules ?? DEFAULT_SETTINGS.rules;
  if (rules.bvids.includes(bv)) return;
  const next = { ...rules, bvids: [...rules.bvids, bv] };
  state.settings = { ...state.settings, rules: next };
  saveSettings({ rules: next });
  rebuild();
  unhideAll();
  scanner?.rescan();
  widget?.refresh();
}

tagPrefetch = prefetchTags({
  cardSelector: '.bili-video-card, .feed-card',
  bvidOf: bvidFromCard,
  titleOf: (card) => extractTitle(card) || '',
  fetchTags: fetchVideoTags,
  onTags: (bvid, tags) => tagRuntime.apply(bvid, tags),
  // 没配标签规则就一次都不查，省掉无用请求
  enabled: () => (state.settings.rules ?? DEFAULT_SETTINGS.rules).tags.length > 0,
});

cardActions = installCardActions({
  cardSelector: '.bili-video-card, .feed-card',
  settings: () => ({
    showCardActions: state.settings.showCardActions !== false,
    showCardTags: state.settings.showCardTags !== false,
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

/** 按当前页面与配置决定跑不跑视频屏蔽；后续加开关时只改 allowVideoBlocking */
function syncVideoBlocking(): void {
  if (allowVideoBlocking()) startVideoBlocking();
  else stopVideoBlocking();
}

// ---- 浮窗（与扩展同一套 core/widget）----

/** 悬浮窗开关：关掉就销毁，打开就重新挂 */
function syncPill(): void {
  const wantPill = state.settings.showPill !== false;
  // 设置变更导致胶囊显隐变化时重建；菜单打开的隐藏胶囊实例在「继续隐藏」时保留，避免设置面板被打断
  if (widget && widgetHidePill !== !wantPill) {
    widget.destroy();
    widget = null;
  }
  if (!wantPill) return;
  mountUi();
}

/** 开发者选项诊断快照：未确定标签结果的卡片 + 标签取数层状态 */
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

/** 油猴没有弹窗，开关和强度直接放在浮窗的展开面板里 */
function mountUi(force = false): void {
  if (widget || !document.documentElement) return;
  const hidePill = state.settings.showPill === false;
  if (hidePill && !force) return;
  widgetHidePill = hidePill;
  widget = mountWidget({
    hidePill,
    getSession: () => sessionHits,
    getTotal: () => state.stats.total,
    getPool: () => poolEntries().length,
    getRecords: () => state.records,
    onAllow: (record) => {
      if (!state.settings.whitelist.includes(record.biliTitle)) {
        state.settings = {
          ...state.settings,
          whitelist: [...state.settings.whitelist, record.biliTitle],
        };
        saveSettings({ whitelist: [...state.settings.whitelist] });
      }
      state.records = state.records.filter((r) => r.biliTitle !== record.biliTitle);
      writeJson(KEYS.records, state.records);
      widget?.refresh();
    },
    // 油猴版：胶囊展开的是与扩展弹窗同一套完整面板
    panel: {
      getSettings: () => state.settings,
      onPatch: (patch) => {
        state.settings = { ...state.settings, ...patch } as Settings;
        saveSettings(patch);
        rebuild();
        // 规则变了要重判已经看过的卡片，否则新加的规则要等刷新才生效
        unhideAll();
        scanner?.rescan();
        syncPill();
        cardActions?.refresh();
        widget?.refresh();
      },
      onSyncSeed: () => void syncSeed(true),
      onRefresh: () => void refreshHot(true),
      getCurrent: currentVideo,
      onBlockUp: (uid, name) => {
        const mid = Number(uid);
        if (Number.isFinite(mid) && mid > 0) addUp(mid, name);
      },
      getUps: () => state.ups.entries,
      onRemoveUp: (mid) => {
        state.ups = {
          ...state.ups,
          entries: state.ups.entries.filter((entry) => entry.mid !== mid),
          updatedAt: Date.now(),
        };
        writeJson(KEYS.ups, state.ups);
        unhideAll();
        scanner?.rescan();
        widget?.refresh();
      },
      getPoolAt: () => state.pool?.updatedAt ?? 0,
      getPoolError: () => state.pool?.error,
      getDev: () => buildDevState(),
      onRefreshDev: () => {
        widget?.refreshDev();
      },
    },
  });
}

rebuild();
syncVideoBlocking();
// 评论区过滤只跟播放页有关，其它页面没有评论组件
if (isVideoPage(window.location)) {
  commentFilter = installCommentFilter({ getRules: () => state.comments });
  installCommentImagePreload({ enabled: () => state.settings.preloadCommentImages !== false });
}
if (document.documentElement) mountUi();
else document.addEventListener('DOMContentLoaded', () => mountUi(), { once: true });

if (typeof GM_registerMenuCommand === 'function') {
  GM_registerMenuCommand('打开 BiliBlocker 面板', () => {
    mountUi(true);
    widget?.open();
  });
}

// 「开发者选项」里的诊断块：面板开着时每 2 秒刷新一次（只改那一个块，不重绘整个设置页）
window.setInterval(() => {
  if (!document.hidden) widget?.refreshDev();
}, 2000);

void refreshHot().then(() => syncSeed()).then(() => syncUps());
