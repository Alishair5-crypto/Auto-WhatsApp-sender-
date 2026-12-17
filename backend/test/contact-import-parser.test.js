import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { parseContactWorkbook } from '../src/client-dashboard.js';

test('headerless single-column phone-only XLSX imports all ten rows with form defaults', () => {
  // Exact workbook shape: Sheet1, one column, ten phone values, and no header row.
  const phones=Array.from({length:10},(_,index)=>String(923000000001+index));
  const workbook=XLSX.utils.book_new();
  const sheet=XLSX.utils.aoa_to_sheet(phones.map(phone=>[phone]));
  XLSX.utils.book_append_sheet(workbook,sheet,'Sheet1');
  const bytes=XLSX.write(workbook,{type:'buffer',bookType:'xlsx'});
  const parsed=parseContactWorkbook(bytes,{groupDefault:'Imported Group',optedInDefault:true});
  assert.equal(parsed.total,10);
  assert.equal(parsed.contacts.length,10);
  assert.deepEqual(parsed.contacts.map(row=>row.phone),phones);
  assert.deepEqual(parsed.contacts.map(row=>row.name),phones);
  assert.ok(parsed.contacts.every(row=>row.email===''));
  assert.ok(parsed.contacts.every(row=>row.group==='Imported Group'));
  assert.ok(parsed.contacts.every(row=>row.opted_in===true));
  assert.deepEqual(parsed.contacts.map(row=>row._row),[1,2,3,4,5,6,7,8,9,10]);
});

test('headered contact workbooks remain supported and email stays optional', () => {
  const workbook=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([
    ['Name','Phone'],['Ayesha','923001234567']
  ]),'Sheet1');
  const bytes=XLSX.write(workbook,{type:'buffer',bookType:'xlsx'});
  const parsed=parseContactWorkbook(bytes);
  assert.equal(parsed.total,1);
  assert.equal(parsed.contacts[0].name,'Ayesha');
  assert.equal(parsed.contacts[0].phone,'923001234567');
  assert.equal(parsed.contacts[0].email,'');
  assert.equal(parsed.contacts[0].opted_in,false);
});
