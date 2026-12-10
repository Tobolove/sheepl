// Test stand-in for Cloudflare D1, backed by Node's built-in SQLite.
//
// It implements the part of the D1 API the Worker uses (prepare, bind, run, all, first,
// batch) on a real SQLite database created from the real migration files, so the SQL the
// Worker sends is executed for real, RETURNING and numbered parameters included.
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

/**
 * One prepared statement with its bound parameters, shaped like D1's statement object.
 */
class TestStatement {
  /**
   * @param {DatabaseSync} db - The SQLite database.
   * @param {string} sql - SQL text with `?1`, `?2`, … placeholders.
   * @param {unknown[]} [params] - Values for the placeholders, in order.
   */
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  /**
   * Binds parameter values, like D1's `bind`. Returns a new statement, as D1 does.
   *
   * @param {...unknown} params - Values for `?1`, `?2`, ….
   * @returns {TestStatement} The bound statement.
   */
  bind(...params) {
    return new TestStatement(this.db, this.sql, params);
  }

  /**
   * Executes the statement synchronously and builds a D1-style result.
   *
   * @returns {{success: true, results: object[], meta: {changes: number}}} Rows returned
   *          (for SELECT or RETURNING) and the number of changed rows.
   */
  execute() {
    const results = this.db.prepare(this.sql).all(...this.params);
    const { changes } = this.db.prepare('SELECT changes() AS changes').get();
    return { success: true, results, meta: { changes } };
  }

  /**
   * Runs the statement, like D1's `run`.
   *
   * @returns {Promise<object>} The D1-style result.
   */
  async run() {
    return this.execute();
  }

  /**
   * Runs the statement and returns all rows, like D1's `all`.
   *
   * @returns {Promise<object>} The D1-style result with `results`.
   */
  async all() {
    return this.execute();
  }

  /**
   * Runs the statement and returns the first row, like D1's `first`.
   *
   * @returns {Promise<object | null>} The first row, or null if there is none.
   */
  async first() {
    return this.execute().results[0] ?? null;
  }
}

/**
 * Creates an in-memory database with all migrations applied.
 *
 * @returns {{prepare: (sql: string) => TestStatement,
 *           batch: (statements: TestStatement[]) => Promise<object[]>,
 *           raw: DatabaseSync, fail: boolean}} A D1 stand-in. `raw` gives tests direct
 *          access for setup and checks; setting `fail` makes every query throw, to test
 *          how the Worker handles database outages.
 */
export function createTestD1() {
  const raw = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS).filter(name => name.endsWith('.sql')).sort()) {
    raw.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }

  const d1 = {
    raw,
    fail: false,

    /**
     * Prepares a statement, like D1's `prepare`.
     *
     * @param {string} sql - SQL text.
     * @returns {TestStatement} The statement.
     * @throws {Error} If `fail` is set.
     */
    prepare(sql) {
      if (d1.fail) throw new Error('D1 is down (test)');
      return new TestStatement(raw, sql);
    },

    /**
     * Runs several statements in one transaction, like D1's `batch`. If one fails, all
     * are rolled back.
     *
     * @param {TestStatement[]} statements - Bound statements.
     * @returns {Promise<object[]>} One D1-style result per statement.
     */
    async batch(statements) {
      raw.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.execute());
        raw.exec('COMMIT');
        return results;
      } catch (error) {
        raw.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return d1;
}
