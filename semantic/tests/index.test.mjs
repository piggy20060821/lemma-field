import test, {before} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {compute} from '../compute.mjs';
import {sameClass} from '../index.mjs';
import {readFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const fixture=fileURLToPath(new URL('Shapes.lean',import.meta.url));
const qualified=n=>'LFShapeTest.'+n;
const names='treesA treesB changed repeated dependentA dependentB dependentC shadowA shadowB changedInner manyBinders emptyTel polyA polyB'.split(' ');
let data;
before(()=>{ data=compute(fixture,names.map(qualified)).declarations; });
const record=name=>data[qualified(name)];

test('binder permutation, equality symmetry and conjunction AC share a checked class',()=>{
  const a=record('treesA'), b=record('treesB');
  assert.ok(a && b);
  assert.ok(sameClass(a,b));
  assert.notEqual(a.certificate.sourceTypeSha256,b.certificate.sourceTypeSha256);
});
test('different connective and changed multiplicity remain distinct',()=>{
  assert.ok(record('changed') && record('repeated'));
  assert.ok(!sameClass(record('treesA'),record('changed')));
  assert.ok(!sameClass(record('treesA'),record('repeated')));
});
test('legal reorderings preserve dependencies and a changed domain stays distinct',()=>{
  assert.ok(record('dependentC'));
  assert.ok(sameClass(record('dependentA'),record('dependentB')));
  assert.ok(!sameClass(record('dependentA'),record('dependentC')));
});
test('nested binders keep their own reference depth',()=>{
  assert.ok(record('changedInner'));
  assert.ok(sameClass(record('shadowA'),record('shadowB')));
  assert.ok(!sameClass(record('shadowA'),record('changedInner')));
});
test('empty telescope and renamed universe parameters are supported',()=>{
  assert.ok(record('emptyTel'));
  assert.ok(sameClass(record('polyA'),record('polyB')));
});
test('forced hash collision does not merge distinct exact canonical forms',()=>{
  const a=record('treesA'), b=record('changed');
  assert.ok(!sameClass(a,{...b,hash:a.hash}));
});
test('an exhausted symmetry-search budget leaves the theorem independently citable',()=>{
  assert.equal(record('manyBinders'),null);
});
test('published reference records can be regenerated exactly',()=>{
  const seed=new URL('../seed-index.json',import.meta.url);
  const original=JSON.parse(readFileSync(seed,'utf8'));
  const challenge=fileURLToPath(new URL('../../seed/Challenge.lean',import.meta.url));
  assert.deepEqual(compute(challenge,Object.keys(original.declarations)),original);
  const eq=original.declarations;
  assert.ok(sameClass(eq['Lemmafield.Euclid.gcd_reduction'],eq['Lemmafield.Euclid.gcd_reduction_reverse']));
});
test('distinct meanings for a custom constant with the same name are kept apart',()=>{
  const dir=mkdtempSync(join(tmpdir(),'lemmafield-scope-'));
  try {
    const file=join(dir,'Challenge.lean');
    function indexWith(n) {
      writeFileSync(file,'import Init\ndef sameName : Nat := '+n+'\naxiom testMeaning : sameName = 0\n');
      return compute(file,['testMeaning']).declarations.testMeaning;
    }
    const a=indexWith(0), b=indexWith(1);
    assert.ok(a && b);
    assert.notEqual(a.scope,b.scope);
    assert.ok(!sameClass(a,b));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('the kernel checker rejects a witness which moves variables out of scope or flips a proposition',()=>{
  const a=record('dependentA'), b=record('treesA');
  const badA={...a.witness, order:[4,3,2,1,0]};
  const badB={...b.witness, leaves:b.witness.leaves.map(x=>({...x,flip:true}))};
  const rows=compute(fixture,[a.name,b.name],{[a.name]:badA,[b.name]:badB}).declarations;
  assert.equal(rows[a.name],null);
  assert.equal(rows[b.name],null);
});
