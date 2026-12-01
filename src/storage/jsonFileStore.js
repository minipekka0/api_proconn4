/**
 * Persistence into one JSON file. Chosen instead of SQLite because it needs no native
 * compilation (works on Windows right after `npm install`) and the data of a school project is small.
 *
 *  - every write goes to a temporary file first and is then renamed → a crash never leaves half a file,
 *  - writes never overlap; when several saves are requested at once, only the newest content is written,
 *  - a broken file is moved aside (db.json.corrupt-<time>) instead of being overwritten.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const RENAME_RETRIES = 5; // Windows: an antivirus or indexer can hold the file for a moment (EPERM / EBUSY)

export class JsonFileStore {
  constructor(filePath, { logger = console } = {}) {
    this.filePath = filePath;
    this.logger = logger;
    this.writeQueue = Promise.resolve();
    this.nextWrite = null;
    this.latestContent = null;
  }

  /** @returns {Promise<object|null>} the saved value, or null when there is no file yet */
  async read() {
    let text;
    try {
      text = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    try {
      return JSON.parse(text);
    } catch (error) {
      const backupPath = `${this.filePath}.corrupt-${Date.now()}`;
      await fs.rename(this.filePath, backupPath);
      this.logger.error(`[storage] ${this.filePath} is not valid JSON (${error.message}); moved to ${backupPath}, starting empty`);
      return null;
    }
  }

  /** Saves the value. Resolves when content at least as new as this value is on disk. */
  write(value) {
    this.latestContent = JSON.stringify(value, null, 2);
    if (!this.nextWrite) {
      this.nextWrite = this.writeQueue.then(() => {
        this.nextWrite = null;
        return this.writeFile(this.latestContent);
      });
      this.writeQueue = this.nextWrite.catch(() => {});
    }
    return this.nextWrite;
  }

  async writeFile(content) {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.tmp`;
    await fs.writeFile(temporaryPath, content);
    for (let attempt = 1; ; attempt++) {
      try {
        await fs.rename(temporaryPath, this.filePath);
        return;
      } catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= RENAME_RETRIES) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
      }
    }
  }
}

/** Same interface, keeps everything in memory. Used by tests. */
export class MemoryStore {
  constructor(initialValue = null) {
    this.value = initialValue;
    this.writeCount = 0;
  }

  async read() {
    return this.value === null ? null : structuredClone(this.value);
  }

  async write(value) {
    this.value = structuredClone(value);
    this.writeCount += 1;
  }
}
