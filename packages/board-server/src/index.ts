/**
 * @license
 * Copyright 2024 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { createServer, createServerConfig, type StorageProvider } from "./server.js";

const storageProvider = (process.env.STORAGE_BACKEND || "firestore") as StorageProvider;
const config = createServerConfig({
  storageProvider: storageProvider,
});
const server = createServer(config);

server.listen(config.port);
