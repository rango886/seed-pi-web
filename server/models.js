// 使用本机 Pi 的公开 SDK，不启动 Pi 子进程，不写会话文件，不联网刷新模型目录。
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { agentDir } from './sessions.js';

const PACKAGE = '@earendil-works/pi-coding-agent';

async function findPackage() {
  const roots = [];
  // 官方安装器使用 current-version 指向当前版本，不绑定某个版本号。
  for (const root of new Set([process.env.PI_MANAGED_INSTALL_ROOT, path.join(os.homedir(), '.pi', 'agent', 'install')].filter(Boolean))) {
    try {
      const version = (await fs.readFile(path.join(root, 'current-version'), 'utf8')).trim();
      if (/^[0-9A-Za-z_+-][0-9A-Za-z._+-]*$/.test(version)) roots.push(path.join(root, 'releases', version, 'node_modules', PACKAGE));
    } catch {}
  }
  const require = createRequire(import.meta.url);
  for (const dir of require.resolve.paths(PACKAGE) || []) roots.push(path.join(dir, PACKAGE));
  // npm 全局安装的 pi（Unix 的 bin 通常是指向包内 CLI 的符号链接）。
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    roots.push(path.join(dir, 'node_modules', PACKAGE), path.resolve(dir, '../lib/node_modules', PACKAGE));
    try {
      const real = await fs.realpath(path.join(dir, process.platform === 'win32' ? 'pi.cmd' : 'pi'));
      roots.push(path.resolve(path.dirname(real), '..'));
    } catch {}
  }
  for (const root of roots) {
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
      if (pkg.name === PACKAGE) return root;
    } catch {}
  }
  throw new Error('找不到已安装的 pi 模型模块，请安装 @earendil-works/pi-coding-agent');
}

// Pi 通常安装在 Web 项目之外，且包仅提供 ESM 入口。按 exports.import 加载，
// 不依赖包内 dist 的文件布局，也不另外安装一份与 CLI 版本不同的 SDK。
async function importPublic(root, key) {
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const entry = pkg.exports?.[key];
  const file = typeof entry === 'string' ? entry : entry?.import ?? entry?.default;
  if (typeof file !== 'string') throw new Error(`${pkg.name} ${pkg.version} 没有提供 SDK 入口 ${key}`);
  return import(pathToFileURL(path.resolve(root, file)).href);
}

export const piPackageRoot = findPackage();
export const piSdk = piPackageRoot.then((root) => importPublic(root, '.'));

// 思考档位使用同一安装下 @earendil-works/pi-ai/models 的公开接口。
export const modelModules = (async () => {
  const sdk = await piSdk;
  const require = createRequire(path.join(await piPackageRoot, 'package.json'));
  const name = '@earendil-works/pi-ai';
  for (const dir of require.resolve.paths(name) || []) {
    const root = path.join(dir, name);
    try { await fs.access(path.join(root, 'package.json')); } catch { continue; }
    const { getSupportedThinkingLevels } = await importPublic(root, './models');
    return { sdk, getSupportedThinkingLevels };
  }
  throw new Error('找不到 pi-ai 模型模块');
})();
// 安装缺失时不产生未处理的 rejection，查询时仍向用户报告错误。
modelModules.catch(() => {});

export async function readModelCatalog(cwd) {
  const { sdk, getSupportedThinkingLevels } = await modelModules;
  const dir = agentDir();
  const runtime = await sdk.ModelRuntime.create({
    authPath: path.join(dir, 'auth.json'),
    modelsPath: path.join(dir, 'models.json'),
    allowModelNetwork: false,
  });
  const error = runtime.getError();
  if (error) throw new Error(error);
  const models = runtime.getAvailableSnapshot().map((model) => ({ ...model, thinkingLevels: getSupportedThinkingLevels(model) }));
  // 默认模型的选择和降档交给 SDK。传入未 reload 的空加载器，不为查询执行扩展或安装包。
  const workspace = cwd || process.cwd();
  const settingsManager = sdk.SettingsManager.create(workspace, dir, { projectTrusted: !!cwd });
  const options = { cwd: workspace, agentDir: dir, settingsManager };
  const { session } = await sdk.createAgentSession({
    ...options, modelRuntime: runtime, noTools: 'all',
    sessionManager: sdk.SessionManager.inMemory(workspace),
    resourceLoader: new sdk.DefaultResourceLoader({ ...options, noExtensions: true }),
  });
  try {
    return { models, defaults: { model: session.model || null, thinkingLevel: session.thinkingLevel } };
  } finally {
    session.dispose();
  }
}
