// 新会话的静态预览。只做资源发现，不调用 ResourceLoader.reload()：后者会安装缺失的包并执行扩展。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { piSdk } from './models.js';
import { agentDir } from './sessions.js';

// 命令行参数既可能是文件，也可能是远程包名或内联提示词。只预览本地已有的文件。
function localPaths(cwd, paths = []) {
  return paths.flatMap((input) => {
    if (/^(npm|git|github|https?|ssh|builtin):/i.test(input)) return [];
    const file = input.startsWith('file://') ? fileURLToPath(input)
      : path.resolve(cwd, input.replace(/^~(?=[\\/]|$)/, () => os.homedir()));
    return fs.existsSync(file) ? [file] : [];
  });
}

const isFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile();
const enabledPaths = (entries) => entries.filter((entry) => entry.enabled).map((entry) => entry.path);
const byName = (a, b) => a.name.localeCompare(b.name);

export async function readResourcePreview(cwd, extraArgs = []) {
  const pi = await piSdk;
  const dir = agentDir();
  const args = pi.parseArgs(extraArgs);
  const settingsManager = pi.SettingsManager.create(cwd, dir, { projectTrusted: false });
  // 和无交互的 Pi 一样尊重已保存的目录信任与 CLI 覆盖，不弹窗、不执行信任钩子。
  const trusted = args.projectTrustOverride ?? new pi.ProjectTrustStore(dir).get(cwd)
    ?? (!pi.hasTrustRequiringProjectResources(cwd) || settingsManager.getDefaultProjectTrust() === 'always');
  settingsManager.setProjectTrusted(trusted);
  const manager = new pi.DefaultPackageManager({ cwd, agentDir: dir, settingsManager });
  const resources = await manager.resolve(async () => 'skip');
  const explicit = await manager.resolveExtensionSources(localPaths(cwd, args.extensions), { temporary: true });

  // SYSTEM 和 APPEND_SYSTEM 各自使用项目优先的单个文件，AGENTS 则按目录层级继承。
  const prompt = (name) => {
    const project = path.join(cwd, '.pi', name);
    return trusted && isFile(project) ? project : path.join(dir, name);
  };
  const context = [
    ...(args.systemPrompt ? localPaths(cwd, [args.systemPrompt]) : [prompt('SYSTEM.md')]),
    ...(args.appendSystemPrompt ? localPaths(cwd, args.appendSystemPrompt) : [prompt('APPEND_SYSTEM.md')]),
  ].filter(isFile);
  if (!args.noContextFiles) {
    context.push(...pi.loadProjectContextFiles({ cwd, agentDir: dir }).map((entry) => entry.path));
  }

  const skillPaths = [...enabledPaths(explicit.skills), ...(args.noSkills ? [] : enabledPaths(resources.skills))].map((p) => {
    const file = path.join(p, 'SKILL.md');
    return fs.existsSync(file) ? file : p;
  });
  skillPaths.push(...localPaths(cwd, args.skills));
  const { skills } = pi.loadSkills({ cwd, agentDir: dir, skillPaths, includeDefaults: false });
  const extensions = new Set();
  for (const p of [...enabledPaths(explicit.extensions), ...(args.noExtensions ? [] : enabledPaths(resources.extensions))]) {
    const file = isFile(p) ? p : ['index.ts', 'index.js'].map((entry) => path.join(p, entry)).find(isFile);
    if (file) extensions.add(file);
  }
  return {
    context: [...new Set(context)].map((file) => ({ name: path.basename(file), path: file })),
    skills: skills.map(({ name, filePath }) => ({ name, path: filePath })).sort(byName),
    extensions: [...extensions].map((file) => ({
      name: /^index\.[jt]s$/.test(path.basename(file)) ? path.basename(path.dirname(file)) : path.basename(file),
      path: file,
    })).sort(byName),
  };
}
