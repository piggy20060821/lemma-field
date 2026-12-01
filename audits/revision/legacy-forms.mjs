import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDatabase as beforeDb} from './baseline/tools/local-db.mjs';
import {openDatabase as afterDb} from './candidate/tools/local-db.mjs';
import before from './baseline/dist/server/index.js';
import after from './candidate/dist/server/index.js';
const path=join(mkdtempSync(join(tmpdir(),'legacy-forms-')),'db.sqlite');
async function read(worker,db,route){const r=await worker.fetch(new Request('https://local.invalid/api/v1/'+route),{DB:db.binding});assert.equal(r.status,200);return r.json();}
let db=beforeDb(path);const route='records/lf-t-0004/forms',original=(await read(before,db,route)).forms;
db.close();db=afterDb(path);
const now=(await read(after,db,route)).forms;
assert.equal(original.length,1);assert.deepEqual(now.filter(x=>x.version==='lf-struct-v1'),original);assert.equal(now.filter(x=>x.version==='lf-struct-v2').length,1);
const eq=await read(after,db,'equivalence?id=lf-t-0005');assert.equal(eq.canonical,'lf-t-0004');assert.equal(eq.signatures.length,2);
console.log('existing stored v1 signature and witness byte-equivalent at API, v2 added, representative preserved');db.close();
