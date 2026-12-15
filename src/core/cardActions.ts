/**
 * 首页卡片上的「悬浮操作」。
 *
 * 以前把「屏蔽此 UP」按钮塞进卡片封面里，问题有两个（都是真实反馈）：
 *  1. B 站会重渲染卡片，我们塞的按钮跟着被删掉，鼠标移上去反而消失；
 *  2. 鼠标停在封面上会触发 B 站自己的「悬停播放预览」。
 *
 * 现在改成整个页面只有一个浮层：由它自己监听指针位置，定位到当前卡片上方。
 * 浮层不属于卡片，B 站重渲染不会波及；它盖在封面上，B 站收不到 hover，也就不会起预览。
 *
 * 同一个浮层里还放「标签」：卡片的标签要走接口查，按 bvid 缓存，点一下就能加进屏蔽词。
 */
import type { UpOwner } from './dom';

export interface CardActionsOptions {
  doc?: Document;
  /** 读当前设置；两个开关各自控制「卡片按钮」与「标签浮层」 */
  settings: () => { showCardActions: boolean; showCardTags: boolean };
  cardSelector: string;
  ownerOf: (card: Element) => UpOwner | null | undefined;
  /** 从卡片里取 bvid，取不到就返回空串（标签查询就没有） */
  bvidOf: (card: Element) => string;
  onBlockUp: (owner: UpOwner) => void;
  /** 只屏蔽当前这个视频（写入 BV 规则） */
  onBlockVideo?: (bvid: string) => void;
  onAddTag: (word: string) => void;
  fetchTags: (bvid: string) => Promise<string[]>;
  /** 悬停多久才弹出来，默认 120ms；太快会误触 */
  delay?: number;
}

export interface CardActionsHandle {
  /** 设置变更后调用：已隐藏的浮层要按新开关重新判定 */
  refresh: () => void;
  stop: () => void;
}

const STYLE_ID = 'zbb-hover-style';
const HOST_ID = 'zbb-hover';

const CSS = `
#${HOST_ID}{
  position:fixed;z-index:2147483000;display:none;
  min-width:180px;max-width:300px;padding:8px;
  border:1px solid rgba(255,255,255,.12);border-radius:10px;
  background:rgba(24,26,31,.96);color:#e8eaee;
  box-shadow:0 10px 28px rgba(0,0,0,.45);backdrop-filter:blur(8px);
  font:12px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;
  /* 浮层本身不吃指针：否则它盖住下一张卡时，指针落在浮层上，后一张卡收不到 hover */
  pointer-events:none;
}
#${HOST_ID} button, #${HOST_ID} .tag{pointer-events:auto;}
#${HOST_ID} .row{display:flex;gap:6px;align-items:center}
#${HOST_ID} button{
  border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#e8eaee;
  border-radius:8px;padding:4px 9px;font:inherit;cursor:pointer;
}
#${HOST_ID} button:hover{border-color:#fb7299;color:#fb7299}
#${HOST_ID} button.primary{background:rgba(251,114,153,.16);border-color:rgba(251,114,153,.5);color:#fb7299}
#${HOST_ID} .up{font-size:11px;color:#9aa0a8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
#${HOST_ID} .tags{display:flex;flex-wrap:wrap;gap:5px;margin-top:7px}
#${HOST_ID} .tag{font-size:11px;padding:2px 7px;border-radius:999px;border:1px solid rgba(255,255,255,.14);cursor:pointer;color:#c9ced6}
#${HOST_ID} .tag:hover{border-color:#fb7299;color:#fb7299}
#${HOST_ID} .tip{font-size:11px;color:#8b9099;margin-top:6px}
`;

