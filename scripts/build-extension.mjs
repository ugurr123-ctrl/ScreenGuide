import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import esbuild from 'esbuild';

const ROOT = process.cwd();
const DIST = path.resolve(ROOT, 'dist');
const RELEASE_DIR = path.resolve(ROOT, 'release');
const ZIP_PATH = path.resolve(RELEASE_DIR, 'tavriqelo-screenguide.zip');

async function bundleExtensionScripts() {
  await esbuild.build({
    entryPoints: [path.resolve(ROOT, 'src/background/service-worker.ts')],
    outfile: path.resolve(DIST, 'service-worker.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome120',
    minify: true,
    sourcemap: false,
  });

  await esbuild.build({
    entryPoints: [path.resolve(ROOT, 'src/content/recorder.ts')],
    outfile: path.resolve(DIST, 'content-script.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    minify: true,
    sourcemap: false,
  });
}

function assertExists(relPath) {
  const full = path.resolve(DIST, relPath);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing referenced file in dist/: ${relPath}`);
  }
}

function validateManifest() {
  const manifestPath = path.resolve(DIST, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('dist/manifest.json does not exist.');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  if (manifest.manifest_version !== 3) {
    throw new Error(`Expected manifest_version 3, got ${manifest.manifest_version}`);
  }

  const allowedPerms = new Set(['storage', 'activeTab', 'scripting']);
  for (const perm of manifest.permissions || []) {
    if (!allowedPerms.has(perm)) {
      throw new Error(`Unexpected manifest permission: ${perm}`);
    }
  }
  if (manifest.host_permissions && manifest.host_permissions.length > 0) {
    throw new Error('manifest.json must not declare broad host_permissions.');
  }
  if (manifest.content_scripts && manifest.content_scripts.length > 0) {
    throw new Error('manifest.json must not declare static all-tab content_scripts.');
  }

  for (const iconPath of Object.values(manifest.icons || {})) {
    assertExists(String(iconPath));
  }
  for (const iconPath of Object.values(manifest.action?.default_icon || {})) {
    assertExists(String(iconPath));
  }
  if (manifest.action?.default_popup) {
    assertExists(manifest.action.default_popup);
  }
  if (manifest.background?.service_worker) {
    assertExists(manifest.background.service_worker);
  }
  assertExists('editor.html');
  assertExists('content-script.js');

  console.log('Validated dist/manifest.json successfully.');
}

function validateHtmlFile(filename) {
  const filePath = path.resolve(DIST, filename);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing HTML file in dist/: ${filename}`);
  }
  const html = fs.readFileSync(filePath, 'utf8');
  const attrRegex = /\b(?:src|href)=["']([^"']+)["']/gi;
  let match;
  while ((match = attrRegex.exec(html)) !== null) {
    const ref = match[1];
    if (/^(https?:|\/\/)/i.test(ref)) {
      throw new Error(`External remote URL found in ${filename}: ${ref}`);
    }
    if (ref.startsWith('data:') || ref.startsWith('#')) {
      continue;
    }
    const cleanRef = ref.replace(/^\.\//, '').replace(/^\//, '').split(/[?#]/)[0];
    assertExists(cleanRef);
  }
  console.log(`Validated local references in dist/${filename}.`);
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(dir, base = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, rel));
    } else if (entry.isFile()) {
      results.push({ rel, full });
    }
  }
  return results;
}

function createZip(files, outputPath) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const data = fs.readFileSync(file.full);
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const nameBuf = Buffer.from(file.rel, 'utf8');
    const crc = crc32(data);

    // Local file header
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10); // time
    localHeader.writeUInt16LE(0, 12); // date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    // Central directory header
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, Buffer.concat([...localParts, centralDir, eocd]));
}

async function main() {
  await bundleExtensionScripts();
  validateManifest();
  validateHtmlFile('popup.html');
  validateHtmlFile('editor.html');

  // Package extension ZIP with manifest.json at root
  const allDistFiles = collectFiles(DIST);
  createZip(allDistFiles, ZIP_PATH);
  console.log(`Packaged installable extension ZIP (${allDistFiles.length} files): ${ZIP_PATH}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
