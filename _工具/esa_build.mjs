// ESA Pages 构建入口：从部署仓库根目录执行，编译 _工具/前端，并安全更新 quiz/ 静态产物。
// 运行时配置 quiz/config.js 直接由 _工具/ui_config.json 生成，只含 apiBase 与 uiConfig；
// 科目目录由前端启动时从 GET /api/cloud/subjects 动态拉取（单一真源，不依赖本地构建或 questions.json）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const frontendDir = path.join(repoRoot, '_工具', '前端');
const tempQuizDir = path.join(repoRoot, '_esa-build', 'quiz');
const targetQuizDir = path.join(repoRoot, 'quiz');
const uiConfigPath = path.join(scriptDir, 'ui_config.json');
const DEFAULT_API_BASE = 'https://api.774822.xyz/api/cloud';

function loadUiConfig() {
  if (!fs.existsSync(uiConfigPath)) return {};
  try {
    const raw = fs.readFileSync(uiConfigPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    console.warn('[esa_build] 读取 ui_config.json 失败，回退空配置：' + (err && err.message ? err.message : err));
    return {};
  }
}

function writeRuntimeConfig() {
  const apiBase = String(process.env.QUIZ_API_BASE || DEFAULT_API_BASE).trim() || DEFAULT_API_BASE;
  const cfg = {
    apiBase,
    uiConfig: loadUiConfig(),
  };
  const body = '// 由 _工具/esa_build.mjs 生成；科目目录启动时从 GET /api/cloud/subjects 动态拉取。\n'
    + 'window.__QUIZ_CONFIG__ = ' + JSON.stringify(cfg, null, 2) + ';\n';
  fs.writeFileSync(path.join(targetQuizDir, 'config.js'), body, 'utf8');
}

// 直接用当前 Node 执行项目本地 Vite 可执行文件，避免 npm.cmd 在 Windows 上的 shell 兼容问题。
function buildFrontend() {
  const viteBin = path.join(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js');
  const outArg = path.relative(frontendDir, tempQuizDir);
  if (!fs.existsSync(viteBin)) throw new Error('缺少 ' + viteBin + '，请先执行 npm ci --prefix _工具/前端');
  const result = spawnSync(process.execPath, [viteBin, 'build', '--outDir', outArg, '--emptyOutDir'], {
    cwd: frontendDir,
    env: process.env,
    stdio: 'inherit',
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('npm run build 失败，exit=' + result.status);
}

// 更新 Vite 产物（index.html / assets / audio / favicon.svg）并写入精简的 runtime config.js。
function publishBuild() {
  fs.mkdirSync(targetQuizDir, { recursive: true });
  const sourceIndex = path.join(tempQuizDir, 'index.html');
  const sourceAssets = path.join(tempQuizDir, 'assets');
  const sourceAudio = path.join(tempQuizDir, 'audio');
  if (!fs.existsSync(sourceIndex) || !fs.existsSync(sourceAssets)) {
    throw new Error('Vue 构建产物缺少 index.html 或 assets/，拒绝覆盖线上 quiz 目录');
  }
  fs.rmSync(path.join(targetQuizDir, 'assets'), { recursive: true, force: true });
  fs.copyFileSync(sourceIndex, path.join(targetQuizDir, 'index.html'));
  fs.cpSync(sourceAssets, path.join(targetQuizDir, 'assets'), { recursive: true });
  const targetAudio = path.join(targetQuizDir, 'audio');
  fs.rmSync(targetAudio, { recursive: true, force: true });
  if (fs.existsSync(sourceAudio)) {
    fs.cpSync(sourceAudio, targetAudio, { recursive: true });
  }
  const sourceFavicon = path.join(tempQuizDir, 'favicon.svg');
  if (fs.existsSync(sourceFavicon)) {
    fs.copyFileSync(sourceFavicon, path.join(targetQuizDir, 'favicon.svg'));
  }
  writeRuntimeConfig();
}

function main() {
  fs.rmSync(path.join(repoRoot, '_esa-build'), { recursive: true, force: true });
  buildFrontend();
  publishBuild();
  fs.rmSync(path.join(repoRoot, '_esa-build'), { recursive: true, force: true });
  console.log('ESA 静态产物已更新：quiz/index.html、quiz/assets/ 与 quiz/config.js');
}

main();
