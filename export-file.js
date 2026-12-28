'use strict';
/* Atomic export-to-file. Owner: A.R.J.
   Writing straight to the chosen path truncates an existing backup
   before the new content is safely on disk: a storage-full failure then
   destroys the old backup and leaves a partial file that looks like an
   export. Write a unique temp file in the destination folder, fsync,
   rename over the target, then read back and verify byte-for-byte.
   A symlinked destination is followed to its real target (the user
   picked that path in the save dialog), so the link itself survives. */
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

async function atomicExportFile(filePath, text) {
  let target = filePath;
  try {
    const stat = await fsp.lstat(filePath);
    if (stat.isSymbolicLink()) {
      try { target = await fsp.realpath(filePath); } catch { target = filePath; }
    }
  } catch { /* new file */ }
  const tmp = path.join(path.dirname(target),
    `.cronforge-export-${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    const handle = await fsp.open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally { await handle.close(); }
    await fsp.rename(tmp, target);
  } catch (e) {
    await fsp.unlink(tmp).catch(() => {});
    throw e;
  }
  const back = await fsp.readFile(target, 'utf8');
  if (back !== text) {
    throw new Error('The exported backup could not be verified after writing it. ' +
      'Check the file before relying on it.');
  }
  return target;
}

module.exports = { atomicExportFile };
