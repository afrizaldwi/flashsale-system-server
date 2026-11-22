'use strict';

const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { lstat, open, readFile, readdir } = require('node:fs/promises');
const { join } = require('node:path');

const idPattern = /^backup-\d{8}T\d{6}Z-\d+$/;

async function regularFile(path) {
  const info = await lstat(path);
  if (!info.isFile()) throw new Error('Backup component is not a regular file');
  return info;
}

async function inspectManifest(directory, file, writerSystemId) {
  const path = join(directory, file);
  const info = await regularFile(path);
  if (info.size > 8192) throw new Error('Manifest exceeds 8 KiB');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  const { id, snapshotStart, completedAt, size, database, schema, format, state } = manifest;
  if (!idPattern.test(id) || file !== id + '.meta.json' ||
      String(manifest.writerSystemId) !== writerSystemId || database !== 'flashsale_db' ||
      schema !== 'atomic-cart-v1' || format !== 'pg_dump-custom' || state !== 'verified-list-and-hash' ||
      !Number.isSafeInteger(size) || size < 5 || !Number.isFinite(Date.parse(snapshotStart)) ||
      !Number.isFinite(Date.parse(completedAt)) || Date.parse(completedAt) < Date.parse(snapshotStart)) {
    throw new Error('Manifest does not match the expected database, writer or backup format');
  }
  return manifest;
}

async function validateTriplet(directory, manifest) {
  const { id, size } = manifest;
  const dump = join(directory, id + '.dump');
  const sidecar = join(directory, id + '.sha256');
  if ((await regularFile(dump)).size !== size || (await regularFile(sidecar)).size > 512) {
    throw new Error('Backup component size mismatch');
  }
  const [digest, name, extra] = (await readFile(sidecar, 'utf8')).trim().split(/\s+/);
  if (!/^[a-fA-F0-9]{64}$/.test(digest) || name !== id + '.dump' || extra) {
    throw new Error('Invalid checksum sidecar');
  }
  const handle = await open(dump, 'r');
  try {
    const magic = Buffer.alloc(5);
    await handle.read(magic, 0, 5, 0);
    if (magic.toString() !== 'PGDMP') throw new Error('Archive header is not PostgreSQL custom format');
  } finally {
    await handle.close();
  }
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(dump)) hash.update(bytes);
  const checksum = hash.digest('hex');
  if (checksum !== digest.toLowerCase()) throw new Error('Dump SHA-256 mismatch');
  return checksum;
}

async function selectBackup(directory, writerSystemId) {
  if (!/^\d+$/.test(writerSystemId)) throw new Error('Expected a source PostgreSQL system identifier');
  const rejected = [];
  const manifests = [];
  for (const file of await readdir(directory)) {
    if (!file.startsWith('backup-') || !file.endsWith('.meta.json')) continue;
    try {
      manifests.push(await inspectManifest(directory, file, writerSystemId));
    } catch (error) {
      rejected.push({ file, reason: error.message });
    }
  }
  manifests.sort((a, b) => Date.parse(b.snapshotStart) - Date.parse(a.snapshotStart) ||
    Date.parse(b.completedAt) - Date.parse(a.completedAt) || b.id.localeCompare(a.id));
  for (const manifest of manifests) {
    try {
      return { manifest, checksum: await validateTriplet(directory, manifest), rejected };
    } catch (error) {
      rejected.push({ file: manifest.id + '.meta.json', reason: error.message });
    }
  }
  return { manifest: null, rejected };
}

if (require.main === module) {
  const [directory, writerSystemId] = process.argv.slice(2);
  selectBackup(directory, writerSystemId).then((result) => {
    console.log(JSON.stringify(result, null, 2));
    if (!result.manifest) process.exitCode = 1;
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { selectBackup };
