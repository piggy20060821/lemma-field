import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
const migrations=new URL('../drizzle/',import.meta.url);
const files=readdirSync(migrations).filter(name=>/^\d+.*\.sql$/.test(name)).sort();
export function openDatabase(filename=':memory:') {
  const sqlite=new DatabaseSync(filename);
  sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
  sqlite.exec('CREATE TABLE IF NOT EXISTS local_migrations(name TEXT PRIMARY KEY) WITHOUT ROWID');
  for (const file of files) {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      if (!sqlite.prepare('SELECT 1 FROM local_migrations WHERE name=?').get(file)) {
        sqlite.exec(readFileSync(new URL(file,migrations),'utf8'));
        sqlite.prepare('INSERT INTO local_migrations VALUES(?)').run(file);
      }
      sqlite.exec('COMMIT');
    } catch(error) {sqlite.exec('ROLLBACK');throw error;}
  }
  // D1-compatible adapter for local execution. Each batch is one SQLite transaction.
  function prepare(sql,args=[]) {
    const run=()=>{
      const stmt=sqlite.prepare(sql);
      if (stmt.columns().length) return {results:stmt.all(...args),meta:{changes:0}};
      const result=stmt.run(...args);
      return {results:[],meta:{changes:Number(result.changes)}};
    };
    return {bind:(...values)=>prepare(sql,values), first:()=>sqlite.prepare(sql).get(...args)??null,
      all:run,run};
  }
  const binding={prepare,batch(statements) {
    sqlite.exec('BEGIN IMMEDIATE');
    try {const results=statements.map(statement=>statement.run());sqlite.exec('COMMIT');return results;}
    catch(error) {sqlite.exec('ROLLBACK');throw error;}
  }};
  return {binding,sqlite,close:()=>sqlite.close()};
}

