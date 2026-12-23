import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { builtinModules } from 'node:module';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const TESTS_DIR = path.join(ROOT, 'tests');

function collectTestFiles(dir) {
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...collectTestFiles(full));
        } else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
            out.push(full);
        }
    }
    return out.sort();
}

const rawArgs = process.argv.slice(2).filter((a) => a !== '--');
const targetArgs = rawArgs.filter((a) => !a.startsWith('-'));
const testFiles = targetArgs.length > 0
    ? targetArgs.map((p) => path.resolve(ROOT, p))
    : collectTestFiles(TESTS_DIR);

if (testFiles.length === 0) {
    console.error('No test files found.');
    process.exit(1);
}

for (const f of testFiles) {
    if (!fs.existsSync(f)) {
        console.error(`Test file not found: ${f}`);
        process.exit(1);
    }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-finder-tests-'));
try {
    const entryPoints = Object.fromEntries(
        testFiles.map((file, idx) => [`test-${idx}`, file])
    );

    await esbuild.build({
        entryPoints,
        outdir: tmpDir,
        outExtension: { '.js': '.mjs' },
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        sourcemap: 'inline',
        external: ['node:*', ...builtinModules],
        plugins: [{
            name: 'resolve-from-repo',
            setup(build) {
                build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub-electron' }));
                build.onLoad({ filter: /.*/, namespace: 'stub-electron' }, () => ({
                    contents: 'export const app = {}; export const net = {}; export const nativeImage = {}; export const session = {}; export const dialog = {}; export const BrowserWindow = function() {}; export default {};',
                    loader: 'js',
                }));
                build.onResolve({ filter: /^[^./]/ }, (args) => {
                    if (args.kind === 'entry-point') return;
                    // `@/xxx` 是渲染层的路径别名（vite 那边配的）：不解析它就成外部依赖，
                    // 跑到 `import` 那一刻才炸。要测渲染层的纯逻辑就得在这里认它。
                    if (args.path.startsWith('@/')) {
                        const base = path.join(ROOT, 'src', args.path.slice(2));
                        for (const ext of ['', '.ts', '.tsx', '/index.ts']) {
                            if (fs.existsSync(base + ext)) return { path: base + ext };
                        }
                        return { path: base };
                    }
                    if (args.path.startsWith('node:') || builtinModules.includes(args.path)) {
                        return { external: true };
                    }
                    try {
                        return { path: import.meta.resolve(args.path), external: true };
                    } catch {
                        return { external: true };
                    }
                });
            },
        }],
    });

    const outFiles = testFiles.map((_, idx) => path.join(tmpDir, `test-${idx}.mjs`));
    const res = spawnSync(process.execPath, ['--test', ...outFiles], {
        stdio: 'inherit',
        cwd: ROOT,
        // `NODE_ENV=test`：nedb / binStore / libraryDb / server 的"模块加载即自动初始化"
        // 全部由这个环境变量挡着（各处 `if (process.env.NODE_ENV !== 'test')`）。
        // 不设它 ⇒ 每次跑测试都会在**真实数据目录** `~/.file-finder` 建库并写盘，
        // 而测试自己会 `initXxx(tmpDir)` ⇒ 那一步纯属污染主人机器。
        env: { ...process.env, FF_NO_AUTO_LISTEN: '1', NODE_ENV: 'test' },
    });

    process.exitCode = res.status ?? 1;
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
}
