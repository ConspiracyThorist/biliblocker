/**
 * 运行日志：排查「这条为什么没被拦住」用。
 *
 * 设计原则：
 *  - 默认关闭，不写控制台、不影响性能（只多一次布尔判断）
 *  - 开启后保留最近 N 条环形缓冲，可在面板导出 JSON
 *  - 内容脚本可以接一个 sink，把日志落到 storage，刷新后还能回看
 *  - 记录点集中在决策链上：规则就绪、标签拉取、标签判定、卡片隐藏、**未命中原因**
 *  - 不记录账号信息，只有 bvid / 标题 / 规则名这类排查必需字段
 */

export interface LogEntry {
  /** 毫秒时间戳 */
  at: number;
  /** 归类：pool / rule / tag / hide / scan / import */
  tag: string;
  /** 一句话说明 */
  msg: string;
  /** 可选上下文（会被 JSON 序列化） */
  data?: unknown;
}

const MAX_ENTRIES = 2000;

let enabled = false;
let buffer: LogEntry[] = [];

/** 可选的持久化出口：内容脚本可以把它接到 storage，方便刷新后回看 */
let sink: ((entries: LogEntry[]) => void) | null = null;

export function setLogSink(fn: ((entries: LogEntry[]) => void) | null): void {
  sink = fn;
}

export function setLogEnabled(value: boolean): void {
  enabled = !!value;
  if (!enabled) buffer = [];
}

export function isLogEnabled(): boolean {
  return enabled;
}

/** 记一条日志；未开启时是完全空操作（只有一个布尔判断） */
export function zlog(tag: string, msg: string, data?: unknown): void {
  if (!enabled) return;
  const entry: LogEntry = { at: Date.now(), tag, msg, data };
  buffer.push(entry);
  if (buffer.length > MAX_ENTRIES) buffer = buffer.slice(-MAX_ENTRIES);
  try {
    sink?.(buffer);
  } catch {
    /* 持久化失败不影响日志本身 */
  }
  try {
    // 控制台也留一份，方便直接看
    console.debug('[zbb]', tag, msg, data ?? '');
  } catch {
    /* 控制台不可用时忽略 */
  }
}

export function getLogs(): LogEntry[] {
  return buffer.slice();
}

export function clearLogs(): void {
  buffer = [];
}

/** 导出为可下载的 JSON 文本 */
export function dumpLogs(meta: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      app: 'BiliBlocker',
      kind: 'log',
      exportedAt: new Date().toISOString(),
      ...meta,
      entries: buffer,
    },
    null,
    2,
  );
}
