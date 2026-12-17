import XLSX from 'xlsx';

const HEADER_ALIASES={
  phone:new Set(['phone','mobile','mobilenumber','phonenumber','number','whatsapp','contact','contactnumber','telephone','tel']),
  name:new Set(['name','fullname','customer','customername','contactname']),
  email:new Set(['email','mail','emailaddress']),
  group:new Set(['group','tag','category','groupname']),
  notes:new Set(['notes','note','comments']),
  opted_in:new Set(['optin','optedin','consent','consented'])
};
const normalizeHeader=value=>String(value??'').trim().toLowerCase().replace(/[^a-z]/g,'');
const cellText=value=>{
  if(value===null||value===undefined)return '';
  if(typeof value==='number'&&Number.isFinite(value))return Number.isInteger(value)?String(value):String(value);
  return String(value).trim();
};
export function normalizeContactPhone(value){
  let raw=cellText(value);
  if(!raw)return '';
  if(/[eE][+-]?\d+$/.test(raw)){
    const numeric=Number(raw);
    if(Number.isSafeInteger(numeric))raw=String(numeric);
  }
  let digits=raw.replace(/\D/g,'');
  if(digits.startsWith('0092'))digits=digits.slice(2);
  if(/^03\d{9}$/.test(digits))return '92'+digits.slice(1);
  if(/^3\d{9}$/.test(digits))return '92'+digits;
  if(/^923\d{9}$/.test(digits))return digits;
  return '';
}
function phoneLike(value){return Boolean(normalizeContactPhone(value))}
function columnLabel(index){let n=index+1,label='';while(n){const r=(n-1)%26;label=String.fromCharCode(65+r)+label;n=Math.floor((n-1)/26)}return label}

export function validateContactUpload(fileName,fileMime=''){
  const ext=String(fileName??'').toLowerCase().split('.').pop();
  const mime=String(fileMime??'').toLowerCase().split(';')[0].trim();
  const allowed={
    csv:new Set(['','text/csv','application/csv','text/plain','application/vnd.ms-excel','application/octet-stream']),
    xls:new Set(['','application/vnd.ms-excel','application/octet-stream','application/x-ole-storage']),
    xlsx:new Set(['','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/octet-stream','application/zip'])
  };
  if(!Object.hasOwn(allowed,ext))return {valid:false,error:'Please select CSV or Excel file only'};
  if(mime&&!allowed[ext].has(mime))return {valid:false,error:'File type does not match its .'+ext+' extension'};
  return {valid:true,extension:ext};
}

