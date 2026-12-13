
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
 * @property {string} backupFormat
 * @property {number} timeoutMs
 */

/**
 * @typedef {Object} BackupResult
 * @property {string} jobId
 * @property {string} filePath
 * @property {string} fileName
 * @property {number} fileSize
 * @property {string} engine
 * @property {string} format
 * @property {string} completedAt
 */
