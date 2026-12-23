import { prisma } from "./prisma";

const SECRET_KEYS = new Set([
  "accessKey",
  "secretKey",
  "access_key",
  "secret_key",
  "accessKeyEnc",
  "secretKeyEnc",
  "access_key_enc",
  "secret_key_enc",
  "ciphertext",
  "password",
]);

export function sanitizeConfigValue(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(sanitizeConfigValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      SECRET_KEYS.has(key)
        ? item
          ? "********"
          : null
        : sanitizeConfigValue(item),
    ]),
  );
}

export async function writeConfigAudit({
  entityType,
  entityId,
  action,
  changedBy,
  oldValue,
  newValue,
}: {
  entityType: string;
  entityId: string;
  action: "CREATE" | "UPDATE" | "DELETE";
  changedBy: string;
  oldValue?: unknown;
  newValue?: unknown;
}) {
  await prisma.configAuditLog.create({
    data: {
      entityType,
      entityId,
      action,
      changedBy,
      oldValueJson:
        oldValue === undefined ? undefined : (sanitizeConfigValue(oldValue) as any),
      newValueJson:
        newValue === undefined ? undefined : (sanitizeConfigValue(newValue) as any),
    },
  });
}
