// Offline detection of high-confidence secret formats, no secret values in output.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const markers = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /\b(?:github_pat_[\w]{40,}|gh[pousr]_[A-Za-z0-9]{30,}|sb_secret_[\w-]{20,})/,
  /\bpostgres(?:ql)?:\/\/[^\s:/]+:[^\s@]+@/i,
  /\b(?:SUPABASE_SERVICE_ROLE_KEY|DATABASE_PASSWORD|CLOUDINARY_API_SECRET|FIREBASE_PRIVATE_KEY)['"]?\s*[:=]\s*['"][^'"\r\n]{16,}['"]/i,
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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const files = execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
  let scanned = 0;
  for (const path of files) {
    const content = readFileSync(path);
    if (content.includes(0)) continue;
    scanned++;
    const lines = content.toString('utf8').split('\n');
    for (const [index,line] of lines.entries()) {
      if (!containsSecret(line)) continue;
      console.error('Review possible secret at %s:%d',JSON.stringify(path),index+1);
      process.exitCode = 1;
    }
  }
  console.log('Scanned tracked text files:',scanned);
}
