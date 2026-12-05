/**
 * 作用域判定：视频屏蔽只在首页推荐流生效。
 *
 * 背景：首页之外的页面（搜索、空间、热门、视频页相关推荐）也会渲染卡片，
 * 但它们的加载路径、卡片结构都不一样，无条件跑扫描会白白增加这些页面的开销。
 * 这里把「哪些页面允许跑视频屏蔽」收成一个判断，后续加开关时只改这一处。
 */

const BILI_HOSTS = new Set(['www.bilibili.com', 'bilibili.com']);

function toUrl(input?: Location | URL | string): URL | null {
  try {
    if (!input) return null;
    if (typeof input === 'string') return new URL(input, 'https://www.bilibili.com/');
    if (input instanceof URL) return input;
    return new URL(input.href);
  } catch {
    return null;
  }
}

/** 是不是首页推荐流（只有这里做网络层剪枝 + DOM 扫描） */
export function isFeedPage(input?: Location | URL | string): boolean {
  const url = toUrl(input);
  if (!url) return false;
  if (!BILI_HOSTS.has(url.hostname.toLowerCase())) return false;
  const path = url.pathname.replace(/\/+$/, '');
  return path === '' || path === '/index.html';
}

/** 是不是视频播放页（评论区过滤只在这里有意义） */
export function isVideoPage(input?: Location | URL | string): boolean {
  const url = toUrl(input);
  if (!url) return false;
  if (!url.hostname.toLowerCase().endsWith('bilibili.com')) return false;
  return url.pathname.startsWith('/video/') || url.pathname.startsWith('/bangumi/play/');
}
