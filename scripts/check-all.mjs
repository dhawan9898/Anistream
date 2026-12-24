// scripts/check-all.mjs - Zero-dependency runner for AniStream checks
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';

const isFast = process.argv.includes('--fast');
const isBrowser = process.argv.includes('--browser');

// Determine checks to run
const checks = ['lint', 'test', 'check-native', 'check-version', 'build'];
if (isBrowser) {
  checks.push('smoke', 'e2e');
}
if (isFast) {
  checks.length = 0;
  checks.push('lint', 'test');
}

console.log(`Running AniStream checks: ${checks.join(', ')}...\n`);

let overallSuccess = true;
const results = [];

for (const check of checks) {
  const start = Date.now();
  let cmd = 'npm';
  let args = ['run', check];
  
  if (check === 'smoke' || check === 'e2e') {
    cmd = 'node';
    args = [`scripts/${check}.mjs`];
  }

  const env = { ...process.env };
  if (isBrowser && (check === 'smoke' || check === 'e2e')) {
    if (!env.CHROME_PATH) {
      env.CHROME_PATH = '/usr/bin/google-chrome';
    }
  }

  const result = spawnSync(cmd, args, {
    env,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });

  const duration = ((Date.now() - start) / 1000).toFixed(1) + 's';
  const logPath = `/tmp/anistream-${check}.log`;
  const logContent = (result.stdout || '') + '\n' + (result.stderr || '');
  writeFileSync(logPath, logContent);

  const passed = result.status === 0;
  if (!passed) {
    overallSuccess = false;
  }

  // Parse counts or summary info if easy
  let extraInfo = '';
  if (check === 'test') {
    const m = logContent.match(/tests\s+(\d+)|pass\s+(\d+)|#\s+tests\s+(\d+)/i);
    if (m) extraInfo = ` (${duration})`;
  }

  results.push({
    check,
    passed,
    duration,
    logPath,
    logContent,
  });

  if (passed) {
    console.log(`PASS ${check} (${duration})`);
  } else {
    console.log(`FAIL ${check} (${duration})`);
    const lines = logContent.trim().split('\n');
    const tail = lines.slice(-10).join('\n');
    console.log(`--- failure tail (${logPath}) ---\n${tail}\n----------------------------------`);
  }
}

console.log('\n=== Summary ===');
for (const r of results) {
  const status = r.passed ? 'PASS' : 'FAIL';
  console.log(`${status}  ${r.check.padEnd(15)} ${r.duration}  log: ${r.logPath}`);
}

process.exit(overallSuccess ? 0 : 1);
