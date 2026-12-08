import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { buildServer } from "../index";
import { DbaLead } from "../models/DbaLead";
import { Lead } from "../models/Lead";
import {
  DbaLeadCreateInput,
  DbaLeadStore,
  StoredDbaLead,
  dbaLeadRoutes,
} from "../routes/dbaLeads";

class InMemoryDbaLeadStore implements DbaLeadStore {
  readonly records: Array<DbaLeadCreateInput & { createdAt: Date }> = [];

  async findByIdempotencyKey(idempotencyKey: string): Promise<StoredDbaLead | null> {
    return this.records.find((r) => r.idempotency_key === idempotencyKey) ?? null;
  }

  async findRecentDuplicate(
    email: string,
    phoneNumber: string,
    since: Date
  ): Promise<StoredDbaLead | null> {
    return (
      this.records.find(
        (r) =>
          r.email === email &&
          r.phone_number === phoneNumber &&
          r.createdAt >= since
      ) ?? null
    );
  }

  async create(input: DbaLeadCreateInput): Promise<StoredDbaLead> {
    const record = { ...input, createdAt: new Date() };
    this.records.push(record);
    return record;
  }
}

async function createTestServer(store = new InMemoryDbaLeadStore()) {
  const server = Fastify({ logger: false });
  await server.register(dbaLeadRoutes, { store });
  await server.ready();
  return { server, store };
}

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    full_name: "Dr. Jane <Doe>",
    email: "Jane.Doe@Example.com",
    phone_country_code: "+44",
    phone_number: "7447 177-848",
    programme_interest: "Doctor of Business Administration (DBA)",
    institution_interest: "Kennedy University",
    privacy_acknowledged: true,
    marketing_opt_in: true,
    consent_status: "granted",
    utm_source: "google",
    gclid: "test-gclid-123",
    idempotency_key: "idem_1234567890",
    ...overrides,
  };
}

test("DbaLead uses a separate MongoDB collection from Lead", () => {
  assert.equal(DbaLead.collection.name, "learnifyops_dba_leads");
  assert.equal(Lead.collection.name, "leads");
  assert.notEqual(DbaLead.collection.name, Lead.collection.name);
});

test("POST /api/dba-leads creates a new lead and returns conversion_id", async () => {
  const { server, store } = await createTestServer();
  try {
    const res = await server.inject({
      method: "POST",
      url: "/api/dba-leads",
      payload: validPayload(),
    });

    assert.equal(res.statusCode, 201);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.equal(body.success, true);
    assert.equal(body.duplicate, false);
    assert.match(body.lead_id, /^lead_/);
    assert.match(body.conversion_id, /^dba_/);
    assert.equal(store.records.length, 1);
    assert.equal(store.records[0].full_name, "Dr. Jane Doe");
    assert.equal(store.records[0].email, "jane.doe@example.com");
    assert.equal(store.records[0].phone_number, "7447177848");
    assert.equal(store.records[0].phone, "+44 7447177848");
    assert.equal(store.records[0].gclid, "test-gclid-123");
  } finally {
    await server.close();
  }
});

test("POST /api/dba-leads strips ad click IDs unless advertising consent is granted", async () => {
  const { server, store } = await createTestServer();
  try {
    const res = await server.inject({
      method: "POST",
      url: "/api/dba-leads",
      payload: validPayload({
        consent_status: "essential_only",
        gclid: "should-not-persist",
        gbraid: "should-not-persist",
        wbraid: "should-not-persist",
      }),
    });

    assert.equal(res.statusCode, 201);
    assert.equal(store.records[0].gclid, null);
    assert.equal(store.records[0].gbraid, null);
    assert.equal(store.records[0].wbraid, null);
  } finally {
    await server.close();
  }
});

test("POST /api/dba-leads deduplicates repeated idempotency_key and 24h email+phone", async () => {
  const { server, store } = await createTestServer();
  try {
    const first = await server.inject({
      method: "POST",
      url: "/api/dba-leads",
      payload: validPayload({ idempotency_key: "idem_key_first_001" }),
    });
    assert.equal(first.statusCode, 201);
    const firstBody = first.json();

    const sameKey = await server.inject({
      method: "POST",
      url: "/api/dba-leads",
      payload: validPayload({ idempotency_key: "idem_key_first_001" }),
    });
    assert.equal(sameKey.statusCode, 200);
    assert.equal(sameKey.json().duplicate, true);
    assert.equal(sameKey.json().lead_id, firstBody.lead_id);
    assert.equal(sameKey.json().conversion_id, firstBody.conversion_id);

    const recentDup = await server.inject({
      method: "POST",
      url: "/api/dba-leads",
      payload: validPayload({ idempotency_key: "idem_key_second_002" }),
    });
    assert.equal(recentDup.statusCode, 200);
    assert.equal(recentDup.json().duplicate, true);
    assert.equal(recentDup.json().lead_id, firstBody.lead_id);
    assert.equal(store.records.length, 1);
  } finally {
    await server.close();
  }
});

test("POST /api/dba-leads rejects missing fields, unacknowledged privacy, and honeypot", async () => {
  const { server, store } = await createTestServer();
  try {
    const missing = await server.inject({
      method: "POST",
      url: "/api/dba-leads",
      payload: { email: "only@example.com" },
    });
    assert.equal(missing.statusCode, 400);

    const noPrivacy = await server.inject({
      method: "POST",
      url: "/api/dba-leads",
      payload: validPayload({ privacy_acknowledged: false }),
    });
    assert.equal(noPrivacy.statusCode, 400);

    const honeypot = await server.inject({
      method: "POST",
      url: "/api/dba-leads",
      payload: validPayload({ website_hp: "https://spam.invalid" }),
    });
    assert.equal(honeypot.statusCode, 400);
    assert.equal(store.records.length, 0);
  } finally {
    await server.close();
  }
});

test("buildServer allows DBA frontend and Brit Institute CORS origins and registers /api/dba-leads", async () => {
  const server = await buildServer();
  try {
    for (const origin of [
      "https://apply.learnifyops.com",
      "http://localhost:3005",
      "https://britinstitute.uk",
    ]) {
      const preflight = await server.inject({
        method: "OPTIONS",
        url: "/api/dba-leads",
        headers: {
          origin,
          "access-control-request-method": "POST",
        },
      });
      assert.equal(preflight.statusCode, 204);
      assert.equal(preflight.headers["access-control-allow-origin"], origin);
    }
  } finally {
    await server.close();
  }
});
