/**
 * 扩展弹窗：只负责取数据 + 装配统一面板。
 * 面板本身在 core/panel.ts，与油猴浮层共用同一套 DOM/CSS。
 */
import { mountPanel, type DevState } from '../core/panel';
import { unwrapSettings } from '../core/store';
import { DEFAULT_SETTINGS, KEYS, type HitRecord, type HotPool, type Settings, type Stats } from '../core/types';
import type { UpEntry } from '../core/ups';

let settings: Settings = { ...DEFAULT_SETTINGS };
let records: HitRecord[] = [];
let pool: HotPool | null = null;
let total = 0;
let ups: UpEntry[] = [];
let dev: DevState | undefined;

const root = document.getElementById('root');
if (!root) throw new Error('popup 缺少挂载点');

const panel = mountPanel({
  mount: root,
  variant: 'popup',
  getState: () => ({
    settings,
    records,
    total,
    poolCount: pool?.entries.length ?? 0,
    poolAt: pool?.updatedAt ?? 0,
    poolError: pool?.error,
    ups,
    dev,
  }),
  onPatch: (patch) => {
    void (async () => {
      const res = (await chrome.runtime.sendMessage({ type: 'PATCH_SETTINGS', patch })) as
        | { ok?: boolean; settings?: Settings }
        | undefined;
      if (res?.settings) settings = res.settings;
      panel.refresh();
    })();
  },
  onAllow: (record) => {
    void (async () => {
      const whitelist = settings.whitelist.includes(record.biliTitle)
        ? settings.whitelist
        : [...settings.whitelist, record.biliTitle];
      const res = (await chrome.runtime.sendMessage({ type: 'PATCH_SETTINGS', patch: { whitelist } })) as
        | { ok?: boolean; settings?: Settings }
        | undefined;
      if (res?.settings) settings = res.settings;
      records = records.filter((r) => r.biliTitle !== record.biliTitle);
      await chrome.storage.local.set({ [KEYS.records]: records });
      panel.refresh();
    })();
  },
  onSyncSeed: () => {
    void (async () => {
      await chrome.runtime.sendMessage({ type: 'SYNC_SEED' });
      await readState();
    })();
  },
  onRemoveUp: (mid) => {
    void (async () => {
      ups = ups.filter((entry) => entry.mid !== mid);
      await chrome.storage.local.set({ [KEYS.ups]: { entries: ups, updatedAt: Date.now(), error: '' } });
      panel.refresh();
    })();
  },
  onRefreshDev: () => {
    void refreshDev();
  },
  onClose: () => window.close(),
});

/** 向当前标签页的内容脚本要一份诊断快照（仅首页推荐流运行时才有） */
async function refreshDev(): Promise<void> {
  try {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    // 正常从侧边栏/弹窗打开时，活动标签就是 B 站；但 popup 自己作为标签打开（测试/调试）时，
    // 活动标签会是扩展页，兜底找一个 B 站标签页。
    const isBili = (t: chrome.tabs.Tab | undefined): boolean =>
      !!t && /^https?:\/\/([^/]+\.)?bilibili\.com\//.test(t.url ?? '');
    let tab = active;
    if (!isBili(tab)) {
      const [bili] = await chrome.tabs.query({ url: '*://*.bilibili.com/*' });
      tab = bili ?? active;
    }
    if (!tab?.id) return;
    const res = (await chrome.tabs.sendMessage(tab.id, { type: 'GET_DEV_STATE' })) as
      | { ok?: boolean; dev?: DevState | null }
      | undefined;
    if (!res?.ok) return;
    dev = res.dev ?? undefined;
    panel.refreshDev();
  } catch {
    /* 当前页不是 B 站页面，或内容脚本还没注入 */
  }
}

async function readState(): Promise<void> {
  const data = await chrome.storage.local.get({
    [KEYS.settings]: null,
    [KEYS.hot]: null,
    [KEYS.records]: [],
    [KEYS.stats]: { total: 0 },
    [KEYS.ups]: null,
  });
  settings = unwrapSettings(data[KEYS.settings], DEFAULT_SETTINGS).data;
  pool = (data[KEYS.hot] as HotPool | null) ?? null;
  records = (data[KEYS.records] as HitRecord[]) ?? [];
  total = (data[KEYS.stats] as Stats | undefined)?.total ?? 0;
  ups = ((data[KEYS.ups] as { entries?: UpEntry[] } | null)?.entries ?? []);
  panel.refresh();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes[KEYS.records]) records = (changes[KEYS.records].newValue as HitRecord[]) ?? records;
  if (changes[KEYS.hot]) pool = (changes[KEYS.hot].newValue as HotPool | null) ?? pool;
  if (changes[KEYS.stats]) total = (changes[KEYS.stats].newValue as Stats | undefined)?.total ?? total;
  if (changes[KEYS.ups]) ups = ((changes[KEYS.ups].newValue as { entries?: UpEntry[] } | null)?.entries ?? []);
  if (changes[KEYS.settings]) settings = unwrapSettings(changes[KEYS.settings].newValue, DEFAULT_SETTINGS).data;
  panel.refresh();
});

void readState();
void refreshDev();
window.setInterval(() => {
  if (!document.hidden) void refreshDev();
}, 2000);
