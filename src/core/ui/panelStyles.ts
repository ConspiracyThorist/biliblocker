/** 面板样式：纯字符串，单独维护，避免和渲染逻辑混在一个文件里 */
export const PANEL_CSS = `
.zbb-panel{
  --bg:#16171a; --panel:#1b1c20; --surface:#22242a; --surface2:#272a31;
  --line:#2c2f36; --line-soft:#24272d;
  --text:#e9eaee; --text2:#a4a9b4; --text3:#71767f;
  --pink:#fb7299; --pink-dim:rgba(251,114,153,.14); --pink-line:rgba(251,114,153,.38);
  --green:#4cc38a; --blue:#5aa9e6;
  background:var(--panel); color:var(--text);
  font:13px/1.55 -apple-system,"Segoe UI","Microsoft YaHei",system-ui,sans-serif;
  display:flex; flex-direction:column; height:100%; box-sizing:border-box;
  -webkit-font-smoothing:antialiased;
}
.zbb-panel *{box-sizing:border-box}
.zbb-head{display:flex;align-items:center;gap:9px;padding:13px 15px 10px}
.zbb-logo{width:22px;height:22px;border-radius:7px;background:linear-gradient(160deg,#fb7299,#d4517a);display:grid;place-items:center;flex:none}
.zbb-logo svg{width:13px;height:13px}
.zbb-name{font-size:13px;font-weight:600;letter-spacing:.2px}
.zbb-state{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--text3)}
.zbb-dot{width:5px;height:5px;border-radius:50%;background:var(--green);box-shadow:0 0 0 3px rgba(76,195,138,.12)}
.zbb-dot.off{background:var(--text3);box-shadow:none}
.zbb-spacer{flex:1}
.zbb-iconbtn{width:26px;height:26px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--text3);display:grid;place-items:center;cursor:pointer}
.zbb-iconbtn:hover{background:var(--surface);color:var(--text2)}
.zbb-seg{margin:0 15px 6px;padding:3px;background:#141518;border:1px solid var(--line-soft);border-radius:10px;display:grid;grid-template-columns:repeat(4,1fr);gap:2px}
.zbb-seg button{appearance:none;border:0;background:transparent;color:var(--text3);font:inherit;font-size:12px;padding:6px 0;border-radius:7px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:4px}
.zbb-seg button.on{background:var(--surface2);color:var(--text)}
.zbb-seg svg{width:12px;height:12px}
.zbb-body{flex:1;overflow:auto;padding:10px 15px 16px}
.zbb-body::-webkit-scrollbar{width:8px}
.zbb-body::-webkit-scrollbar-thumb{background:#2f323a;border-radius:8px}
.zbb-card{background:var(--surface);border:1px solid var(--line-soft);border-radius:12px;padding:12px 13px}
.zbb-card+.zbb-card{margin-top:9px}
.zbb-eyebrow{font-size:11px;color:var(--text3)}
.zbb-huge{font-variant-numeric:tabular-nums;font-size:29px;font-weight:650;line-height:1.15;margin:3px 0 2px}
.zbb-huge small{font-size:12px;font-weight:500;color:var(--text3);margin-left:5px}
.zbb-bar{height:6px;border-radius:6px;overflow:hidden;display:flex;gap:2px;margin:11px 0 8px;background:#2a2d34}
.zbb-bar i{display:block;height:100%}
.zbb-legend{display:flex;flex-wrap:wrap;gap:11px;font-size:11px;color:var(--text2)}
.zbb-legend span{display:flex;align-items:center;gap:5px}
.zbb-legend b{color:var(--text);font-weight:600;font-variant-numeric:tabular-nums}
.zbb-sw{width:7px;height:7px;border-radius:2px}
.zbb-sect{display:flex;align-items:center;gap:8px;margin:15px 2px 7px}
.zbb-sect h4{margin:0;font-size:12px;font-weight:600;color:var(--text2)}
.zbb-sect .more{margin-left:auto;font-size:11px;color:var(--text3);cursor:pointer}
.zbb-hit{display:flex;gap:9px;padding:9px 1px;border-bottom:1px solid var(--line-soft)}
.zbb-hit:last-child{border-bottom:0}
.zbb-hit .ico{width:22px;height:22px;border-radius:6px;background:var(--pink-dim);display:grid;place-items:center;flex:none;margin-top:1px}
.zbb-hit .ico svg{width:11px;height:11px;stroke:var(--pink);fill:none;stroke-width:2.4;stroke-linecap:round}
.zbb-hit .txt{min-width:0;flex:1}
.zbb-hit .t{font-size:12.5px;line-height:1.45;overflow:hidden;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;cursor:pointer}
.zbb-hit:hover .t{-webkit-line-clamp:4}
.zbb-hit .meta{display:flex;align-items:center;gap:6px;margin-top:3px;font-size:11px;color:var(--text3);min-width:0;flex-wrap:wrap}
.zbb-tag{font-size:10.5px;padding:1px 6px;border-radius:5px;background:#2a2d34;color:var(--text2);white-space:nowrap}
.zbb-tag.zh{background:var(--pink-dim);color:#ffa8bf}
.zbb-tag.rule{background:rgba(90,169,230,.14);color:#8cc6f0}
.zbb-tag.up{background:rgba(229,165,75,.14);color:#e9bd7d}
.zbb-allow{appearance:none;border:1px solid var(--line);background:transparent;color:var(--text3);font:inherit;font-size:11px;padding:3px 8px;border-radius:7px;cursor:pointer;white-space:nowrap;align-self:center}
.zbb-allow:hover{border-color:var(--pink-line);color:var(--pink)}
.zbb-quick{display:flex;gap:7px;align-items:flex-start}
.zbb-quick-kinds{display:flex;flex-wrap:wrap;gap:5px;margin:8px 0}
.zbb-kchip{background:#191b1f;border:1px solid var(--line);color:#a9aeb6;border-radius:999px;padding:3px 9px;font:inherit;font-size:11px;cursor:pointer}
.zbb-kchip.on{background:rgba(251,114,153,.16);border-color:var(--pink-line);color:#fb7299}
.zbb-quick-preview{margin-top:6px;font-size:11px;line-height:1.5;color:#8d929a;min-height:16px;white-space:pre-wrap}
.zbb-quick-preview b{color:#e6e8eb;font-weight:600}
.zbb-quick input{flex:1;min-width:0;background:#141518;border:1px solid var(--line);border-radius:9px;color:var(--text);padding:7px 10px;font:inherit;font-size:12px;outline:none}
.zbb-quick input:focus{border-color:var(--pink-line)}
.zbb-quick input::placeholder{color:#5f646d}
.zbb-quick textarea{flex:1;min-width:0;resize:none;overflow:hidden;line-height:1.5;background:#141518;border:1px solid var(--line);border-radius:9px;color:var(--text);font:inherit;font-size:12px;padding:7px 10px;outline:none}
.zbb-quick textarea:focus{border-color:var(--pink-line)}
.zbb-quick textarea::placeholder{color:#5f646d}
.zbb-btn{appearance:none;font:inherit;font-size:12px;padding:6px 11px;border-radius:8px;border:1px solid var(--line);background:var(--surface2);color:var(--text);cursor:pointer;white-space:nowrap}
.zbb-btn.pink{background:var(--pink);border-color:var(--pink);color:#2a0d15;font-weight:600}
.zbb-btn.ghost{background:transparent}
.zbb-btn.sm{padding:3px 9px;font-size:11.5px}
.zbb-hint{font-size:11px;color:var(--text3);margin:6px 2px 0;display:flex;align-items:center;gap:5px}
.zbb-q{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border-radius:50%;border:1px solid var(--line);color:var(--text3);font:600 10px/1 system-ui;font-style:normal;cursor:help;flex:0 0 auto}
.zbb-q:hover{border-color:var(--pink-line);color:#fb7299}
.zbb-group{border:1px solid var(--line-soft);border-radius:11px;background:var(--surface);margin-top:8px;overflow:hidden}
.zbb-ghead{display:flex;align-items:center;gap:8px;padding:9px 11px;cursor:pointer;user-select:none}
.zbb-ghead .gname{font-size:12.5px;font-weight:600}
.zbb-ghead .count{font-size:10.5px;color:var(--text3);background:#2a2d34;border-radius:5px;padding:1px 6px;font-variant-numeric:tabular-nums}
.zbb-ghead .chev{margin-left:auto;color:var(--text3);font-size:11px}
.zbb-gbody{padding:0 11px 10px;display:flex;flex-wrap:wrap;gap:6px}
.zbb-gbody.block{display:block}
.zbb-chip{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;padding:3px 7px 3px 9px;border-radius:7px;background:var(--surface2);border:1px solid var(--line);color:var(--text2)}
.zbb-chip i{color:#5c616a;font-style:normal;cursor:pointer;font-size:12px;line-height:1}
.zbb-chip i:hover{color:var(--pink)}
.zbb-empty{color:#5f646d;font-size:11.5px;padding:2px 0}
.zbb-row{display:flex;align-items:center;gap:10px;padding:9px 1px;border-bottom:1px solid var(--line-soft)}
.zbb-row:last-child{border-bottom:0}
.zbb-row .label{font-size:12.5px}
.zbb-row .label{display:flex;align-items:center;gap:4px}\n.zbb-row .desc{font-size:11px;color:var(--text3);margin-top:1px}
.zbb-tgl{width:34px;height:19px;border-radius:999px;background:#3a3e46;position:relative;flex:none;cursor:pointer;border:0;padding:0}
.zbb-tgl::after{content:"";position:absolute;top:2px;left:2px;width:15px;height:15px;border-radius:50%;background:#e9eaee;transition:transform .15s}
.zbb-tgl.on{background:var(--pink)}
.zbb-tgl.on::after{transform:translateX(15px);background:#fff}
.zbb-modes{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:8px}
.zbb-mode{border:1px solid var(--line);border-radius:9px;padding:7px 5px;text-align:center;cursor:pointer;background:#1e2025;color:var(--text)}
.zbb-mode.on{border-color:var(--pink-line);background:var(--pink-dim)}
.zbb-mode b{display:block;font-size:12px}
.zbb-mode span{display:block;font-size:10.5px;color:var(--text3);margin-top:1px;font-variant-numeric:tabular-nums}
.zbb-foot{padding:8px 15px;border-top:1px solid var(--line-soft);display:flex;align-items:center;gap:8px;font-size:11px;color:var(--text3)}
.zbb-num{font-variant-numeric:tabular-nums}
.zbb-hidden{display:none!important}
`;
