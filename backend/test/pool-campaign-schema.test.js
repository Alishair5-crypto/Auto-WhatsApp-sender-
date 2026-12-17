import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';

const {Client}=pg;
test('pool campaign migration is repeat-safe and enforces tenant-safe item ownership', {skip:!process.env.DATABASE_URL}, async()=>{
  const schema='pool_migration_'+randomBytes(6).toString('hex');
  const client=new Client({connectionString:process.env.DATABASE_URL});
  await client.connect();
  try{
    await client.query('create schema '+schema);
    await client.query('set search_path to '+schema);
    await client.query('create table wa_clients(id bigint primary key)');
    await client.query('create table wa_contacts(id bigint primary key,client_id bigint not null references wa_clients(id))');
    await client.query('insert into wa_clients(id) values(1),(2)');
    await client.query('insert into wa_contacts(id,client_id) values(101,1),(202,2)');
    const seededContacts=await client.query('select id,client_id from wa_contacts where id in (101,202) order by id');
    assert.deepEqual(seededContacts.rows,[{id:'101',client_id:'1'},{id:'202',client_id:'2'}]);
    const migration=await readFile(new URL('../migrations/20261217_pool_campaign_phase1.sql',import.meta.url),'utf8');
    await client.query(migration);
    await client.query(migration);
    const defaults=await client.query('select count(*)::int total from wa_client_campaign_limits where total_cap=500');
    assert.equal(defaults.rows[0].total,2);
    const pool=await client.query(`insert into wa_campaign_pools(client_id,name,total_target,daily_target,next_run_at)
      values(1,'Tenant one',300,100,now()) returning id`);
    await client.query(`insert into wa_campaign_pool_items(pool_id,client_id,contact_id,sequence_no,phone,normalized_phone)
      values($1,1,101,1,'923001234567','923001234567')`,[pool.rows[0].id]);
    await assert.rejects(
      client.query(`insert into wa_campaign_pool_items(pool_id,client_id,contact_id,sequence_no,phone,normalized_phone)
        values($1,1,202,2,'923009876543','923009876543')`,[pool.rows[0].id]),
      error=>error.code==='23503'
    );
  }finally{
    await client.query('set search_path to public').catch(()=>{});
    await client.query('drop schema if exists '+schema+' cascade').catch(()=>{});
    await client.end();
  }
});

test('pool campaign DDL has one authoritative migration source',async()=>{
  const dashboard=await readFile(new URL('../src/client-dashboard.js',import.meta.url),'utf8');
  const migration=await readFile(new URL('../migrations/20261217_pool_campaign_phase1.sql',import.meta.url),'utf8');
  assert.match(dashboard,/poolCampaignMigration\s*=\s*await readFile\(new URL\('\.\.\/migrations\/20261217_pool_campaign_phase1\.sql'/);
  for(const table of ['wa_client_campaign_limits','wa_campaign_pools','wa_campaign_pool_items']){
    assert.doesNotMatch(dashboard,new RegExp('create table if not exists\\s+'+table,'i'));
    assert.match(migration,new RegExp('create table if not exists\\s+'+table,'i'));
  }
  assert.doesNotMatch(dashboard,/create unique index if not exists wa_contacts_id_client_uq/i);
  assert.match(migration,/create unique index if not exists wa_contacts_id_client_uq/i);
});
