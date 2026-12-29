// ESA Pages 构建入口：从部署仓库根目录执行，编译 _工具/前端，并只替换 quiz/index.html 与 quiz/assets。
// 保留 quiz/config.js：该文件由本地 build_quiz.py --static 生成，包含科目注册表与线上 apiBase，不能随 Vite 输出被清空。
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

// 在当前部署仓库没有 quiz 目录时只允许首次复制；有旧目录时先校验 config.js，避免线上产物缺运行时配置。
function ensureTarget() {
  fs.mkdirSync(targetQuizDir, { recursive: true });
  const config = path.join(targetQuizDir, 'config.js');
  if (!fs.existsSync(config)) {
    throw new Error('缺少 quiz/config.js，请先用本地 发布.ps1 / build_quiz.py --static 生成并推送配置');
  }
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

// 只替换 Vite 产物（index.html / assets / audio）；config.js 与仓库根 index.html 不参与本次覆盖。
function publishBuild() {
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
}

function main() {
  fs.rmSync(path.join(repoRoot, '_esa-build'), { recursive: true, force: true });
  buildFrontend();
  ensureTarget();
  publishBuild();
  fs.rmSync(path.join(repoRoot, '_esa-build'), { recursive: true, force: true });
  console.log('ESA 静态产物已更新：quiz/index.html 与 quiz/assets/');
}

main();