export function installCardActions(opts: CardActionsOptions): CardActionsHandle {
  const doc = opts.doc ?? document;
  const delay = opts.delay ?? 90;

  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (doc.head ?? doc.documentElement).appendChild(style);
  }

  const host = doc.createElement('div');
  host.id = HOST_ID;
  doc.documentElement.appendChild(host);

  const cache = new Map<string, string[]>();
  let current: Element | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const hide = (): void => {
    if (timer) clearTimeout(timer);
    host.style.display = 'none';
    current = null;
  };

  /**
   * 只收起、不忘记当前卡片。
   *
   * 指针在卡片内滑到右半边时用这个：浮层收起来让位给 B 站原生交互，
   * 但「当前卡片」还记着，滑回左边能立刻再弹出来。
   */
  const collapse = (): void => {
    if (timer) clearTimeout(timer);
    host.style.display = 'none';
  };

  const place = (card: Element): void => {
    const rect = card.getBoundingClientRect();
    const width = host.offsetWidth || 220;
    const height = host.offsetHeight || 60;
    const left = Math.min(Math.max(8, rect.left + 8), Math.max(8, (host.ownerDocument?.defaultView?.innerWidth ?? 1280) - width - 8));
    const top =
      rect.top + height + 16 > (host.ownerDocument?.defaultView?.innerHeight ?? 800) ? Math.max(8, rect.top - height - 8) : rect.top + 8;
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
  };

  const draw = (card: Element): void => {
    const st = opts.settings();
    const owner = st.showCardActions ? opts.ownerOf(card) : undefined;
    const actionBvid = st.showCardActions ? opts.bvidOf(card) : '';
    const tagBvid = st.showCardTags ? opts.bvidOf(card) : '';
    if (!owner && !actionBvid && !tagBvid) {
      host.style.display = 'none';
      return;
    }

    host.innerHTML = '';

    if (owner) {
      const row = doc.createElement('div');
      row.className = 'row';
      const name = doc.createElement('span');
      name.className = 'up';
      name.textContent = owner.name || String(owner.mid);
      name.title = name.textContent;
      const block = doc.createElement('button');
      block.className = 'primary';
      block.textContent = '屏蔽此 UP';
      block.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        opts.onBlockUp(owner);
        hide();
      });
      row.append(name, block);
      host.append(row);
    }

    if (actionBvid && opts.onBlockVideo) {
      const row = doc.createElement('div');
      row.className = 'row';
      if (!owner) {
        const name = doc.createElement('span');
        name.className = 'up';
        name.textContent = actionBvid;
        row.append(name);
      }
      const blockVideo = doc.createElement('button');
      blockVideo.textContent = '不看这个';
      blockVideo.title = '不再显示这个视频（按 BV 号屏蔽，可在「规则 → BV 号」移除）';
      blockVideo.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        opts.onBlockVideo?.(actionBvid);
        hide();
      });
      row.append(blockVideo);
      host.append(row);
    }

    if (tagBvid) {
      const tags = doc.createElement('div');
      tags.className = 'tags';
      const tip = doc.createElement('div');
      tip.className = 'tip';
      tip.textContent = '加载标签…';
      host.append(tags, tip);

      const render = (words: string[]): void => {
        tip.remove();
        if (!words.length) {
          tip.textContent = '这个视频没有标签';
          host.append(tip);
          return;
        }
        // 展示只放前 12 个，判定用的是完整列表
        for (const word of words.slice(0, 12)) {
          const chip = doc.createElement('span');
          chip.className = 'tag';
          chip.textContent = word;
          chip.title = `把「${word}」加进屏蔽词`;
          chip.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            opts.onAddTag(word);
            chip.remove();
          });
          tags.append(chip);
        }
      };

      const hit = cache.get(tagBvid);
      if (hit) render(hit);
      else {
        opts
          .fetchTags(tagBvid)
          .then((words) => {
            cache.set(tagBvid, words);
            if (current === card) render(words);
          })
          .catch(() => {
            if (current === card) {
              tip.textContent = '标签加载失败';
            }
          });
      }
    }

    host.style.display = 'block';
    place(card);
  };

  /**
   * 只在卡片**左半边**触发。
   *
   * 右半边留给 B 站自己：右上角是「稍后再看」，指针停在封面上还会起悬停预览。
   * 浮层只占左半区，右边这些原生功能就不会被挡。
   */
  const inLeftHalf = (card: Element, event: Event): boolean => {
    const x = (event as MouseEvent).clientX;
    if (typeof x !== 'number' || Number.isNaN(x)) return true; // 拿不到坐标时按老行为放行
    const rect = card.getBoundingClientRect();
    if (!rect.width) return true;
    return x < rect.left + rect.width / 2;
  };

  /** 指针是否落在浮层矩形里（浮层不吃指针，所以只能按坐标判断） */
  const insidePopover = (event: Event): boolean => {
    if (host.style.display === 'none') return false;
    const ev = event as MouseEvent;
    const x = ev.clientX;
    const y = ev.clientY;
    if (typeof x !== 'number' || typeof y !== 'number' || Number.isNaN(x)) return false;
    const rect = host.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  };

  const onOver = (event: Event): void => {
    if (stopped || insidePopover(event)) return;
    if (stopped) return;
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    // 指针在浮层自己身上时不要重算
    if (target.closest(`#${HOST_ID}`)) return;
    const card = target.closest(opts.cardSelector) as Element | null;
    // 开关全关时先收起（哪怕指针还在原来那张卡上）
    const st = opts.settings();
    if (!st.showCardActions && !st.showCardTags) {
      hide();
      return;
    }
    if (!card) return;
    // 右半边：收起并让位给 B 站的原生交互
    if (!inLeftHalf(card, event)) {
      if (card === current) collapse();
      return;
    }
    if (card === current) return;
    if (timer) clearTimeout(timer);
    // 浮层已经展开时，换卡直接换内容 —— 不再「收起 → 等延迟 → 弹出」，
    // 那样快速扫过一排卡片会一顿一顿的。
    if (host.style.display !== 'none') {
      current = card;
      draw(card);
      return;
    }
    current = card;
    timer = setTimeout(() => {
      if (current === card) draw(card);
    }, delay);
  };

  /**
   * 指针在卡片内移动时的判定。
   *
   * 两个坑：
   *  1. 浮层可能比卡片右半边还宽，指针移到浮层上时不能按「右半边」收起，
   *     否则右侧那些标签永远点不到；
   *  2. 从左边滑到右边收起后，再滑回左边要能重新出来（mouseover 只在跨元素时触发）。
   */
  const onMove = (event: Event): void => {
    if (stopped || !current) return;
    // 在浮层矩形内（点标签的过程中）一律保持显示
    if (insidePopover(event)) return;
    const target = event.target as Element | null;
    if (target && typeof target.closest === 'function' && target.closest(`#${HOST_ID}`)) return;
    const card = current;
    if (!inLeftHalf(card, event)) {
      collapse();
      return;
    }
    if (host.style.display !== 'block') {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (current === card) draw(card);
      }, 0);
    }
  };

  const onOut = (event: Event): void => {
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;
    if (!target.closest(opts.cardSelector)) return;
    const to = (event as MouseEvent).relatedTarget as Element | null;
    // 移到浮层上：保持显示，否则按钮点不到
    if (to && typeof to.closest === 'function' && to.closest(`#${HOST_ID}`)) return;
    if (to && typeof to.closest === 'function' && to.closest(opts.cardSelector) === current) return;
    hide();
  };

  const onScroll = (): void => hide();

  doc.addEventListener?.('mouseover', onOver, true);
  doc.addEventListener?.('mousemove', onMove, true);
  doc.addEventListener?.('mouseout', onOut, true);
  doc.defaultView?.addEventListener?.('scroll', onScroll, { passive: true });

  return {
    refresh: () => {
      if (current) draw(current);
    },
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      doc.removeEventListener?.('mouseover', onOver, true);
      doc.removeEventListener?.('mouseout', onOut, true);
      doc.defaultView?.removeEventListener?.('scroll', onScroll);
      host.remove();
      doc.getElementById(STYLE_ID)?.remove();
    },
  };
}

/** 从卡片链接里抠 bvid；抠不到返回空串 */
export function bvidFromCard(card: Element): string {
  const href = card.querySelector('a[href*="/video/"]')?.getAttribute('href') ?? '';
  return (href.match(/\/video\/(BV[0-9A-Za-z]+)/) ?? [])[1] ?? '';
}
