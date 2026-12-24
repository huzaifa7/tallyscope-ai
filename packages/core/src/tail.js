'use strict';
const fs = require('fs');
const { extractUsageEvents } = require('./ingest');

/** Incremental reader: remembers a byte offset, only consumes complete lines. */
class FileTailer {
  constructor(path, ledger) { this.path = path; this.ledger = ledger; this.offset = 0; this.carry = ''; }
  poll() {
    let fd;
    try { fd = fs.openSync(this.path, 'r'); } catch { return 0; }
    try {
      // Size is read from the open file, so a rotation between the check and the read cannot mix two files.
      const { size } = fs.fstatSync(fd);
      if (size < this.offset) { this.offset = 0; this.carry = ''; } // truncated/rotated
      if (size === this.offset) return 0;
      const buf = Buffer.alloc(size - this.offset);
      const read = fs.readSync(fd, buf, 0, buf.length, this.offset);
      this.offset += read;
      const text = this.carry + buf.toString('utf8', 0, read);
      const lines = text.split('\n');
      this.carry = lines.pop(); // possibly partial
      let added = 0;
      for (const l of lines) for (const e of extractUsageEvents(l)) { this.ledger.add(e); added++; }
      return added;
    } finally { fs.closeSync(fd); }
  }
}
module.exports = { FileTailer };
