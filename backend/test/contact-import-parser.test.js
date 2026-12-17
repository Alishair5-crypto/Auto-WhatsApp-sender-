import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import {parseContactWorkbook,normalizeContactPhone,prepareContactImportBatch,validateContactUpload,normalizeBulkContactUpdate,summarizeContactImportWrite} from '../src/contact-import.js';

const workbookBuffer=(rows,bookType='xlsx',sheetName='Sheet1')=>{
  const workbook=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet(rows),sheetName);
  return XLSX.write(workbook,{type:'buffer',bookType});
};
const csvBuffer=rows=>Buffer.from(rows.map(row=>row.map(value=>String(value??'')).join(',')).join('\n'),'utf8');
const parse=(buffer,fileName,extra={})=>parseContactWorkbook(buffer,{fileName,...extra});

test('1 — owner XLSX: headerless single-column phone-only ten rows',()=>{
  const phones=Array.from({length:10},(_,i)=>String(923000000001+i));
  const result=parse(workbookBuffer(phones.map(phone=>[phone])),'Test Contacts - Sheet1 (1).xlsx',{groupDefault:'Leads',optedInDefault:true});
  assert.equal(result.total,10);
  assert.deepEqual(result.contacts.map(x=>x.phone),phones);
  assert.deepEqual(result.contacts.map(x=>x.name),phones);
  assert.ok(result.contacts.every(x=>x.group==='Leads'&&x.opted_in));
  assert.equal(result.mapping.phone,'Column A');
});

test('2 — XLSX header Name, Phone, Email',()=>{
  const result=parse(workbookBuffer([['Name','Phone','Email'],['Ayesha','923001234567','a@example.com']]),'details.xlsx');
  assert.equal(result.total,1);
  assert.deepEqual([result.contacts[0].name,result.contacts[0].phone,result.contacts[0].email],['Ayesha','923001234567','a@example.com']);
  assert.equal(result.mapping.email,'Column C');
});

test('3 — XLSX header Phone, Name reversed order',()=>{
  const result=parse(workbookBuffer([['Phone','Name'],['923001234567','Bilal']]),'reversed.xlsx');
  assert.deepEqual([result.contacts[0].phone,result.contacts[0].name],['923001234567','Bilal']);
});

test('4 — CSV headerless phone-only',()=>{
  const result=parse(csvBuffer([['923001234567'],['923009876543']]),'phones.csv',{fileMime:'text/csv'});
  assert.deepEqual(result.contacts.map(x=>x.phone),['923001234567','923009876543']);
  assert.equal(result.total,2);
});

test('5 — CSV header Mobile, Full Name and header aliases',()=>{
  const result=parse(csvBuffer([['Mobile','Full Name'],['03001234567','Sana']]),'people.csv',{fileMime:'text/csv'});
  assert.deepEqual([result.contacts[0].phone,result.contacts[0].name],['03001234567','Sana']);
  assert.equal(result.mapping.phone,'Column A');
});

test('6 — legacy XLS headered workbook',()=>{
  const result=parse(workbookBuffer([['Customer','Contact','Mail','Tag'],['Hassan','923001234567','h@example.com','VIP']],'biff8'),'legacy.xls',{fileMime:'application/vnd.ms-excel'});
  assert.deepEqual([result.contacts[0].name,result.contacts[0].phone,result.contacts[0].email,result.contacts[0].group],['Hassan','923001234567','h@example.com','VIP']);
});

test('7 — mixed Pakistani phone formats and numeric Excel cells normalize consistently',()=>{
  const result=parse(workbookBuffer([['Phone','Name'],['03001234567','A'],['+92 300 123 4567','B'],['92-300-1234567','C'],['(0300) 123-4567','D'],[923001234567,'E']]),'mixed.xlsx');
  assert.deepEqual(result.contacts.map(x=>normalizeContactPhone(x.phone)),Array(5).fill('923001234567'));
  assert.equal(result.contacts[4].phone,'923001234567');
});

test('8 — extra columns, blank rows, invalid row and in-file duplicate are accounted for',()=>{
  const result=parse(workbookBuffer([
    ['Name','Phone','Extra Unknown'],
    ['A','03001234567','ignore'],
    ['', '', ''],
    ['Duplicate','+92 300 123 4567','ignore'],
    ['Bad','not a phone','ignore'],
    ['B','923009876543','ignore']
  ]),'mixed-data.xlsx');
  assert.equal(result.total,4);
  const batch=prepareContactImportBatch(result.contacts);
  assert.equal(batch.valid.length,2);
  assert.equal(batch.inFileDuplicates,1);
  assert.equal(batch.invalid.length,1);
  assert.equal(batch.invalid[0].reason,'Invalid or empty phone');
});

test('headered legacy Name/Phone imports remain supported with email optional',()=>{
  const result=parse(workbookBuffer([['Name','Phone'],['Ayesha','923001234567']]),'legacy.xlsx');
  assert.equal(result.contacts[0].email,'');
  assert.equal(result.contacts[0].name,'Ayesha');
});

test('headerless multi-column data infers phone, email and name columns',()=>{
  const result=parse(workbookBuffer([
    ['Sara','sara@example.com','+92 300 123 4567'],
    ['Ali','ali@example.com','03001234567']
  ]),'unlabelled.xlsx');
  assert.deepEqual([result.contacts[0].name,result.contacts[0].email,normalizeContactPhone(result.contacts[0].phone)],['Sara','sara@example.com','923001234567']);
});

test('MIME/extension validation accepts browser variants and rejects mismatches',()=>{
  assert.equal(validateContactUpload('x.csv','text/csv').valid,true);
  assert.equal(validateContactUpload('x.xls','application/vnd.ms-excel').valid,true);
  assert.equal(validateContactUpload('x.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').valid,true);
  assert.equal(validateContactUpload('x.xlsx','text/csv').valid,false);
  assert.equal(validateContactUpload('x.exe','application/octet-stream').valid,false);
});

test('bulk contact updates accept only explicit consent booleans and bounded group strings',()=>{
  assert.deepEqual(normalizeBulkContactUpdate({opted_in:true,group:'  VIP  ',unexpected:'ignored'}),{opted_in:true,group:'VIP'});
  assert.deepEqual(normalizeBulkContactUpdate({opted_in:false,group:'x'.repeat(120)}),{opted_in:false,group:'x'.repeat(100)});
  assert.deepEqual(normalizeBulkContactUpdate({opted_in:'true',group:12,unexpected:true}),{});
});


test('imports default to opted-in unless a workbook explicitly marks a row opted-out',()=>{
  const defaulted=parse(workbookBuffer([['Name','Phone'],['Ayesha','923001234567']]),'default-consent.xlsx');
  assert.equal(defaulted.contacts[0].opted_in,true);
  const explicitOptOut=parse(workbookBuffer([['Name','Phone','Opt In'],['Bilal','923009876543','No']]),'explicit-optout.xlsx');
  assert.equal(explicitOptOut.contacts[0].opted_in,false);
  assert.equal(prepareContactImportBatch([{phone:'923001234567'}]).valid[0].opted,true);
  assert.equal(prepareContactImportBatch([{phone:'923001234567',opted_in:false}]).valid[0].opted,false);
});

test('database duplicate upserts are counted as skipped while preserving opt-in updates',()=>{
  assert.deepEqual(summarizeContactImportWrite([{was_inserted:true},{was_inserted:false},{was_inserted:false}],1),{imported:1,duplicates:3});
  assert.deepEqual(summarizeContactImportWrite([{was_inserted:true}],0),{imported:1,duplicates:0});
});
