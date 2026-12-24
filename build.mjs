import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, 'dist');

const VERSION = '0.11.1';

const banner = `// ==UserScript==
// @name         BiliBlocker — B站推荐流屏蔽器
// @name:en      BiliBlocker — Bilibili Feed Blocker
// @namespace    biliblocker
// @version      ${VERSION}
// @description  拦截搬运知乎热榜的 B 站视频（渲染前删除，无留白），并按关键词/UP/分区/数值规则过滤推荐流与评论区
// @description:en Block Bilibili feed videos that copy Zhihu hot-list questions, plus rule-based filtering of feeds and comments
// @author       ConspiracyThorist
// @homepageURL  https://github.com/ConspiracyThorist/biliblocker
// @supportURL   https://github.com/ConspiracyThorist/biliblocker/issues
// @icon         https://fastly.jsdelivr.net/gh/ConspiracyThorist/zhihu-bili-blocker@main/assets/icons/icon128.png
// @match        *://*.bilibili.com/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      api.zhihu.com
// @connect      www.zhihu.com
// @connect      gh-proxy.com
// @connect      fastly.jsdelivr.net
// @connect      raw.githubusercontent.com
// @license      MIT
// @noframes
// ==/UserScript==
`;

/**
 * 直接用 esbuild 的 CLI 二进制，而不是 require('esbuild')。
 * JS API 走子进程管道，在限制 spawn/pipe 的沙箱或 CI 容器里会 EPERM；
 * CLI 走继承 stdio，哪儿都能跑。
 */
function esbuildBinary() {
  const candidates = [
    join(root, 'node_modules', '@esbuild', 'win32-x64', 'esbuild.exe'),
    join(root, 'node_modules', '@esbuild', 'win32-arm64', 'esbuild.exe'),
    join(root, 'node_modules', '@esbuild', 'darwin-arm64', 'bin', 'esbuild'),
    join(root, 'node_modules', '@esbuild', 'linux-x64', 'bin', 'esbuild'),
  ];
  const bin = candidates.find((p) => existsSync(p));
  if (!bin) throw new Error('找不到 esbuild 二进制，请先 npm install');
  return bin;
}

function bundle(entry, outfile, extra = [], minify = true) {
  execFileSync(
    esbuildBinary(),
    [
      entry,
      '--bundle',
      '--format=iife',
      '--target=chrome111',
      '--legal-comments=none',
      '--charset=utf8',
      // 压缩：document_start 注入的脚本越小，解析与执行越早结束（体积约减一半）。
      // 但脚本市场（Greasy Fork）要求源码可读，所以额外打一份不压缩的给发布用。
      ...(minify ? ['--minify'] : []),
      '--log-level=warning',
      `--outfile=${outfile}`,
      ...extra,
    ],
    { stdio: 'inherit' },
  );
}

function kb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

async function main() {
  // 当前阶段只维护油猴版：Chrome 扩展壳（src/extension）暂时冻结，
  // 不构建扩展目录，也不打 BiliBlocker.zip。
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });

  bundle(join(root, 'src/userscript/main.ts'), join(dist, 'BiliBlocker.user.js'), [
    `--banner:js=${banner}`,
  ]);
  // 给脚本市场（Greasy Fork）的版本：不压缩，源码可读
  bundle(
    join(root, 'src/userscript/main.ts'),
    join(dist, 'BiliBlocker.greasyfork.user.js'),
    [`--banner:js=${banner}`],
    false,
  );

  // dist/ 不入库，仓库根目录保留可直接取用的两份油猴脚本，构建时一起同步
  await cp(join(dist, 'BiliBlocker.user.js'), join(root, 'BiliBlocker.user.js'));
  await cp(
    join(dist, 'BiliBlocker.greasyfork.user.js'),
    join(root, 'BiliBlocker.greasyfork.user.js'),
  );

  const userJs = await stat(join(dist, 'BiliBlocker.user.js'));
  const gfJs = await stat(join(dist, 'BiliBlocker.greasyfork.user.js'));

  console.log('构建完成');
  console.log(`  油猴脚本    dist/BiliBlocker.user.js  ${kb(userJs.size)}（压缩，直接安装）`);
  console.log(`  脚本市场版  dist/BiliBlocker.greasyfork.user.js  ${kb(gfJs.size)}（未压缩，源码可读）`);
  console.log('  已同步根目录 BiliBlocker.user.js 与 BiliBlocker.greasyfork.user.js');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
