/**
 * 统一面板：油猴浮层与扩展弹窗共用同一套 DOM/CSS。
 *
 * 设计目标（来自真实用户反馈）：
 *  - 分段导航只有 4 项，窄面板里不折行
 *  - 说明文字不铺在正文里，长解释收进「?」title
 *  - 拦截记录可就地放行、可看到命中原因、标题 hover 展开
 *  - 所有写操作走 onPatch（只发改动字段），不整份覆盖配置
 */
import type { HitRecord, Settings } from './types';
import type { RuleSet } from './rules/rules';
import type { CommentRules } from './comments';
import type { UpEntry } from './ups';
import { buildExport, parseImport } from './rules/import';
import { KNOWN_BADGES } from './rules/domCard';
import { PANEL_CSS } from './ui/panelStyles';
import { dumpLogs, isLogEnabled } from './log';
import { AUTO_HINT, kindLabel, parseQuickInput, type QuickKind } from './rules/quickadd';

export interface PanelState {
  settings: Settings;
  records: HitRecord[];
  total: number;
  /** 题库条目数 */
  poolCount: number;
  /** 上次同步时间戳，0 = 从未 */
  poolAt: number;
  /** 上次同步失败原因 */
  poolError?: string;
  /** 播放页当前视频（用于「屏蔽此 UP」）；非播放页为空 */
  current?: { title: string; up: string; uid: string };
  /** 本地 UP 库（整号屏蔽条目） */
  ups?: UpEntry[];
  /** 开发者选项里的诊断快照（首页推荐流运行时由宿主提供） */
  dev?: DevState;
}

export interface DevUnresolvedCard {
  bvid: string;
  title: string;
  state: 'pending' | 'failed';
}

export interface DevState {
  unresolved: DevUnresolvedCard[];
  tag: {
    cacheSize: number;
    queueLength: number;
    active: number;
    cooldownCount: number;
    riskStrikes: number;
    riskRemainingMs: number;
    fallbackHits: number;
    lastFailure?: {
      bvid: string;
      source: 'primary' | 'fallback';
      reason: string;
      code?: number;
    };
  };
  updatedAt: number;
}

export interface PanelOptions {
  /** 挂载点 */
  mount: HTMLElement;
  getState: () => PanelState;
  /** 只发改动字段；由宿主落到 store.patch */
  onPatch: (patch: Partial<Settings>) => void;
  onAllow: (record: HitRecord) => void;
  /** 屏蔽「正在看的这个 UP」（播放页） */
  onBlockUp?: (uid: string, name: string) => void;
  /** 从 UP 库移除一条（整号屏蔽撤销） */
  onRemoveUp?: (mid: number) => void;
  /** 开发者选项：刷新诊断快照 */
  onRefreshDev?: () => void;
  onSyncSeed?: () => void;
  /** 刷新热榜（与同步题库分开：一个拉热榜，一个拉远端题库） */
  onRefresh?: () => void;
  onClose?: () => void;
  /** overlay：页内浮层（满高）；popup：扩展弹窗（自适应） */
  variant?: 'overlay' | 'popup';
}

export interface PanelHandle {
  refresh: () => void;
  /** 只刷新「开发者选项」里的诊断块，不重绘整个设置页（不打断输入） */
  refreshDev: () => void;
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
  destroy: () => void;
}

const STYLE_ID = 'zbb-panel-style';

const CSS = PANEL_CSS;

