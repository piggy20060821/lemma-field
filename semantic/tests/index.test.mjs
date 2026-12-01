import test, {before} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {compareSources, compute, migrateLegacy, replay} from '../compute.mjs';
import {legacyVersion, sameClass, version} from '../index.mjs';
import {readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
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

const leftFile=fileURLToPath(new URL('PortableLeft.lean',import.meta.url));
const rightFile=fileURLToPath(new URL('PortableRight.lean',import.meta.url));
const leftName='LFBridge.forward', rightName='LFBridge.reverse', transit='LFBridge.transit';
let portable;
function portableRows() {
  return portable ??= {
    left:compute(leftFile,[leftName,transit]).declarations,
    right:compute(rightFile,[rightName,transit]).declarations,
  };
}

test('unrelated source edits, new declaration names and renamed universes preserve the exact local closure',()=>{
  const {left,right}=portableRows(), a=left[leftName], b=right[rightName];
  assert.ok(sameClass(a,b));
  assert.equal(a.version,version);
  assert.notEqual(a.certificate.challengeSha256,b.certificate.challengeSha256);
  assert.notEqual(a.certificate.sourceTypeSha256,b.certificate.sourceTypeSha256);
  const complete=JSON.parse(a.canonical)[4];
  assert.deepEqual(complete.map(entry=>entry[1]),['LFBridge.carry','LFBridge.core','LFBridge.layer']);
  assert.equal(complete[0][2],1);
  assert.ok(complete.every(x=>x[0]==='safe-def' && x.length===6));
  assert.ok(sameClass(left[transit],right[transit]));
  assert.equal(left[transit].certificate.sourceTypeSha256,right[transit].certificate.sourceTypeSha256);
  assert.equal(replay(leftFile,left[transit]).accepted,true);
  assert.throws(()=>replay(rightFile,left[transit]),/provenance/);
});

test('changing only a transitive body splits the class even with false equal index and scope digests',()=>{
  const dir=mkdtempSync(join(tmpdir(),'lemmafield-transitive-'));
  try {
    const source=join(dir,'Changed.lean');
    writeFileSync(source,readFileSync(rightFile,'utf8').replace('z + 1','z + 2'));
    const original=portableRows().right[transit], changed=compute(source,[transit]).declarations[transit];
    assert.ok(original && changed);
    const a=JSON.parse(original.canonical), b=JSON.parse(changed.canonical);
    assert.deepEqual(a.slice(0,4),b.slice(0,4));
    assert.equal(a[4][1][1],'LFBridge.layer');
    assert.deepEqual(a[4][1],b[4][1]);
    assert.equal(a[4][0][1],'LFBridge.core');
    assert.notDeepEqual(a[4][0][5],b[4][0][5]);
    assert.ok(!sameClass(original,{...changed, hash:original.hash, scope:original.scope}));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('original archived v1 keys replay byte-for-byte and never cross v2 class boundaries',()=>{
  const seed=JSON.parse(readFileSync(new URL('../seed-index-v1.json',import.meta.url),'utf8'));
  const challenge=fileURLToPath(new URL('../../seed/Challenge.lean',import.meta.url));
  assert.deepEqual(compute(challenge,Object.keys(seed.declarations),undefined,legacyVersion),seed);
  const name='Lemmafield.Automata.run_append', old=seed.declarations[name];
  assert.equal(replay(challenge,old).accepted,true);
  const current=JSON.parse(readFileSync(new URL('../seed-index.json',import.meta.url),'utf8')).declarations[name];
  assert.ok(!sameClass(old,{...current,hash:old.hash,canonical:old.canonical}));
  const migration=migrateLegacy(challenge,old);
  assert.equal(migration.previous.hash,old.hash);
  assert.deepEqual(migration.current,current);
});

test('Lean checks the composed Iff for two independently compiled closed propositions',()=>{
  const result=compareSources(leftFile,leftName,rightFile,rightName);
  assert.equal(result.matched,true);
  assert.equal(result.kernelChecked,true);
  assert.notEqual(result.sources[0].challengeSha256,result.sources[1].challengeSha256);
  assert.equal(result.hash,portableRows().left[leftName].hash);
});

test('safe definitions bind reduction hints while unsupported dependencies fail closed',()=>{
  const dir=mkdtempSync(join(tmpdir(),'lemmafield-trust-'));
  try {
    const file=join(dir,'Kinds.lean');
    const src=`import Init
def key : Nat := 1
theorem keyClaim : key = key := rfl
axiom externalFact : Nat
noncomputable def axiomLayer : Nat := externalFact
theorem axiomClaim : axiomLayer = axiomLayer := rfl
def placeholder : Nat := by sorry
theorem placeholderClaim : placeholder = placeholder := rfl
opaque hidden : Nat := 1
theorem hiddenClaim : hidden = hidden := rfl
unsafe def rawNumber : Nat := 7
unsafe axiom unsafeClaim : rawNumber = rawNumber
partial def spin (n : Nat) : Nat := spin n
theorem partialClaim : spin 1 = spin 1 := rfl
structure Payload where
  index : Nat
theorem localTypeClaim (p : Payload) : p.index = p.index := rfl
`;
    writeFileSync(file,src);
    const names=['keyClaim','axiomClaim','placeholderClaim','hiddenClaim','unsafeClaim','partialClaim','localTypeClaim'];
    const rows=compute(file,names).declarations;
    assert.ok(rows.keyClaim);
    for (const n of names.slice(1)) assert.equal(rows[n],null,n);
    writeFileSync(file,src.replace('def key :','abbrev key :'));
    const abbrev=compute(file,['keyClaim']).declarations.keyClaim;
    assert.ok(abbrev);
    const regularKey=JSON.parse(rows.keyClaim.canonical), abbrevKey=JSON.parse(abbrev.canonical);
    assert.deepEqual(regularKey.slice(0,4),abbrevKey.slice(0,4));
    assert.deepEqual(regularKey[4][0].slice(4),abbrevKey[4][0].slice(4));
    assert.notDeepEqual(regularKey[4][0][3],abbrevKey[4][0][3]);
    assert.ok(!sameClass(rows.keyClaim,abbrev));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('a reviewed FieldDeps theorem can support a pure statement while foreign types and definitions withhold v2',()=>{
  const dir=mkdtempSync(join(tmpdir(),'lemmafield-foreign-'));
  try {
    const parent='import Init\nnamespace Parent\nstructure Cell where\n  count : Nat\ndef number : Nat := 43\ntheorem established : True := trivial\nend Parent\n';
    const hash=createHash('sha256').update(parent).digest('hex');
    const relative='FieldDeps/D'+hash, module=relative.replace('/','.');
    mkdirSync(join(dir,'FieldDeps'));
    writeFileSync(join(dir,relative+'.lean'),parent);
    const lean=args=>execFileSync('lean',args,{cwd:dir,encoding:'utf8',timeout:45000,
      env:{PATH:process.env.PATH,HOME:process.env.HOME,ELAN_HOME:process.env.ELAN_HOME,
        ELAN_TOOLCHAIN:'leanprover/lean4:v4.35.0',LEAN_PATH:dir}});
    lean(['-o',relative+'.olean',relative+'.lean']);
    writeFileSync(join(dir,'Challenge.lean'),`import ${module}
def localNumber : Nat := Parent.number
theorem direct (v : Parent.Cell) : v = v := rfl
theorem projection (v : Parent.Cell) : v.count = v.count := rfl
theorem indirect : localNumber = localNumber := rfl
theorem unaffected : True := Parent.established
`);
    const computeFile=fileURLToPath(new URL('../compute.mjs',import.meta.url));
    const file=join(dir,'Challenge.lean'), names=['direct','projection','indirect','Parent.established','unaffected'];
    const ambient={PATH:process.env.PATH,HOME:process.env.HOME,ELAN_HOME:process.env.ELAN_HOME,LEAN_PATH:dir};
    const invoke=(args,env,input)=>spawnSync(process.execPath,[computeFile,...args],
      {cwd:dir,encoding:'utf8',timeout:45_000,env,input});
    const withoutReview=invoke([file,...names],ambient);
    assert.notEqual(withoutReview.status,0);
    assert.match(withoutReview.stderr,/FieldDeps/);
    // The reviewed library cannot shadow a pinned package, even if it contains the same root name.
    mkdirSync(join(dir,'Init'));
    const trusted={...ambient,LEMMAFIELD_REVIEWED_LIB:dir};
    const result=invoke([file,...names],trusted);
    assert.equal(result.status,0,result.stderr);
    const rows=JSON.parse(result.stdout).declarations;
    assert.deepEqual(names.slice(0,-1).map(n=>rows[n]),[null,null,null,null]);
    assert.equal(rows.unaffected.version,version);
    assert.deepEqual(JSON.parse(rows.unaffected.canonical)[4],[]);
    const receipt=invoke(['--replay',file],trusted,JSON.stringify(rows.unaffected));
    assert.equal(receipt.status,0,receipt.stderr);
    assert.equal(JSON.parse(receipt.stdout).accepted,true);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
