/**
 * Storage provider backed by a SQLite database.
 *
 * This module is out of sync with the rest of the board server and does not
 * work as expected. It is maintained for archival and future purposes.
 *
 * TODO: #4781 - Update this to match the current storage spec and make this
 * work again
 */

import type {
  ReanimationState,
} from "@google-labs/breadboard";
import { blank } from "@google-labs/breadboard";
import Database from "better-sqlite3";
import path from "path";
import { v4 as uuidv4 } from "uuid";
import type {
  BoardServerStore,
  ServerInfo,
  StorageBoard,
} from "../store.js";
import { EXPIRATION_TIME_MS, InvalidRequestError } from "../store.js";
import type { RunBoardStateStore } from "../types.js";

export class SQLiteStorageProvider
  implements BoardServerStore, RunBoardStateStore {
  private db: Database.Database;

  constructor() {
    const dbPath = process.env.SQLITE_DB_PATH || path.resolve(process.cwd(), "board-server.db");
    this.db = new Database(dbPath);

    // Initialize tables
    this.db.exec(`
        CREATE TABLE IF NOT EXISTS reanimation_states (
          id TEXT PRIMARY KEY,
          user TEXT NOT NULL,
          state TEXT NOT NULL,
          timestamp INTEGER NOT NULL,
          expire_at INTEGER NOT NULL
        );
        
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,        
          api_key TEXT NOT NULL UNIQUE
        );
        
        CREATE TABLE IF NOT EXISTS workspaces (
          id TEXT PRIMARY KEY
        );
  
        CREATE TABLE IF NOT EXISTS boards (
          workspace_id TEXT,
          board_id TEXT,
          title TEXT,
          tags TEXT,
          graph TEXT,
          PRIMARY KEY (workspace_id, board_id),
          FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
        );
        
        CREATE TABLE IF NOT EXISTS configuration (
          key TEXT PRIMARY KEY,
          value TEXT
        );
      `);
  }

  async saveReanimationState(
    user: string,
    state: ReanimationState
  ): Promise<string> {
    const timestamp = Date.now();
    const expireAt = timestamp + EXPIRATION_TIME_MS;
    const id = uuidv4(); // Generate a UUID

    const stmt = this.db.prepare(`
        INSERT INTO reanimation_states (id, user, state, timestamp, expire_at)
        VALUES (?, ?, ?, ?, ?)
      `);

    stmt.run(id, user, JSON.stringify(state), timestamp, expireAt);

    return id;
  }

  async loadReanimationState(
    user: string,
    ticket: string
  ): Promise<ReanimationState | undefined> {
    const stmt = this.db.prepare(`
        SELECT state FROM reanimation_states
        WHERE user = ? AND id = ? AND expire_at > ?
      `);

    const row: any = stmt.get(user, ticket, Date.now());
    if (!row) {
      return undefined;
    }

    const state = JSON.parse(row.state);
    if (!state.states) {
      return undefined;
    }

    return state;
  }

  async getServerInfo(): Promise<ServerInfo | null> {
    const stmt = this.db.prepare(`
        SELECT value FROM configuration
        WHERE key = ?
      `);

    const row: any = stmt.get("metadata");
    if (!row) {
      return null;
    }

    try {
      return JSON.parse(row.value);
    } catch (error) {
      console.error("Error parsing server info:", error);
      return null;
    }
  }

  async findUserIdByApiKey(apiKey: string): Promise<string> {
    const stmt = this.db.prepare(`
        SELECT id FROM users
        WHERE api_key = ?
      `);
    const row: any = stmt.get(apiKey);
    return row?.id ?? "";
  }

  async #getBoard(
    name: string,
    owner?: string
  ): Promise<StorageBoard | null> {
    let query = `SELECT workspace_id, board_id, title, tags, graph FROM boards WHERE board_id = ?`;
    const params: (string | number)[] = [name];

    if (owner) {
      query += ` AND workspace_id = ?`;
      params.push(owner);
    }

    const stmt = this.db.prepare(query);
    const row: any = stmt.get(...params);

    if (!row) {
      return null;
    }

    return {
      name: row.board_id,
      owner: row.workspace_id,
      displayName: row.title,
      description: "", // Not stored
      tags: row.tags ? row.tags.split(",") : [],
      thumbnail: "", // Not stored
      graph: row.graph ? JSON.parse(row.graph) : blank(),
    };
  }

  async loadBoard({
    name,
    owner,
    requestingUserId = "",
  }: {
    name: string;
    owner?: string;
    requestingUserId?: string;
  }): Promise<StorageBoard | null> {
    const board = await this.#getBoard(name, owner);

    if (!board) {
      return null;
    }

    const mine = requestingUserId === board.owner;
    if (!mine && board.tags.includes("private")) {
      return null;
    }

    return board;
  }

  async listBoards(userId: string): Promise<StorageBoard[]> {
    const query = `
      SELECT workspace_id, board_id, title, tags, graph 
      FROM boards 
      WHERE workspace_id = ? OR tags LIKE '%published%'`;
    const stmt = this.db.prepare(query);
    const rows: any[] = stmt.all(userId);

    return rows.map((row) => ({
      name: row.board_id,
      owner: row.workspace_id,
      displayName: row.title,
      description: "",
      tags: row.tags ? row.tags.split(",") : [],
      thumbnail: "",
      graph: row.graph ? JSON.parse(row.graph) : blank(),
    }));
  }

  async createBoard(userId: string, name: string): Promise<void> {
    const board = await this.#getBoard(name, userId);
    if (board) {
      throw new InvalidRequestError(`Board ${name} already exists`);
    }

    const stmt = this.db.prepare(`
        INSERT INTO boards (workspace_id, board_id, title, tags, graph)
        VALUES (?, ?, ?, ?, ?)
      `);
    stmt.run(userId, name, name, "", JSON.stringify(blank()));
  }

  async updateBoard(board: StorageBoard): Promise<void> {
    const stmt = this.db.prepare(`
        UPDATE boards
        SET title = ?, tags = ?, graph = ?
        WHERE workspace_id = ? AND board_id = ?
      `);
    stmt.run(
      board.displayName,
      board.tags.join(","),
      JSON.stringify(board.graph),
      board.owner,
      board.name
    );
  }

  async upsertBoard(board: Readonly<StorageBoard>): Promise<StorageBoard> {
    const stmt = this.db.prepare(`
      INSERT INTO boards (workspace_id, board_id, title, tags, graph)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id, board_id)
      DO UPDATE SET title = excluded.title, tags = excluded.tags, graph = excluded.graph
    `);

    stmt.run(
      board.owner,
      board.name,
      board.displayName,
      board.tags.join(","),
      JSON.stringify(board.graph)
    );

    const newBoard = await this.#getBoard(board.name, board.owner);
    if (!newBoard) {
      throw new Error("Failed to upsert board");
    }
    return newBoard;
  }

  async deleteBoard(userId: string, boardName: string): Promise<void> {
    const stmt = this.db.prepare(`
        DELETE FROM boards
        WHERE workspace_id = ? AND board_id = ?
      `);
    stmt.run(userId, boardName);
  }

  async createUser(username: string, apiKey: string): Promise<void> {
    try {
      console.log("Creating user")
      // Check if the user already exists
      const checkStmt = this.db.prepare("SELECT api_key FROM users WHERE id = ?");
      const existingUser = checkStmt.get(username);
      console.log(existingUser)
      if (existingUser) {
        throw new Error(`Account ${username} already exists`);
      }

      // Insert new user
      const userInsertStmt = this.db.prepare(
        "INSERT INTO users (id, api_key) VALUES (?, ?)"
      );
      userInsertStmt.run(username, apiKey);

      // Insert workspace
      const wsInsertStmt = this.db.prepare(
        "INSERT INTO workspaces (id) VALUES (?)"
      );
      const result = wsInsertStmt.run(username);
      console.log(`Inserted ${result.changes} rows`)
    } catch (error: any) {
      console.error(error);
      throw error;
    }
  }
}
