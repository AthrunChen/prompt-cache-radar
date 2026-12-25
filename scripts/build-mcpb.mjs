#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');
const OUT_FILE = path.join(DIST_DIR, 'prompt-cache-radar.mcpb');

const BUNDLE_FILES = [
  'LICENSE',
  'README.md',
  'manifest.json',
  'package.json',
  'bin/prompt-cache-radar.mjs',
  'src/analyzer.mjs',
  'src/mcp.mjs',
  'src/pricing.mjs',
  'src/proxy.mjs'
];

fs.mkdirSync(DIST_DIR, { recursive: true });
if (fs.existsSync(OUT_FILE)) fs.unlinkSync(OUT_FILE);

const pyScript = `
import os, sys, zipfile
root, out_path, files = sys.argv[1], sys.argv[2], sys.argv[3:]
FIXED_DT = (2026, 12, 26, 0, 0, 0)
with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for rel in sorted(files):
        zi = zipfile.ZipInfo(filename=rel, date_time=FIXED_DT)
        zi.compress_type = zipfile.ZIP_DEFLATED
        mode = 0o755 if rel.startswith("bin/") else 0o644
        zi.external_attr = (mode & 0xFFFF) << 16
        with open(os.path.join(root, rel), "rb") as f:
            zf.writestr(zi, f.read())
`;

execFileSync('python3', ['-c', pyScript, ROOT, OUT_FILE, ...BUNDLE_FILES], { stdio: 'inherit' });
const buf = fs.readFileSync(OUT_FILE);
const fileSha256 = crypto.createHash('sha256').update(buf).digest('hex');
console.log(JSON.stringify({ ok: true, output: OUT_FILE, bytes: buf.length, fileSha256 }));
