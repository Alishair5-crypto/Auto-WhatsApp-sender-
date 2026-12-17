import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { campaignSummaryLateral, deriveCampaignStatus } from '../src/client-dashboard.js';

const { Pool } = pg;

test('campaign list and report share recipient aggregation and derive partial status', {
  skip: !process.env.DATABASE_URL
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const db = await pool.connect();
  try {
    await db.query(`
      create temporary table wa_contacts(id bigint primary key,client_id bigint,opted_in boolean);
      create temporary table wa_campaigns(id bigint primary key,client_id bigint,contact_ids bigint[]);
      create temporary table wa_campaign_messages(
        id bigint generated always as identity primary key,campaign_id bigint,client_id bigint,
        contact_id bigint,status text
      );
      insert into wa_contacts(id,client_id,opted_in) values
        (101,77,true),(102,77,true),(103,77,true),(104,77,true),(105,77,true);
      insert into wa_campaigns(id,client_id,contact_ids) values(501,77,array[101,102,103,104,105]::bigint[]);
      insert into wa_campaign_messages(campaign_id,client_id,contact_id,status) values
        (501,77,101,'delivered'),(501,77,102,'delivered'),(501,77,103,'delivered'),
        (501,77,104,'read'),(501,77,105,'failed');
    `);
    const listResult = await db.query(
      `select campaign_summary.* from wa_campaigns c ${campaignSummaryLateral('$1')} where c.id=$2 and c.client_id=$1`,
      [77, 501]
    );
    const reportResult = await db.query(
      `select campaign_summary.* from wa_campaigns c ${campaignSummaryLateral('$2')} where c.id=$1 and c.client_id=$2`,
      [501, 77]
    );
    const expected = { total: 5, sent: 4, failed: 1, delivered: 4, read: 1, pending: 0 };
    assert.deepEqual(listResult.rows[0], expected);
    assert.deepEqual(reportResult.rows[0], expected);
    assert.equal(deriveCampaignStatus('queued', listResult.rows[0]), 'partial');
    assert.equal(deriveCampaignStatus('queued', reportResult.rows[0]), 'partial');
  } finally {
    db.release();
    await pool.end();
  }
});

test('campaign status preserves queued/scheduled before execution and sending while active', () => {
  const summary = { total: 5, sent: 0, delivered: 0, failed: 0, pending: 5 };
  assert.equal(deriveCampaignStatus('queued', summary), 'queued');
  assert.equal(deriveCampaignStatus('scheduled', summary), 'scheduled');
  assert.equal(deriveCampaignStatus('sending', summary), 'sending');
});

test('campaign status resolves all-failed and all-success terminal audiences', () => {
  assert.equal(deriveCampaignStatus('queued', { total: 5, sent: 0, delivered: 0, failed: 5, pending: 0 }), 'failed');
  assert.equal(deriveCampaignStatus('queued', { total: 5, sent: 5, delivered: 5, failed: 0, pending: 0 }), 'completed');
});
