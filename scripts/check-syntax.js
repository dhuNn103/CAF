const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const ignored = new Set(['node_modules', '.git']);
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!ignored.has(entry.name)) walk(path.join(dir, entry.name));
    } else if (entry.isFile() && entry.name.endsWith('.js') && !dir.includes(`${path.sep}public${path.sep}assets${path.sep}vendor`)) {
      files.push(path.join(dir, entry.name));
    }
  }
}
walk(root);
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed++;
    process.stderr.write(`\nFAIL ${path.relative(root, file)}\n${result.stderr || result.stdout}`);
  }
}
if (failed) {
  console.error(`\nSyntax check: ${failed}/${files.length} files failed.`);
  process.exitCode = 1;
} else {
  console.log(`Syntax check: ${files.length} JavaScript files PASS, 0 FAIL.`);
}