const ICONS = {
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v6c0 4.2-3 7.4-7 9-4-1.6-7-4.8-7-9V6l7-3z"/></svg>',
  overview: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="11" width="7" height="10" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/></svg>',
  log: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  rules: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h11M19 7h1M4 17h5M13 17h7"/><circle cx="17" cy="7" r="2.2"/><circle cx="11" cy="17" r="2.2"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3.2"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/></svg>',
  x: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  cross: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

const TABS = [
  { id: 'overview', name: '概览', icon: ICONS.overview },
  { id: 'log', name: '拦截', icon: ICONS.log },
  { id: 'rules', name: '规则', icon: ICONS.rules },
  { id: 'settings', name: '设置', icon: ICONS.settings },
] as const;

type TabId = (typeof TABS)[number]['id'];

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function fmtAgo(at: number): string {
  if (!at) return '从未同步';
  const diff = Date.now() - at;
  if (diff < 60_000) return '刚刚同步';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前同步`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前同步`;
  return `${Math.floor(diff / 86_400_000)} 天前同步`;
}

/** 命中记录按来源归类，用于概览的分布条 */
function bucket(rec: HitRecord): 'zhihu' | 'rule' | 'other' {
  if (rec.reason === 'rule') return 'rule';
  if (rec.reason === 'exact' || rec.reason === 'contain' || rec.reason === 'dice' || rec.reason === 'cover') return 'zhihu';
  return 'other';
}

function tagOf(rec: HitRecord): { cls: string; text: string } {
  if (rec.reason === 'rule') return { cls: 'rule', text: rec.detail ? rec.detail.split(':')[0] : '规则' };
  if (bucket(rec) === 'zhihu') return { cls: 'zh', text: '搬运热榜' };
  return { cls: 'up', text: 'UP 库' };
}

/** 记录页的筛选条件 */
export type LogFilter = 'all' | 'zhihu' | 'rule' | 'other';

/** 记录是否通过搜索与来源筛选（纯函数，便于单测） */
export function matchesLogFilter(rec: HitRecord, query: string, filter: LogFilter): boolean {
  if (filter !== 'all' && bucket(rec) !== filter) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${rec.biliTitle}\n${rec.zhihuTitle ?? ''}\n${rec.detail ?? ''}`.toLowerCase().includes(q);
}

export function mountPanel(opts: PanelOptions): PanelHandle {
  const doc = opts.mount.ownerDocument ?? document;
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (doc.head ?? doc.documentElement).appendChild(style);
  }

  const root = doc.createElement('div');
  root.className = 'zbb-panel';
  root.setAttribute('data-zbb-panel', '1');
  root.innerHTML = `
    <div class="zbb-head">
      <div class="zbb-logo">${ICONS.shield}</div>
      <div class="zbb-name">BiliBlocker</div>
      <div class="zbb-state"><span class="zbb-dot"></span><span class="zbb-state-t">运行中</span></div>
      <div class="zbb-spacer"></div>
      <button class="zbb-iconbtn" data-act="close" title="关闭">${ICONS.x}</button>
    </div>
    <div class="zbb-seg">
      ${TABS.map((t) => `<button data-tab="${t.id}">${t.icon}${t.name}</button>`).join('')}
    </div>
    <div class="zbb-body"><div data-pane="overview"></div><div data-pane="log" class="zbb-hidden"></div><div data-pane="rules" class="zbb-hidden"></div><div data-pane="settings" class="zbb-hidden"></div></div>
    <div class="zbb-foot"><span class="zbb-num">BiliBlocker v0.11.1</span><span class="zbb-spacer"></span></div>
  `;
  opts.mount.appendChild(root);

  /** 快速添加当前选中的类型：'auto' 才做猜测 */
  let quickKind: QuickKind = 'auto';
  /** 记录页的搜索词与来源筛选；面板重渲染时保留 */
  let logQuery = '';
  let logFilter: LogFilter = 'all';
  /** 开发者选项展开状态：默认收起，重渲染时保留 */
  let devOpen = false;

  /** 实时把「会落到哪条规则」写出来，避免用户点完才发现加错地方 */
  const updatePreview = (): void => {
    const box = root.querySelector('#zbb-quick-preview');
    const input = root.querySelector('#zbb-quick-input') as HTMLTextAreaElement | null;
    if (!box || !input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 96)}px`;
    if (!input.value.trim()) {
      box.textContent = '';
      return;
    }
    const { hits, skipped } = parseQuickInput(input.value, quickKind);
    const lines = hits.slice(0, 5).map((h) => `${h.value} → ${kindLabel(h.target)}`);
    if (hits.length > 5) lines.push(`共 ${hits.length} 条`);
    if (skipped.length) lines.push(`${skipped.length} 条没认出来`);
    box.textContent = lines.join('\n');
  };

  root.addEventListener('input', (event) => {
    const id = (event.target as HTMLElement).id;
    if (id === 'zbb-quick-input') updatePreview();
    if (id === 'zbb-log-q') {
      logQuery = (event.target as HTMLInputElement).value;
      updateLogList();
    }
  });

  root.addEventListener('keydown', (event) => {
    if ((event.target as HTMLElement).id !== 'zbb-quick-input') return;
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    (root.querySelector('[data-act="quick-add"]') as HTMLElement | null)?.click();
  });

  let active: TabId = 'overview';
  const pane = (id: TabId) => root.querySelector(`[data-pane="${id}"]`) as HTMLElement;

  const setTab = (id: TabId): void => {
    active = id;
    root.querySelectorAll<HTMLButtonElement>('.zbb-seg button').forEach((b) => {
      b.classList.toggle('on', b.dataset.tab === id);
    });
    for (const t of TABS) pane(t.id).classList.toggle('zbb-hidden', t.id !== id);
    renderActive();
  };

  const patchRules = (patch: Partial<RuleSet>): void => {
    const st = opts.getState();
    opts.onPatch({ rules: { ...st.settings.rules, ...patch } });
  };
  const patchComments = (patch: Partial<CommentRules>): void => {
    const st = opts.getState();
    opts.onPatch({ comments: { ...st.settings.comments, ...patch } });
  };

  const renderOverview = (st: PanelState): string => {
    const counts = { zhihu: 0, rule: 0, other: 0 };
    for (const r of st.records) counts[bucket(r)] += 1;
    const sum = Math.max(1, counts.zhihu + counts.rule + counts.other);
    const pct = (n: number) => `${Math.round((n / sum) * 100)}%`;
    const recent = st.records.slice(0, 3);
    const cur = st.current;
    return `
      ${cur ? `<div class="zbb-card" style="border-color:var(--pink-line)">
        <div class="zbb-eyebrow">正在看</div>
        <div style="font-size:13px;line-height:1.5;margin:5px 0 8px">${esc(cur.title)}</div>
        <div class="zbb-row" style="border:0;padding:0">
          <span class="zbb-num" style="color:var(--text2)">${esc(cur.up || '未知 UP')}</span>
          <span class="zbb-spacer"></span>
          ${cur.uid ? `<button class="zbb-btn pink sm" data-act="block-up" data-uid="${esc(cur.uid)}" data-name="${esc(cur.up)}">屏蔽此 UP</button>` : ''}
        </div>
      </div>` : ''}
      <div class="zbb-card">
        <div class="zbb-eyebrow">累计拦截</div>
        <div class="zbb-huge">${st.total}<small>条</small></div>
        <div class="zbb-bar">
          <i style="width:${pct(counts.zhihu)};background:var(--pink)"></i>
          <i style="width:${pct(counts.rule)};background:var(--blue)"></i>
          <i style="width:${pct(counts.other)};background:#e5a54b"></i>
        </div>
        <div class="zbb-legend">
          <span><i class="zbb-sw" style="background:var(--pink)"></i>搬运热榜 <b>${counts.zhihu}</b></span>
          <span><i class="zbb-sw" style="background:var(--blue)"></i>规则命中 <b>${counts.rule}</b></span>
          <span><i class="zbb-sw" style="background:#e5a54b"></i>其它 <b>${counts.other}</b></span>
        </div>
        <div class="zbb-hint">${q(`按最近 ${st.records.length} 条命中统计`)}</div>
      </div>
      <div class="zbb-sect"><h4>最近拦截</h4><span class="more" data-act="tab-log">全部 →</span></div>
      <div class="zbb-card" style="padding:2px 13px">${recent.length ? recent.map(hitRow).join('') : '<div class="zbb-empty">还没有拦截记录</div>'}</div>
      <div class="zbb-sect"><h4>题库</h4></div>
      <div class="zbb-card">
        <div class="zbb-row" style="border:0;padding:0">
          <div><div style="font-weight:600" class="zbb-num">${st.poolCount} 条</div><div class="desc">${esc(fmtAgo(st.poolAt))}</div></div>
          <div class="zbb-spacer"></div>
          <button class="zbb-btn sm ghost" data-act="sync">立即同步</button>
        </div>
        ${st.poolError ? `<div class="zbb-hint">上次失败：${esc(st.poolError)}</div>` : ''}
      </div>`;
  };

  const hitRow = (rec: HitRecord): string => {
    const tag = tagOf(rec);
    // 规则命中：detail 形如「关键词:送十连」，前缀已经有徽章了，正文只留具体规则；
    // 没有冒号（例如「广告卡」）说明整串就是维度名，正文留空免得重复
    const raw = rec.reason === 'rule' ? (rec.detail ?? '') : '';
    const why = rec.reason === 'rule' ? (raw.includes(':') ? raw.replace(/^[^:]*:/, '') : '') : `${rec.score.toFixed(2)} ${rec.reason}`;
    return `
      <div class="zbb-hit">
        <div class="ico">${ICONS.cross}</div>
        <div class="txt">
          <div class="t">${esc(rec.biliTitle)}</div>
          <div class="meta"><span class="zbb-tag ${tag.cls}">${esc(tag.text)}</span><span class="zbb-num">${esc(why)}</span></div>
        </div>
        <button class="zbb-allow" data-act="open" data-key="${esc(rec.biliTitle)}" title="在 B 站搜索这条标题">打开</button>
        <button class="zbb-allow" data-act="allow" data-key="${esc(rec.biliTitle)}">放行</button>
      </div>`;
  };

  const renderLog = (st: PanelState): string => {
    if (!st.records.length) return '<div class="zbb-card"><div class="zbb-empty">还没有拦截记录。刷新 B 站首页试试。</div></div>';
    const filters: Array<[LogFilter, string]> = [
      ['all', '全部'],
      ['zhihu', '搬运'],
      ['rule', '规则'],
      ['other', '其它'],
    ];
    return `
      <div class="zbb-quick"><input id="zbb-log-q" placeholder="搜索标题或规则……" value="${esc(logQuery)}"></div>
      <div class="zbb-quick-kinds">${filters
        .map(
          ([id, label]) =>
            `<button class="zbb-kchip${logFilter === id ? ' on' : ''}" data-act="log-filter" data-filter="${id}">${label}</button>`,
        )
        .join('')}</div>
      <div class="zbb-card" style="padding:2px 13px" id="zbb-log-list">${logRows(st)}</div>`;
  };

  /** 只重绘列表容器，输入框不重建，光标与输入法状态不会丢 */
  const logRows = (st: PanelState): string => {
    const shown = st.records.filter((r) => matchesLogFilter(r, logQuery, logFilter));
    if (!shown.length) return `<div class="zbb-empty">没有匹配的记录（共 ${st.records.length} 条）</div>`;
    const head =
      shown.length === st.records.length
        ? ''
        : `<div class="zbb-hint" style="padding:8px 0 4px">匹配 ${shown.length} / ${st.records.length} 条</div>`;
    return head + shown.map(hitRow).join('');
  };

  const updateLogList = (): void => {
    const st = opts.getState();
    const list = root.querySelector('#zbb-log-list');
    if (list) list.innerHTML = logRows(st);
  };

  /**
   * 分区是有限集合，直接给备选：点一下就加，不用手打。
   * 已经加过的置灰不可点，避免重复。
   */
  const PARTITION_PRESETS = ['番剧', '国创', '动画', '电影', '电视剧', '纪录片', '综艺', '游戏', '鬼畜', '音乐', '舞蹈', '科技', '生活', '美食', '动物', '汽车', '时尚', '资讯', '娱乐', '知识'];

  const partitionPresets = (chosen: string[]): string => {
    const has = new Set(chosen);
    return `<div class="zbb-quick-kinds">${PARTITION_PRESETS.map(
      (name) =>
        `<button class="zbb-kchip${has.has(name) ? ' on' : ''}" data-act="add-partition" data-name="${esc(name)}">${esc(name)}</button>`,
    ).join('')}</div>`;
  };

  const chips = (list: string[], group: string): string =>
    list.length
      ? list.map((v, i) => `<span class="zbb-chip">${esc(v)}<i data-act="del" data-group="${group}" data-i="${i}">×</i></span>`).join('')
      : '<span class="zbb-empty">还没有</span>';

  const group = (id: string, name: string, body: string, count?: number, collapsed = false): string => `
    <div class="zbb-group" data-group-box="${id}">
      <div class="zbb-ghead" data-act="toggle-group" data-group="${id}">
        <span class="gname">${name}</span>${count != null ? `<span class="count">${count}</span>` : ''}<span class="chev">${collapsed ? '›' : '⌄'}</span>
      </div>
      <div class="zbb-gbody${collapsed ? ' zbb-hidden' : ''}" data-group-body="${id}">${body}</div>
    </div>`;

  const numRow = (label: string, key: keyof RuleSet['block'], value: number, unit: string): string => `
    <div class="zbb-row"><span class="label">${label}</span><span class="zbb-spacer"></span>
      <input class="zbb-num" data-num="${key}" value="${value}" style="width:56px;text-align:right;background:#141518;border:1px solid var(--line);border-radius:7px;color:var(--text);padding:3px 7px;font:inherit;font-size:12px">${unit}
    </div>`;

  const q = (tip: string): string => `<i class="zbb-q" title="${esc(tip)}">!</i>`;

  const quickKindRow = (): string => {
    const kinds: Array<[QuickKind, string]> = [
      ['auto', '自动'],
      ['keyword', '标题'],
      ['up', 'UP 名'],
      ['uid', 'UID'],
      ['bv', 'BV 号'],
      ['regex', '正则'],
      ['partition', '分区'],
      ['allow', '白名单'],
      ['tags', '标签'],
    ];
    return `<div class="zbb-quick-kinds">${kinds
      .map(([k, label]) => {
        const chip = `<button class="zbb-kchip${quickKind === k ? ' on' : ''}" data-act="quick-kind" data-kind="${k}">${label}</button>`;
        return k === 'auto' && quickKind === 'auto' ? chip + q(AUTO_HINT) : chip;
      })
      .join('')}</div>`;
  };

  const renderRules = (st: PanelState): string => {
    const r = st.settings.rules;
    const ups = st.ups ?? [];
    const upChips = ups.length
      ? ups
          .map(
            (u) =>
              `<span class="zbb-chip" title="mid ${u.mid} · ${u.source === 'manual' ? '手动' : '自动发现'}">${esc(
                u.name || String(u.mid),
              )}<i data-act="del-up" data-mid="${u.mid}">×</i></span>`,
          )
          .join('')
      : '<span class="zbb-empty">还没有</span>';
    const upHint = ups.some((u) => u.source === 'auto')
      ? '<div class="zbb-hint" style="padding:4px 11px 0">自动发现的条目会在下次同步 UP 库时重新出现</div>'
      : '';
    return `
      <div class="zbb-quick-box">
        ${quickKindRow()}
        <div class="zbb-quick">
          <textarea id="zbb-quick-input" rows="1" placeholder="标题 / BV 号 / UP 名 / UID / 正则，可一次粘贴多行"></textarea>
          <button class="zbb-btn pink" data-act="quick-add">添加</button>
        </div>
        <div class="zbb-quick-preview" id="zbb-quick-preview"></div>
      </div>
      ${group('keywords', '标题关键词', chips(r.keywords, 'keywords'), r.keywords.length)}
      ${group('upNames', 'UP 主名', chips(r.upNames, 'upNames'), r.upNames.length)}
      ${group('upLib', 'UP 库（整号屏蔽）', upChips + upHint, ups.length)}
      ${group('uids', 'UID', chips(r.uids, 'uids'), r.uids.length)}
      ${group('bvids', 'BV 号', chips(r.bvids, 'bvids'), r.bvids.length)}
      ${group('partitions', '分区', partitionPresets(r.partitions) + chips(r.partitions, 'partitions'), r.partitions.length)}
      ${group('allowKeywords', '白名单', chips(r.allowKeywords, 'allowKeywords'), r.allowKeywords.length)}
      ${group('tags', '标签', chips(r.tags, 'tags'), r.tags.length)}
      ${group(
        'matching',
        '匹配方式',
        `<div class="zbb-gbody block" style="padding:0">
          <div class="zbb-row" style="border:0"><span class="label">反绕过模糊匹配 ${q('忽略空格、标点等分隔符后再匹配：「原 神」「原.神」也能拦住')}</span><span class="zbb-spacer"></span><button class="zbb-tgl ${r.fuzzyMatch !== false ? 'on' : ''}" data-act="toggle-rule" data-key="fuzzyMatch"></button></div>
        </div>`,
      )}
      ${group(
        'thresholds',
        '数值阈值',
        `<div class="zbb-gbody block" style="padding:0">
          ${numRow('播放少于', 'minViews', r.block.minViews, '万')}
          ${numRow('播放多于', 'maxViews', r.block.maxViews, '万')}
          ${numRow('点赞少于', 'minLikes', r.block.minLikes, '个')}
          ${numRow('时长少于', 'minDuration', r.block.minDuration, '秒')}
          ${numRow('时长多于', 'maxDuration', r.block.maxDuration, '秒')}
          ${numRow('营销号赞率低于', 'spamLikeRatio', r.block.spamLikeRatio, '%')}
         </div>`,
      )}
      ${group(
        'cardTypes',
        '卡片类型',
        `<div class="zbb-gbody block" style="padding:0">
          <div class="zbb-row"><span class="label">广告卡</span><span class="zbb-spacer"></span><button class="zbb-tgl ${r.hideAd ? 'on' : ''}" data-act="toggle-rule" data-key="hideAd"></button></div>
          <div class="zbb-row"><span class="label">直播卡</span><span class="zbb-spacer"></span><button class="zbb-tgl ${r.hideLive ? 'on' : ''}" data-act="toggle-rule" data-key="hideLive"></button></div>
          <div class="zbb-row" style="border:0"><span class="label">左上角标卡 ${q('左上角带这些角标的卡片，点一下开关某一类；「全开 / 全关」可一键切换')}</span>
            <span class="zbb-num" style="font-size:11px;color:#7d838c">${r.badgeKinds.length}/${KNOWN_BADGES.size}</span>
            <span class="zbb-spacer"></span>
            <button class="zbb-btn sm ghost" data-act="badge-all" data-mode="on">全开</button>
            <button class="zbb-btn sm ghost" data-act="badge-all" data-mode="off" style="margin-left:6px">全关</button>
          </div>
          <div class="zbb-quick-kinds" style="padding:0 11px 10px">${[...KNOWN_BADGES]
            .map(
              (name) =>
                `<button class="zbb-kchip${r.badgeKinds.includes(name) ? ' on' : ''}" data-act="toggle-badge" data-name="${esc(name)}">${esc(name)}</button>`,
            )
            .join('')}</div>
         </div>`,
      )}
      ${group(
        'comments',
        '评论区过滤',
        `<div class="zbb-gbody block" style="padding:0">
          <div class="zbb-row"><span class="label">启用评论区过滤</span><span class="zbb-spacer"></span><button class="zbb-tgl ${st.settings.comments.enabled ? 'on' : ''}" data-act="toggle-cmt" data-key="enabled"></button></div>
          <div class="zbb-row"><span class="label">AI 总结机器人</span><span class="zbb-spacer"></span><button class="zbb-tgl ${st.settings.comments.hideBot ? 'on' : ''}" data-act="toggle-cmt" data-key="hideBot"></button></div>
          <div class="zbb-row"><span class="label">默认头像 / 无头像</span><span class="zbb-spacer"></span><button class="zbb-tgl ${st.settings.comments.hideNoFace ? 'on' : ''}" data-act="toggle-cmt" data-key="hideNoFace"></button></div>
          <div class="zbb-row"><span class="label">带货导流评论</span><span class="zbb-spacer"></span><button class="zbb-tgl ${st.settings.comments.hideAd ? 'on' : ''}" data-act="toggle-cmt" data-key="hideAd"></button></div>
          <div class="zbb-row"><span class="label">纯表情 / 纯 @</span><span class="zbb-spacer"></span><button class="zbb-tgl ${st.settings.comments.hideEmojiOnly ? 'on' : ''}" data-act="toggle-cmt" data-key="hideEmojiOnly"></button></div>
         </div>`,
      )}`;
  };

  const renderSettings = (st: PanelState): string => {
    const s = st.settings;
    const modes: { id: string; name: string; n: number }[] = [
      { id: 'conservative', name: '保守', n: 0.86 },
      { id: 'standard', name: '标准', n: 0.78 },
      { id: 'aggressive', name: '激进', n: 0.66 },
    ];
    return `
      <div class="zbb-card">
        <div class="zbb-eyebrow">搬运视频匹配强度</div>
        <div class="zbb-modes">
          ${modes
            .map(
              (m) =>
                `<button class="zbb-mode ${Math.abs(s.threshold - m.n) < 0.005 ? 'on' : ''}" data-act="mode" data-n="${m.n}"><b>${m.name}</b><span>${m.n}</span></button>`,
            )
            .join('')}
        </div>
        <div class="zbb-hint">${q('只影响搬运热榜这一路，关键词与 UP 规则不受影响')}</div>
      </div>
      <div class="zbb-sect"><h4>通用</h4></div>
      <div class="zbb-card" style="padding:2px 13px">
        <div class="zbb-row"><div><div class="label">启用拦截</div></div><span class="zbb-spacer"></span><button class="zbb-tgl ${s.enabled ? 'on' : ''}" data-act="toggle" data-key="enabled"></button></div>
        <div class="zbb-row"><div><div class="label">按 UP 库整号屏蔽</div></div><span class="zbb-spacer"></span><button class="zbb-tgl ${s.upBlockEnabled ? 'on' : ''}" data-act="toggle" data-key="upBlockEnabled"></button></div>
        <div class="zbb-row"><div class="label">评论区大图预加载 ${q('滚到图片附近就缓存原图，点开秒开；会多花一点流量')}</div><span class="zbb-spacer"></span><button class="zbb-tgl ${s.preloadCommentImages !== false ? 'on' : ''}" data-act="toggle" data-key="preloadCommentImages"></button></div>
        <div class="zbb-row"><div class="label">右下角悬浮窗</div><span class="zbb-spacer"></span><button class="zbb-tgl ${s.showPill !== false ? 'on' : ''}" data-act="toggle" data-key="showPill"></button></div>
        <div class="zbb-row"><div class="label">卡片悬停按钮 ${q('鼠标停在卡片左半边时显示「屏蔽此 UP」')}</div><span class="zbb-spacer"></span><button class="zbb-tgl ${s.showCardActions !== false ? 'on' : ''}" data-act="toggle" data-key="showCardActions"></button></div>
        <div class="zbb-row"><div class="label">卡片悬停标签 ${q('左半边悬停时列出这个视频的标签，点一下加进屏蔽词')}</div><span class="zbb-spacer"></span><button class="zbb-tgl ${s.showCardTags !== false ? 'on' : ''}" data-act="toggle" data-key="showCardTags"></button></div>
      </div>
      <div class="zbb-sect"><h4>题库同步</h4></div>
      <div class="zbb-card" style="padding:2px 13px">
        <div class="zbb-row"><div><div class="label">题库保留天数</div></div><span class="zbb-spacer"></span><span class="zbb-num">${s.poolDays} 天</span></div>
        <div class="zbb-row"><div><div class="label">题库条目上限</div></div><span class="zbb-spacer"></span><span class="zbb-num">${s.poolMax}</span></div>
        <div class="zbb-row"><div><div class="label">当前题库</div></div><span class="zbb-spacer"></span><span class="zbb-num">${st.poolCount} 条</span></div>
        <div class="zbb-row" style="padding-bottom:6px"><div><div class="label">题库来源</div></div><span class="zbb-spacer"></span></div>
        <input id="zbb-seed-url" value="${esc(s.remoteSeedUrls[0] ?? '')}" placeholder="留空则不启用远端题库"
          style="width:100%;margin:2px 0 10px;background:#141518;border:1px solid var(--line);border-radius:8px;color:var(--text);font:inherit;font-size:11.5px;padding:6px 8px;outline:none">
        <div class="zbb-row" style="border:0;padding:0 0 10px">
          <button class="zbb-btn sm ghost" data-act="refresh">刷新热榜</button>
          <span class="zbb-spacer"></span>
          <button class="zbb-btn sm ghost" data-act="sync">同步题库</button>
        </div>
      </div>
      <div class="zbb-sect"><h4>数据</h4></div>
      <div class="zbb-card">
        <div class="zbb-row" style="border:0;padding:0 0 8px">
          <button class="zbb-btn sm ghost" data-act="import">导入规则文件</button>
          <span class="zbb-spacer"></span>
          <button class="zbb-btn sm ghost" data-act="export">导出配置</button>
        </div>
        <div class="zbb-hint" id="zbb-import-msg">${q('支持本产品导出的配置与 biliHoyoFairy 导出的规则 JSON；只覆盖规则与评论设置，不动题库与统计')}</div>
        <input type="file" id="zbb-import-file" accept="application/json,.json" class="zbb-hidden">
      </div>
      ${group(
        'dev',
        '开发者选项',
        `<div class="zbb-card" style="padding:2px 13px">
          <div class="zbb-row"><div class="label">运行日志 ${q('排查「这条为什么没拦」时打开：记录规则、标签拉取与判定过程；内存保留 2000 条，落盘 1000 条')}</div><span class="zbb-spacer"></span><button class="zbb-tgl ${s.debugLog ? 'on' : ''}" data-act="toggle" data-key="debugLog"></button></div>
          <div class="zbb-row"><div class="label">导出运行日志</div><span class="zbb-spacer"></span><button class="zbb-btn sm ghost" data-act="export-logs">导出</button></div>
        </div>
        <div class="zbb-card" style="padding:10px 13px"><div id="zbb-dev-state">${renderDev(st)}</div></div>`,
        undefined,
        !devOpen,
      )}`;
  };

  const renderDev = (st: PanelState): string => {
    const dev = st.dev;
    if (!dev) {
      return `<div class="zbb-hint" style="padding:0">未确定卡片：仅首页推荐流运行时可用（可能尚未开始加载，点右侧刷新） <button class="zbb-btn sm ghost" data-act="refresh-dev">刷新</button></div>`;
    }
    const list = dev.unresolved.slice(0, 5);
    const rows = list.length
      ? list
          .map(
            (u) =>
              `<div class="zbb-hint" style="padding:2px 0">${u.state === 'pending' ? '等待查询' : '失败重试中'}：${
                u.title ? esc(u.title) : '（无标题）'
              } <span class="zbb-num">${esc(u.bvid)}</span></div>`,
          )
          .join('') + (dev.unresolved.length > list.length ? `<div class="zbb-hint" style="padding:2px 0">另有 ${dev.unresolved.length - list.length} 张</div>` : '')
      : '<div class="zbb-hint" style="padding:2px 0">当前没有未确定卡片</div>';
    const risk =
      dev.tag.riskRemainingMs > 0
        ? `熔断中（剩余 ${Math.ceil(dev.tag.riskRemainingMs / 1000)} 秒，第 ${dev.tag.riskStrikes} 次）`
        : `正常（连续触发 ${dev.tag.riskStrikes} 次）`;
    const failure = dev.tag.lastFailure;
    const failureText = failure
      ? ` · 最近失败：${failure.source === 'fallback' ? '兜底源' : '主源'} ${failure.reason}${
          failure.code !== undefined ? `（${failure.code}）` : ''
        } ${failure.bvid}`
      : '';
    const time = new Date(dev.updatedAt).toLocaleTimeString();
    return `
      <div class="zbb-row" style="border:0;padding:0 0 4px">
        <span class="label">未确定卡片</span><span class="zbb-spacer"></span>
        <span class="zbb-num">${dev.unresolved.length} 张</span>
        <button class="zbb-btn sm ghost" data-act="refresh-dev" style="margin-left:6px">刷新</button>
      </div>
      ${rows}
      <div class="zbb-hint" style="padding:4px 0 0">标签取数：缓存 ${dev.tag.cacheSize} 条 · 队列 ${dev.tag.queueLength} · 进行中 ${dev.tag.active} · 冷却 ${dev.tag.cooldownCount} · 兜底成功 ${dev.tag.fallbackHits}</div>
      ${failureText ? `<div class="zbb-hint" style="padding:2px 0 0">${esc(failureText)}</div>` : ''}
      <div class="zbb-hint" style="padding:2px 0 0">风控：${esc(risk)} · 更新于 ${esc(time)}</div>`;
  };

  const renderActive = (): void => {
    const st = opts.getState();
    const dot = root.querySelector('.zbb-dot');
    const stateText = root.querySelector('.zbb-state-t');
    dot?.classList.toggle('off', !st.settings.enabled);
    if (stateText) stateText.textContent = st.settings.enabled ? '运行中' : '已暂停';
    const html = active === 'overview' ? renderOverview(st) : active === 'log' ? renderLog(st) : active === 'rules' ? renderRules(st) : renderSettings(st);
    pane(active).innerHTML = html;
  };

  root.addEventListener('click', (event) => {
    const seg = (event.target as HTMLElement).closest('.zbb-seg button') as HTMLElement | null;
    if (seg?.dataset.tab) {
      setTab(seg.dataset.tab as TabId);
      return;
    }
    const el = (event.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!el) return;
    const act = el.dataset.act;
    const st = opts.getState();

    if (act === 'close') {
      opts.onClose?.();
      return;
    }
    if (act === 'tab-log') {
      setTab('log');
      return;
    }
    if (act === 'sync') {
      opts.onSyncSeed?.();
      return;
    }
    if (act === 'refresh') {
      opts.onRefresh?.();
      return;
    }
    if (act === 'open') {
      const key = el.dataset.key ?? '';
      if (key) {
        window.open(`https://search.bilibili.com/all?keyword=${encodeURIComponent(key)}`, '_blank', 'noopener');
      }
      return;
    }
    if (act === 'block-up') {
      const uid = el.dataset.uid ?? '';
      const name = el.dataset.name ?? '';
      if (uid) opts.onBlockUp?.(uid, name);
      return;
    }
    if (act === 'import') {
      const input = root.querySelector('#zbb-import-file') as HTMLInputElement | null;
      input?.click();
      return;
    }
    if (act === 'export') {
      const blob = new Blob([buildExport(st.settings)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `BiliBlocker-rules-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      return;
    }
    if (act === 'allow') {
      const key = el.dataset.key ?? '';
      const rec = st.records.find((r) => r.biliTitle === key);
      if (rec) opts.onAllow(rec);
      return;
    }
    if (act === 'toggle') {
      const key = el.dataset.key as keyof Settings;
      opts.onPatch({ [key]: !st.settings[key] } as Partial<Settings>);
      return;
    }
    if (act === 'toggle-rule') {
      const key = el.dataset.key as 'hideAd' | 'hideLive' | 'fuzzyMatch';
      patchRules({ [key]: !st.settings.rules[key] } as Partial<RuleSet>);
      return;
    }
    if (act === 'toggle-cmt') {
      const key = el.dataset.key as keyof CommentRules;
      patchComments({ [key]: !st.settings.comments[key] } as Partial<CommentRules>);
      return;
    }
    if (act === 'mode') {
      opts.onPatch({ threshold: Number(el.dataset.n) });
      return;
    }
    if (act === 'del') {
      const g = el.dataset.group as keyof RuleSet;
      const i = Number(el.dataset.i);
      const list = [...(st.settings.rules[g] as string[])];
      list.splice(i, 1);
      patchRules({ [g]: list } as Partial<RuleSet>);
      return;
    }
    if (act === 'del-up') {
      const mid = Number(el.dataset.mid);
      if (Number.isFinite(mid) && mid > 0) opts.onRemoveUp?.(mid);
      return;
    }
    if (act === 'toggle-group') {
      const body = root.querySelector(`[data-group-body="${el.dataset.group}"]`);
      body?.classList.toggle('zbb-hidden');
      if (el.dataset.group === 'dev') devOpen = !body?.classList.contains('zbb-hidden');
      el.querySelector('.chev')!.textContent = body?.classList.contains('zbb-hidden') ? '›' : '⌄';
      return;
    }
    if (act === 'refresh-dev') {
      opts.onRefreshDev?.();
      return;
    }
    if (act === 'export-logs') {
      const json = dumpLogs({ version: 'panel', enabled: isLogEnabled() });
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = url;
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      a.download = `BiliBlocker-log-${stamp}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      return;
    }
    if (act === 'badge-all') {
      const mode = el.dataset.mode === 'off' ? 'off' : 'on';
      patchRules({ badgeKinds: mode === 'on' ? [...KNOWN_BADGES] : [] });
      return;
    }
    if (act === 'toggle-badge') {
      const name = el.dataset.name ?? '';
      if (!name) return;
      const cur = st.settings.rules.badgeKinds;
      const next = cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name];
      patchRules({ badgeKinds: next });
      return;
    }
    if (act === 'add-partition') {
      const name = el.dataset.name ?? '';
      if (!name) return;
      const cur = st.settings.rules.partitions;
      if (cur.includes(name)) return;
      patchRules({ partitions: [...cur, name] });
      return;
    }
    if (act === 'log-filter') {
      logFilter = (el.dataset.filter as LogFilter) ?? 'all';
      root.querySelectorAll('[data-act="log-filter"]').forEach((chip) => {
        chip.classList.toggle('on', (chip as HTMLElement).dataset.filter === logFilter);
      });
      updateLogList();
      return;
    }
    if (act === 'quick-kind') {
      const kind = (el.dataset.kind as QuickKind) ?? 'auto';
      quickKind = kind;
      // 只换选中态与「!」的归属，不动输入框内容
      const row = root.querySelector('.zbb-quick-kinds');
      if (row) row.outerHTML = quickKindRow();
      updatePreview();
      return;
    }
    if (act === 'quick-add') {
      const input = root.querySelector('#zbb-quick-input') as HTMLTextAreaElement | null;
      const raw = input?.value ?? '';
      if (!raw.trim()) return;
      const { hits } = parseQuickInput(raw, quickKind);
      if (!hits.length) return;

      const r = st.settings.rules;
      const buckets: Record<string, string[]> = {
        keyword: [...r.keywords],
        up: [...r.upNames],
        uid: [...r.uids],
        bv: [...r.bvids],
        partition: [...r.partitions],
        allow: [...r.allowKeywords],
        tags: [...r.tags],
      };
      const seen = new Set(Object.values(buckets).flat());
      let added = 0;
      let dup = 0;
      for (const hit of hits) {
        if (seen.has(hit.value)) {
          dup += 1;
          continue;
        }
        seen.add(hit.value);
        buckets[hit.target].push(hit.value);
        added += 1;
      }
      if (!added) {
        const preview = root.querySelector('#zbb-quick-preview');
        if (preview) preview.textContent = `这 ${dup} 条已经在规则里了`;
        return;
      }
      patchRules({
        keywords: buckets.keyword,
        upNames: buckets.up,
        uids: buckets.uid,
        bvids: buckets.bv,
        partitions: buckets.partition,
        allowKeywords: buckets.allow,
        tags: buckets.tags,
      });
      if (input) input.value = '';
      return;
    }
  });

  root.addEventListener('change', (event) => {
    const target = event.target as HTMLInputElement;
    if (target.id === 'zbb-import-file') {
      const file = target.files?.[0];
      if (!file) return;
      void file.text().then((text) => {
        const res = parseImport(text);
        const msg = root.querySelector('#zbb-import-msg');
        if (!res.ok || !res.patch) {
          if (msg) msg.textContent = `导入失败：${res.error ?? '未知错误'}`;
          return;
        }
        opts.onPatch(res.patch);
        const skip = res.skipped.length ? `；跳过：${res.skipped.join('、')}` : '';
        // 面板会因配置变更重渲染，等它刷完再写提示
        setTimeout(() => {
          const el = root.querySelector('#zbb-import-msg');
          if (el) el.textContent = `已导入 ${res.imported} 条规则${skip}（已保存）`;
        }, 80);
      });
      return;
    }
    if (target.id === 'zbb-seed-url') {
      const url = target.value.trim();
      opts.onPatch({ remoteSeedUrls: url ? [url] : [] });
      return;
    }
    const key = target.dataset?.num as keyof RuleSet['block'] | undefined;
    if (!key) return;
    const value = Number(target.value) || 0;
    const st = opts.getState();
    patchRules({ block: { ...st.settings.rules.block, [key]: value } });
  });

  setTab('overview');

  return {
    refresh: renderActive,
    refreshDev: () => {
      const box = root.querySelector('#zbb-dev-state');
      if (box) box.innerHTML = renderDev(opts.getState());
    },
    open: () => root.classList.remove('zbb-hidden'),
    close: () => root.classList.add('zbb-hidden'),
    isOpen: () => !root.classList.contains('zbb-hidden'),
    destroy: () => root.remove(),
  };
}
