// Offline detection of high-confidence secret formats, no secret values in output.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const markers = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /\b(?:github_pat_[\w]{40,}|gh[pousr]_[A-Za-z0-9]{30,}|sb_secret_[\w-]{20,})/,
  /\bpostgres(?:ql)?:\/\/[^\s:/]+:[^\s@]+@/i,
  /\b(?:SUPABASE_SERVICE_ROLE_KEY|DATABASE_PASSWORD|CLOUDINARY_API_SECRET|FIREBASE_PRIVATE_KEY|TELEGRAM_CLIENT_SECRET)['"]?\s*[:=]\s*['"][^'"\r\n]{16,}['"]/i,
];
export function containsSecret(line) {
  if (markers.some(pattern => pattern.test(line))) return true;
  for (const [,payload] of line.matchAll(/\beyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]+/g)) {
    try {
      const claims = JSON.parse(Buffer.from(payload,'base64url'));
      if (claims.role !== 'anon' || claims.sub) return true;
    } catch { return true; }
  }
  return false;
}

export function scanWorkingTree(cwd = '.') {
  const files = [...new Set(
    execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean)
  )];
  let scanned = 0;
  const findings = [];
  for (const path of files) {
    const fullPath = resolve(cwd, path);
    try {
      if (!statSync(fullPath).isFile()) continue;
    } catch {
      continue;
    }
    const content = readFileSync(fullPath);
    if (content.includes(0)) continue;
    scanned++;
    const lines = content.toString('utf8').split('\n');
    for (const [index, line] of lines.entries()) {
      if (!containsSecret(line)) continue;
      findings.push({ path, line: index + 1 });
    }
  }
  return { scanned, findings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { scanned, findings } = scanWorkingTree('.');
  for (const finding of findings) {
    console.error('Review possible secret at %s:%d', JSON.stringify(finding.path), finding.line);
    process.exitCode = 1;
  }
  console.log('Scanned working tree text files:', scanned);
}
