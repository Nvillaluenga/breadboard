import { FirestoreStorageProvider } from "../src/server/storage-providers/firestore.js";
import { InMemoryStorageProvider } from "../src/server/storage-providers/inmemory.js";
import { SQLiteStorageProvider } from "../src/server/storage-providers/sqlite.js";
import type { BoardServerStore } from "../src/server/store.js";

async function createApiKey(): Promise<string> {
  const uuid = crypto.randomUUID();
  const data = new TextEncoder().encode(uuid);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(digest));
  const hashHex = hashArray.map((b) => b.toString(36)).join("");
  return `bb-${hashHex.slice(0, 50)}`;
}

export async function createAccount(username: string, apiKey?: string) {
  if (!apiKey) {
    apiKey = await createApiKey();
  }

  let storage: BoardServerStore;
  switch (process.env.STORAGE_BACKEND) {
    case "firestore":
      storage = new FirestoreStorageProvider();
      break;
    case "sqlite":
      console.log(`${process.env.SQLITE_DB_PATH}`)
      storage = new SQLiteStorageProvider();
      break;
    case "in-memory":
      storage = new InMemoryStorageProvider();
      break;
    default:
      throw new Error("No storage backend specified");
  }

  await storage.createUser(username, apiKey);

  console.log(`Created account for ${username} with API key:
${apiKey}`);
}