export function parseContactWorkbook(buffer,{fileName='contacts.xlsx',fileMime='',groupDefault='',optedInDefault=true}={}){
  const upload=validateContactUpload(fileName,fileMime);
  if(!upload.valid)throw new Error(upload.error);
  const workbook=XLSX.read(buffer,{type:'buffer',raw:true,cellText:false,cellNF:false});
  const sheet=workbook.Sheets[workbook.SheetNames[0]];
  if(!sheet)throw new Error('The selected file has no worksheet');
  const matrix=XLSX.utils.sheet_to_json(sheet,{header:1,defval:'',raw:true,blankrows:true});
  const rows=matrix.map((row,index)=>({row,index})).filter(item=>item.row.some(value=>cellText(value)!==''));
  if(rows.length>10000)throw new Error('File has more than 10,000 contacts, please split into 2 files');
  if(!rows.length)throw new Error('No contacts found in file');

  const first=rows[0].row;
  const headerKeys=first.map(normalizeHeader);
  const recognizedHeader=headerKeys.some(key=>Object.values(HEADER_ALIASES).some(set=>set.has(key)));
  const firstRowHasPhone=first.some(phoneLike);
  const hasHeader=recognizedHeader&&!firstRowHasPhone;
  const mapping={phone:-1,name:-1,email:-1,group:-1,notes:-1,opted_in:-1};
  if(hasHeader){
    for(let column=0;column<headerKeys.length;column++){
      const key=headerKeys[column];
      for(const [field,aliases] of Object.entries(HEADER_ALIASES)){
        if(aliases.has(key)&&mapping[field]===-1)mapping[field]=column;
      }
    }
  }else{
    const sample=rows.slice(0,Math.min(rows.length,100));
    const scores=first.map((_,column)=>({
      column,
      phones:sample.reduce((n,item)=>n+(phoneLike(item.row[column])?1:0),0),
      emails:sample.reduce((n,item)=>n+(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cellText(item.row[column]))?1:0),0)
    }));
    const phone=scores.filter(x=>x.phones>0).sort((a,b)=>b.phones-a.phones||a.column-b.column)[0];
    if(phone)mapping.phone=phone.column;
    const email=scores.filter(x=>x.emails>0&&x.column!==mapping.phone).sort((a,b)=>b.emails-a.emails||a.column-b.column)[0];
    if(email)mapping.email=email.column;
    const name=scores.find(x=>x.column!==mapping.phone&&x.column!==mapping.email);
    if(name)mapping.name=name.column;
    if(mapping.phone<0&&first.length===1)mapping.phone=0;
  }
  // A recognized header can omit a phone label; infer the phone column from its data rows.
  if(mapping.phone<0){
    const sample=rows.slice(hasHeader?1:0,hasHeader?101:100);
    const scores=first.map((_,column)=>({column,phones:sample.reduce((n,item)=>n+(phoneLike(item.row[column])?1:0),0)}));
    const phone=scores.filter(x=>x.phones>0).sort((a,b)=>b.phones-a.phones||a.column-b.column)[0];
    if(phone)mapping.phone=phone.column;
  }
  if(mapping.phone<0)throw new Error('Could not detect a phone-number column. Add a Phone/Mobile/Number header or include recognizable phone numbers.');

  const dataRows=rows.slice(hasHeader?1:0);
  const group=String(groupDefault??'').trim().slice(0,100);
  const defaultOptIn=optedInDefault===true||String(optedInDefault).toLowerCase()==='true'||String(optedInDefault)==='1';
  const contacts=dataRows.map(item=>{
    const get=field=>mapping[field]>=0?item.row[mapping[field]]:'';
    const phone=cellText(get('phone'));
    const name=cellText(get('name'))||normalizeContactPhone(phone)||phone;
    return {
      _row:item.index+1,name,phone,
      email:cellText(get('email')),
      group:cellText(get('group'))||group,
      notes:cellText(get('notes')),
      opted_in:cellText(get('opted_in'))===''?defaultOptIn:(get('opted_in')===true||['true','1','yes','y'].includes(cellText(get('opted_in')).toLowerCase()))
    };
  });
  const describe=field=>mapping[field]>=0?'Column '+columnLabel(mapping[field]):'Not detected';
  return {contacts,total:contacts.length,hasHeader,mapping:{phone:describe('phone'),name:describe('name'),email:describe('email'),group:describe('group'),notes:describe('notes'),opted_in:describe('opted_in')}};
}

export function prepareContactImportBatch(rows,offset=0){
  const valid=[],invalid=[],seen=new Set();let inFileDuplicates=0;
  for(const [index,row] of rows.entries()){
    const phone=normalizeContactPhone(row.phone);
    if(!phone){invalid.push({row:row._row||offset+index+1,name:String(row.name||''),phone:String(row.phone||''),reason:'Invalid or empty phone'});continue}
    if(seen.has(phone)){inFileDuplicates++;continue}
    seen.add(phone);
    const email=String(row.email||'').trim().slice(0,254);
    valid.push({name:String(row.name||phone).trim().slice(0,160)||phone,phone,email,group:String(row.group||'').slice(0,100),notes:String(row.notes||'').slice(0,1000),opted:row.opted_in===undefined?true:(row.opted_in===true||String(row.opted_in).toLowerCase()==='true'||String(row.opted_in)==='1')});
  }
  return {valid,invalid,inFileDuplicates};
}

export function normalizeBulkContactUpdate(input={}){
  const update={};
  if(typeof input.opted_in==='boolean')update.opted_in=input.opted_in;
  if(typeof input.group==='string')update.group=input.group.trim().slice(0,100);
  return update;
}

export function summarizeContactImportWrite(returnedRows=[],inFileDuplicates=0){
  const imported=returnedRows.filter(row=>row.was_inserted===true).length;
  return {imported,duplicates:returnedRows.length-imported+Number(inFileDuplicates||0)};
}
