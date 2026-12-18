import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { piPackageRoot } from '../server/models.js';
import { readResourcePreview } from '../server/resources.js';

test('welcome discovers local Pi resources without loading extensions or exposing prompt text', async (t) => {
  try { await piPackageRoot; } catch (err) { return t.skip(err.message); }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-resources-'));
  const dir = path.join(root, 'agent');
  const cwd = path.join(root, 'work');
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = old;
    await fs.rm(root, { recursive: true, force: true });
  });
  const put = async (file, text) => {
    const p = path.join(root, file);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, text);
    return p;
  };
  const marker = path.join(root, 'extension-ran');
  const extension = await put('agent/extensions/example.ts', `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'ran')`);
  await put('agent/settings.json', JSON.stringify({ defaultProjectTrust: 'never' }));
  const global = await put('agent/APPEND_SYSTEM.md', 'private global prompt');
  const project = await put('work/.pi/APPEND_SYSTEM.md', 'private project prompt');
  const agents = await put('work/AGENTS.md', 'private instructions');
  const skill = await put('work/.pi/skills/demo/SKILL.md', '---\nname: demo\ndescription: private skill\n---\n');
  const local = await put('work/.pi/extensions/local/index.js', 'throw new Error("not for preview")');

  const first = await readResourcePreview(cwd);
  assert.equal(first.context[0].path, global);
  assert.ok(first.context.some((r) => r.path === agents));
  assert.ok(first.extensions.some((r) => r.path === extension));
  assert.ok(!first.extensions.some((r) => r.path === local));
  assert.ok(!first.skills.some((r) => r.path === skill));

  await put('agent/trust.json', JSON.stringify({ [cwd]: true }));
  const second = await readResourcePreview(cwd);
  assert.equal(second.context[0].path, project);
  assert.ok(second.skills.some((r) => r.name === 'demo' && r.path === skill));
  assert.ok(second.extensions.some((r) => r.name === 'local' && r.path === local));
  assert.doesNotMatch(JSON.stringify(second), /private/);
  await assert.rejects(fs.access(marker), { code: 'ENOENT' });

  const explicit = await readResourcePreview(cwd, ['-ns', '-ne', '--skill', skill, '-e', path.dirname(local)]);
  assert.deepEqual(explicit.extensions, [{ name: 'local', path: local }]);
  assert.deepEqual(explicit.skills, [{ name: 'demo', path: skill }]);
  const disabled = await readResourcePreview(cwd, ['-ns', '-ne', '-nc', '--append-system-prompt', 'inline text']);
  assert.deepEqual(disabled, { context: [], skills: [], extensions: [] });
});
