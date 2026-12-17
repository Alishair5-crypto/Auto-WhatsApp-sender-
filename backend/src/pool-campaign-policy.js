const PKT='Asia/Karachi';
export function poolWindowState(now=new Date()) {
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone:PKT,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const value=Object.fromEntries(parts.map(x=>[x.type,x.value]));
  const y=Number(value.year),m=Number(value.month),d=Number(value.day),hour=Number(value.hour),minute=Number(value.minute);
  const localMinutes=hour*60+minute;
  const inside=localMinutes>=540&&localMinutes<1080;
  const startDay=localMinutes<540?d:(localMinutes>=1080?d+1:d);
  const startDate=new Date(Date.UTC(y,m-1,startDay,4,0,0));
  return {inside,timezone:PKT,nextRunAt:inside?new Date(now):startDate};
}
export function validatePoolTargets({totalTarget,dailyTarget,cap,allocated}) {
  if(!Number.isSafeInteger(totalTarget)||totalTarget<1)return 'Total campaign target must be a positive whole number';
  if(!Number.isSafeInteger(dailyTarget)||dailyTarget<1||dailyTarget>totalTarget)return 'Daily target must be a positive whole number no greater than the campaign total';
  if(!Number.isSafeInteger(cap)||cap<1||!Number.isSafeInteger(allocated)||allocated<0)return 'Campaign cap configuration is invalid';
  if(allocated+totalTarget>cap)return 'Client campaign cap exceeded; reduce the target or ask Admin to increase the cap';
  return null;
}
