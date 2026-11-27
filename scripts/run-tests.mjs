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
        external: ['electron', 'node:*', ...builtinModules],
    });

    const outFiles = testFiles.map((_, idx) => path.join(tmpDir, `test-${idx}.mjs`));
    const res = spawnSync(process.execPath, ['--test', ...outFiles], {
        stdio: 'inherit',
        cwd: ROOT,
    });

    process.exitCode = res.status ?? 1;
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
}
