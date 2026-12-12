import pg from 'pg';

pg.types.setTypeParser(1082, (v) => v); // keep DATE as 'YYYY-MM-DD'

let pool;
export function getPool() {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    const local = /@(localhost|127\.0\.0\.1)/.test(url);
    pool = new pg.Pool({
      connectionString: url,
      max: 3,
      ssl: local ? false : { rejectUnauthorized: false },
    });
  }
  return pool;
}

export const query = async (sql, params) => (await getPool().query(sql, params)).rows;

export async function tx(fn) {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    const result = await fn(async (sql, params) => (await client.query(sql, params)).rows);
    await client.query('commit');
    return result;
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
}
