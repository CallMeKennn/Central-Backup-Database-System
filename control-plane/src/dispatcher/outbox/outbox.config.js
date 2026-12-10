import path from "node:path";

export const OUTBOX_ROOT_DIR = path.resolve(
  process.env.OUTBOX_DIR ?? "./data/outbox",
);

export const OUTBOX_STATES = {
  PENDING: "pending",
  PROCESSING: "processing",
  PUBLISHED: "published",
  FAILED: "failed",
};

export const OUTBOX_DIRECTORIES = Object.values(OUTBOX_STATES);

export const OUTBOX_FILE_EXTENSION = ".json";