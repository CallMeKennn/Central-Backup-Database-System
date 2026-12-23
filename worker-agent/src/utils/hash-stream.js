import { createHash } from "node:crypto";
import { Transform } from "node:stream";

/**
 * Create a pass-through Transform stream that computes SHA-256 and counts bytes
 * in-flight while writing backup data to disk.
 */
export function createHashingPassThrough(algorithm = "sha256") {
  const hash = createHash(algorithm);
  let bytesWritten = 0;

  const stream = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      bytesWritten += chunk.length;
      callback(null, chunk);
    },
  });

  return {
    stream,
    getBytesWritten: () => bytesWritten,
    digest: () => hash.digest("hex"),
  };
}
