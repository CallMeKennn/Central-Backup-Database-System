
/**
 * @typedef {Object} BackupConnection
 * @property {string} id
 * @property {string} engine
 * @property {string} host
 * @property {number} port
 * @property {string} databaseName
 * @property {string} connectionString
 */

/**
 * @typedef {Object} BackupOptions
 * @property {string} jobId
 * @property {string} outputDir
 * @property {number} [timeoutMs]
 * @property {string} [pgCompress] - 'auto' | 'zstd:3' | '1' | etc.
 * @property {number} [mongoParallelCollections]
 */

/**
 * @typedef {Object} BackupResult
 * @property {string} jobId
 * @property {string} filePath
 * @property {string} fileName
 * @property {number} fileSizeBytes
 * @property {string} checksum
 * @property {string} engine
 * @property {string} format
 * @property {number} [dumpMs]
 * @property {number} [checksumMs]
 * @property {boolean} [checksumInDump]
 * @property {string} [compressionConfig]
 * @property {string} [parallelismConfig]
 * @property {string} completedAt
 */
