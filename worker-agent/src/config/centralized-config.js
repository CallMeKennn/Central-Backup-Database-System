import { setMinIORuntimeConfig } from "../storage/minio-uploader.js";

let appliedConfigVersion = null;

export async function syncWorkerConfig() {
  const baseUrl =
    process.env.CONTROL_PLANE_CONFIG_URL ||
    process.env.ORCHESTRATOR_API_URL ||
    null;

  if (!baseUrl) {
    return { configVersion: appliedConfigVersion, synced: false };
  }

  const token = process.env.WORKER_CONFIG_TOKEN;
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetch(
    `${baseUrl.replace(/\/$/, "")}/config/workers/${encodeURIComponent(
      process.env.WORKER_ID,
    )}/config`,
    { headers },
  );

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Cannot sync centralized worker config (${response.status}): ${body}`,
    );
  }

  const config = await response.json();
  if (config.configVersion === appliedConfigVersion) {
    return { configVersion: config.configVersion, synced: false };
  }

  setMinIORuntimeConfig(config.storageTarget);
  appliedConfigVersion = config.configVersion;
  return { configVersion: config.configVersion, synced: true };
}
