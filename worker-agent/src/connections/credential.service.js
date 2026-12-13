import "dotenv/config";
import { createDecipheriv } from "node:crypto";

function getEncryptionKey() {
  const value = process.env.CREDENTIAL_ENCRYPTION_KEY;

  if (!value || !/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(
      "CREDENTIAL_ENCRYPTION_KEY must contain 64 hexadecimal characters."
    );
  }

  return Buffer.from(value, "hex");
}

export function decryptSecret(payload) {
  if (typeof payload !== "string" || !payload) {
    throw new Error("Invalid encrypted credential.");
  }

  const parts = payload.split(".");

  if (parts.length !== 3 || parts.some((part) => !part)) {
    throw new Error("Stored credential has an invalid format.");
  }

  const [ivText, tagText, dataText] = parts;

  const iv = Buffer.from(ivText, "base64url");
  const tag = Buffer.from(tagText, "base64url");
  const encrypted = Buffer.from(dataText, "base64url");

  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error("Invalid AES-256-GCM credential format.");
  }

  const decipher = createDecipheriv(
    "aes-256-gcm",
    getEncryptionKey(),
    iv
  );

  decipher.setAuthTag(tag);

  return Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]).toString("utf8");
}