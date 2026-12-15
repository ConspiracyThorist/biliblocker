/**
 * 导入 biliHoyoFairy 导出的规则文件。
 *
 * 两个插件的规则字段几乎同名，但语义有差别：
 *  - 它的 block.tags 现在可以落到本产品的「标签」规则；dualTags / upBio 仍依赖额外联网维度 → 记为「跳过」
 *  - 它的 allow.upNames 在白名单里按 UP 名匹配，本产品用「up: 前缀关键词」表达 → 转写
 *  - hideHotSearch 同理，不在范围里 → 跳过
 * 只填它给了的字段，没给的保持当前值，避免导入把已有配置清空。
 *
 * 也接受本产品自己导出的格式（app=BiliBlocker，config={ rules, comments }），
 * 这样导出后再导入能原样恢复。
 */
import type { Settings } from '../types';
import type { RuleSet } from './rules';
import type { CommentRules } from '../comments';

interface HoyoConfig {
  fuzzyMatch?: boolean;
  hideAd?: boolean;
  hideLiveCard?: boolean;
  block?: Partial<{
    keywords: string[];
    partitions: string[];
    upNames: string[];
    uids: string[];
    bvids: string[];
    minDuration: number;
    maxDuration: number;
    minViews: number;
    maxViews: number;
    minLikes: number;
    maxLikes: number;
    spamLikeRatio: number;
    spamMinViews: number;
    tags: string[];
    dualTags: string[];
    upBio: string[];
  }>;
  allow?: Partial<{ keywords: string[]; upNames: string[]; uids: string[] }>;
  comment?: Partial<{
    enabled: boolean;
    keywords: string[];
    userNames: string[];
    userNameKeywords: string[];
    minLevel: number;
    hideNoFace: boolean;
    hideEmojiOnly: boolean;
    hideCallOnly: boolean;
    hideAd: boolean;
    hideCallBot: boolean;
    hideBot: boolean;
    allowUp: boolean;
    allowPin: boolean;
    allowMe: boolean;
  }>;
}

interface OwnConfig {
  rules?: Partial<RuleSet>;
  comments?: Partial<CommentRules>;
}

export interface ImportResult {
  ok: boolean;
  /** 错误信息（ok=false 时） */
  error?: string;
  patch?: Partial<Settings>;
  /** 成功导入的条目数（关键词/UP/UID/BV/分区） */
  imported: number;
  /** 无法导入的字段说明 */
  skipped: string[];
  source?: string;
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
}

