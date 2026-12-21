"""Count tracked first-party source using exact-duplicate filtering."""
import argparse
import collections
import hashlib
import pathlib
import re
import subprocess

KINDS = {'.html':'HTML', '.css':'CSS', '.js':'JavaScript', '.mjs':'JavaScript',
         '.cjs':'JavaScript', '.ts':'TypeScript', '.sql':'SQL'}
EXCLUDED_DIRS = {'vendor','vendors','node_modules','dist','coverage','generated'}
def git(*args):
    return subprocess.check_output(('git', *args))
def stats(ref):
    files = git('ls-tree','-rz','--name-only',ref).decode().split('\0')[:-1]
    seen = set()
    totals = collections.Counter()
    code_files = test_scripts = migrations = duplicates = 0
    for name in files:
        path = pathlib.PurePosixPath(name)
        if EXCLUDED_DIRS.intersection(path.parts) or re.search(r'\.min\.|\.generated\.|\.bundle\.',path.name):
            continue
        language = KINDS.get(path.suffix)
        if not language:
            continue
        raw = git('show',f'{ref}:{name}').replace(b'\r\n',b'\n')
        fingerprint = (language, hashlib.sha256(raw).digest())
        if fingerprint in seen:
            duplicates += 1
            continue
        seen.add(fingerprint)
        code_files += 1
        totals[language] += len(raw.splitlines())
        if re.fullmatch(r'tests/(?!fixtures/).+\.(?:m?js|cjs|ts)',name):
            test_scripts += 1
        if re.fullmatch(r'supabase/migrations/[^/]+\.sql',name):
            migrations += 1
    return len(files),code_files,sum(totals.values()),dict(totals),test_scripts,migrations,duplicates

if __name__ == '__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('ref',default='HEAD',nargs='?')
    p.add_argument('--base',default='origin/dev')
    a=p.parse_args()
    for ref in (a.base,a.ref):
        print(ref, stats(ref))
    counts = [0,0,0]
    for row in git('diff','--numstat',a.base,a.ref).decode().splitlines():
        plus, minus, _ = row.split('\t',2)
        counts[0] += 1
        if plus.isdecimal() and minus.isdecimal():
            counts[1] += int(plus)
            counts[2] += int(minus)
    print('Direct snapshot diff (files, text added, text deleted):', *counts)