function numOrZero(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function boolOr(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

/** 读本产品自己导出的配置：字段名与内部类型一致，只做形状校验与兜底 */
function parseOwn(config: OwnConfig): ImportResult {
  const rawRules = config.rules;
  const rawComments = config.comments;
  if (!rawRules && !rawComments) {
    return { ok: false, error: '文件里没有可导入的规则', imported: 0, skipped: [] };
  }
  if (rawRules !== undefined && (typeof rawRules !== 'object' || rawRules === null || Array.isArray(rawRules))) {
    return { ok: false, error: 'rules 字段格式不正确', imported: 0, skipped: [] };
  }
  if (
    rawComments !== undefined &&
    (typeof rawComments !== 'object' || rawComments === null || Array.isArray(rawComments))
  ) {
    return { ok: false, error: 'comments 字段格式不正确', imported: 0, skipped: [] };
  }

  const patch: Partial<Settings> = {};
  let imported = 0;

  if (rawRules) {
    const b = (rawRules.block ?? {}) as Partial<RuleSet['block']>;
    const rules: Partial<RuleSet> = {
      keywords: strList(rawRules.keywords),
      allowKeywords: strList(rawRules.allowKeywords),
      upNames: strList(rawRules.upNames),
      uids: strList(rawRules.uids),
      bvids: strList(rawRules.bvids),
      tags: strList(rawRules.tags),
      partitions: strList(rawRules.partitions),
      allowUids: strList(rawRules.allowUids),
      badgeKinds: strList(rawRules.badgeKinds),
      block: {
        minViews: numOrZero(b.minViews),
        maxViews: numOrZero(b.maxViews),
        minLikes: numOrZero(b.minLikes),
        maxLikes: numOrZero(b.maxLikes),
        spamLikeRatio: numOrZero(b.spamLikeRatio),
        spamMinViews: numOrZero(b.spamMinViews) || 10,
        minDuration: numOrZero(b.minDuration),
        maxDuration: numOrZero(b.maxDuration),
      },
      hideAd: boolOr(rawRules.hideAd, false),
      hideLive: boolOr(rawRules.hideLive, false),
      fuzzyMatch: rawRules.fuzzyMatch !== false,
    };
    patch.rules = rules as RuleSet;
    imported +=
      rules.keywords!.length +
      rules.allowKeywords!.length +
      rules.upNames!.length +
      rules.uids!.length +
      rules.bvids!.length +
      rules.tags!.length +
      rules.partitions!.length +
      rules.allowUids!.length +
      rules.badgeKinds!.length;
  }

  if (rawComments) {
    const cmt = rawComments;
    const comments: CommentRules = {
      enabled: boolOr(cmt.enabled, false),
      keywords: strList(cmt.keywords),
      userKeywords: strList(cmt.userKeywords),
      users: strList(cmt.users),
      minLevel: numOrZero(cmt.minLevel),
      hideNoFace: boolOr(cmt.hideNoFace, false),
      hideBot: boolOr(cmt.hideBot, false),
      hideCallBot: boolOr(cmt.hideCallBot, false),
      hideAd: boolOr(cmt.hideAd, false),
      hideCallOnly: boolOr(cmt.hideCallOnly, false),
      hideEmojiOnly: boolOr(cmt.hideEmojiOnly, false),
      allowUp: boolOr(cmt.allowUp, true),
      allowPin: boolOr(cmt.allowPin, true),
      allowMe: boolOr(cmt.allowMe, true),
    };
    patch.comments = comments;
    imported += comments.keywords.length + comments.userKeywords.length + comments.users.length;
  }

  return { ok: true, patch, imported, skipped: [], source: 'BiliBlocker' };
}

export function parseImport(raw: string): ImportResult {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: '不是合法的 JSON 文件', imported: 0, skipped: [] };
  }
  const root = json as { app?: string; version?: string; config?: HoyoConfig & OwnConfig };
  if (!root || typeof root !== 'object' || !root.config) {
    return { ok: false, error: '文件里没有 config 字段，可能不是规则导出文件', imported: 0, skipped: [] };
  }
  if (root.app === 'BiliBlocker') return parseOwn(root.config);
  if (root.app && root.app !== 'biliHoyoFairy') {
    return { ok: false, error: `不认识的来源：${root.app}`, imported: 0, skipped: [] };
  }

  const cfg = root.config;
  const block = cfg.block ?? {};
  const allow = cfg.allow ?? {};
  const cmt = cfg.comment ?? {};
  const skipped: string[] = [];

  const keywords = strList(block.keywords);
  const partitions = strList(block.partitions);
  const upNames = strList(block.upNames);
  const uids = strList(block.uids);
  const bvids = strList(block.bvids);
  const tags = strList(block.tags);

  // 白名单 UP 名转成 up: 前缀关键词（本产品的白名单支持作用域前缀）
  const allowUpAsKw = strList(allow.upNames).map((n) => `up:${n}`);
  const allowKeywords = [...strList(allow.keywords), ...allowUpAsKw];
  const allowUids = strList(allow.uids);

  const rules: Partial<RuleSet> = {
    keywords,
    partitions,
    upNames,
    uids,
    bvids,
    tags,
    allowKeywords,
    allowUids,
    block: {
      minViews: Number(block.minViews ?? 0) || 0,
      maxViews: Number(block.maxViews ?? 0) || 0,
      minLikes: Number(block.minLikes ?? 0) || 0,
      maxLikes: Number(block.maxLikes ?? 0) || 0,
      spamLikeRatio: Number(block.spamLikeRatio ?? 0) || 0,
      spamMinViews: Number(block.spamMinViews ?? 10) || 10,
      minDuration: Number(block.minDuration ?? 0) || 0,
      maxDuration: Number(block.maxDuration ?? 0) || 0,
    },
    hideAd: cfg.hideAd ?? false,
    hideLive: cfg.hideLiveCard ?? false,
    fuzzyMatch: cfg.fuzzyMatch !== false,
  };

  const comments: Partial<CommentRules> = {
    enabled: cmt.enabled ?? false,
    keywords: strList(cmt.keywords),
    users: strList(cmt.userNames),
    userKeywords: strList(cmt.userNameKeywords),
    minLevel: Number(cmt.minLevel ?? 0) || 0,
    hideNoFace: !!cmt.hideNoFace,
    hideEmojiOnly: !!cmt.hideEmojiOnly,
    hideCallOnly: !!cmt.hideCallOnly,
    hideAd: !!cmt.hideAd,
    hideCallBot: !!cmt.hideCallBot,
    hideBot: !!cmt.hideBot,
    allowUp: cmt.allowUp !== false,
    allowPin: cmt.allowPin !== false,
    allowMe: cmt.allowMe !== false,
  };

  if (strList(block.dualTags).length) skipped.push('组合标签（需要额外联网维度，本产品未实现）');
  if (strList(block.upBio).length) skipped.push('UP 简介关键词（同上）');

  const imported =
    keywords.length + partitions.length + upNames.length + uids.length + bvids.length +
    tags.length +
    allowKeywords.length + allowUids.length +
    comments.keywords!.length + comments.users!.length + comments.userKeywords!.length;

  return { ok: true, patch: { rules, comments } as Partial<Settings>, imported, skipped, source: root.app };
}

/** 导出成我们自己的格式：给用户备份/换设备用 */
export function buildExport(settings: Settings): string {
  return JSON.stringify(
    { app: 'BiliBlocker', version: 1, exportedAt: new Date().toISOString(), config: { rules: settings.rules, comments: settings.comments } },
    null,
    2,
  );
}
