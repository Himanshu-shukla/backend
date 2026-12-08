import crypto from "node:crypto";
import { FastifyInstance } from "fastify";
import {
  DbaConsentStatus,
  DbaEmailNotifyStatus,
  DbaLead,
  DbaSyncStatus,
} from "../models/DbaLead";

export interface DbaLeadCreateInput {
  lead_id: string;
  full_name: string;
  email: string;
  phone_country_code: string;
  phone_number: string;
  phone: string;
  programme_interest: string;
  institution_interest: string | null;
  lead_source: string;
  lead_status: string;
  landing_page_url: string | null;
  referring_url: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_term: string | null;
  utm_content: string | null;
  gclid: string | null;
  gbraid: string | null;
  wbraid: string | null;
  consent_status: DbaConsentStatus;
  consent_timestamp: Date;
  privacy_policy_version: string;
  marketing_opt_in: boolean;
  idempotency_key: string;
  crm_sync_status: DbaSyncStatus;
  email_notify_status: DbaEmailNotifyStatus;
}

export interface StoredDbaLead {
  lead_id: string;
  full_name: string;
  email: string;
  phone_country_code: string;
  phone_number: string;
  phone?: string;
  programme_interest: string;
  institution_interest: string | null;
  lead_source: string;
  lead_status: string;
  consent_status: DbaConsentStatus;
  createdAt?: Date;
}

export interface DbaLeadStore {
  findByIdempotencyKey(idempotencyKey: string): Promise<StoredDbaLead | null>;
  findRecentDuplicate(email: string, phoneNumber: string, since: Date): Promise<StoredDbaLead | null>;
  create(input: DbaLeadCreateInput): Promise<StoredDbaLead>;
}

const VALID_CONSENT_STATUSES = new Set<DbaConsentStatus>(["granted", "denied", "essential_only"]);
const VALID_CRM_SYNC_STATUSES = new Set<DbaSyncStatus>(["PENDING", "SYNCED", "FAILED", "SKIPPED"]);
const VALID_EMAIL_NOTIFY_STATUSES = new Set<DbaEmailNotifyStatus>([
  "PENDING",
  "SENT",
  "FAILED",
  "SKIPPED",
]);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COUNTRY_CODE_REGEX = /^\+[1-9]\d{0,3}$/;
const PHONE_DIGITS_REGEX = /^\d{6,15}$/;

export function createDbaConversionId(leadId: string): string {
  return `dba_${crypto.createHash("sha256").update(leadId).digest("hex").slice(0, 18)}`;
}

function sanitizePlainText(value: unknown, maxLength = 500): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[<>]/g, "").trim().slice(0, maxLength);
  return cleaned || null;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

const mongooseDbaLeadStore: DbaLeadStore = {
  async findByIdempotencyKey(idempotencyKey: string) {
    return DbaLead.findOne({ idempotency_key: idempotencyKey }).lean<StoredDbaLead | null>();
  },
  async findRecentDuplicate(email: string, phoneNumber: string, since: Date) {
    return DbaLead.findOne({
      email,
      phone_number: phoneNumber,
      createdAt: { $gte: since },
    }).lean<StoredDbaLead | null>();
  },
  async create(input: DbaLeadCreateInput) {
    const created = await DbaLead.create(input);
    return created.toObject() as StoredDbaLead;
  },
};

export async function dbaLeadRoutes(
  fastify: FastifyInstance,
  options: { store?: DbaLeadStore } = {}
) {
  const store = options.store ?? mongooseDbaLeadStore;

  fastify.post("/api/dba-leads", async (request, reply) => {
    try {
      const body = (request.body && typeof request.body === "object"
        ? request.body
        : {}) as Record<string, unknown>;

      if (typeof body.website_hp === "string" && body.website_hp.trim().length > 0) {
        return reply.status(400).send({
          ok: false,
          success: false,
          code: "VALIDATION_ERROR",
          error: "Spam check failed.",
          message: "Spam check failed.",
        });
      }

      if (body.privacy_acknowledged !== undefined && body.privacy_acknowledged !== true) {
        return reply.status(400).send({
          ok: false,
          success: false,
          code: "VALIDATION_ERROR",
          error: "Privacy policy acknowledgement is required.",
          message:
            "Please acknowledge the Privacy Policy so our admissions team can process your enquiry.",
        });
      }

      const fullName = sanitizePlainText(body.full_name ?? body.fullName ?? body.name, 120);
      const rawEmail = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const phoneCountryCode =
        typeof body.phone_country_code === "string" ? body.phone_country_code.trim() : "";
      const rawPhoneNumber =
        typeof body.phone_number === "string"
          ? body.phone_number.trim().replace(/[\s\-().]/g, "")
          : "";
      const programmeInterest = sanitizePlainText(
        body.programme_interest ?? body.course,
        180
      );

      if (
        !fullName ||
        fullName.length < 2 ||
        !rawEmail ||
        !EMAIL_REGEX.test(rawEmail) ||
        !COUNTRY_CODE_REGEX.test(phoneCountryCode) ||
        !PHONE_DIGITS_REGEX.test(rawPhoneNumber) ||
        !programmeInterest
      ) {
        return reply.status(400).send({
          ok: false,
          success: false,
          code: "VALIDATION_ERROR",
          error:
            "Missing or invalid required fields: full_name, email, phone_country_code, phone_number, programme_interest",
          message: "Please review the highlighted fields and try again.",
        });
      }

      const rawIdempotencyKey =
        typeof body.idempotency_key === "string" ? body.idempotency_key.trim().slice(0, 120) : "";
      const idempotencyKey =
        rawIdempotencyKey.length >= 8
          ? rawIdempotencyKey
          : `idem_${crypto.randomUUID()}`;

      const existingByKey = await store.findByIdempotencyKey(idempotencyKey);
      if (existingByKey) {
        return reply.status(200).send({
          ok: true,
          success: true,
          lead_id: existingByKey.lead_id,
          conversion_id: createDbaConversionId(existingByKey.lead_id),
          duplicate: true,
          data: existingByKey,
        });
      }

      const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const recentDuplicate = await store.findRecentDuplicate(rawEmail, rawPhoneNumber, dayAgo);
      if (recentDuplicate) {
        return reply.status(200).send({
          ok: true,
          success: true,
          lead_id: recentDuplicate.lead_id,
          conversion_id: createDbaConversionId(recentDuplicate.lead_id),
          duplicate: true,
          data: recentDuplicate,
        });
      }

      const consentStatus: DbaConsentStatus = VALID_CONSENT_STATUSES.has(
        body.consent_status as DbaConsentStatus
      )
        ? (body.consent_status as DbaConsentStatus)
        : "essential_only";

      const crmSyncStatus: DbaSyncStatus = VALID_CRM_SYNC_STATUSES.has(
        body.crm_sync_status as DbaSyncStatus
      )
        ? (body.crm_sync_status as DbaSyncStatus)
        : "SKIPPED";

      const emailNotifyStatus: DbaEmailNotifyStatus = VALID_EMAIL_NOTIFY_STATUSES.has(
        body.email_notify_status as DbaEmailNotifyStatus
      )
        ? (body.email_notify_status as DbaEmailNotifyStatus)
        : "SKIPPED";

      const leadId = `lead_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
      const adIdsAllowed = consentStatus === "granted";

      const record: DbaLeadCreateInput = {
        lead_id: leadId,
        full_name: fullName,
        email: rawEmail,
        phone_country_code: phoneCountryCode,
        phone_number: rawPhoneNumber,
        phone: `${phoneCountryCode} ${rawPhoneNumber}`,
        programme_interest: programmeInterest,
        institution_interest: sanitizePlainText(body.institution_interest, 120),
        lead_source:
          sanitizePlainText(body.lead_source, 120) || "DBA Google Ads Landing Page",
        lead_status: sanitizePlainText(body.lead_status, 60) || "New",
        landing_page_url: sanitizePlainText(body.landing_page_url, 500),
        referring_url: sanitizePlainText(body.referring_url, 500),
        utm_source: sanitizePlainText(body.utm_source, 120),
        utm_medium: sanitizePlainText(body.utm_medium, 120),
        utm_campaign: sanitizePlainText(body.utm_campaign, 180),
        utm_term: sanitizePlainText(body.utm_term, 180),
        utm_content: sanitizePlainText(body.utm_content, 180),
        gclid: adIdsAllowed ? sanitizePlainText(body.gclid, 180) : null,
        gbraid: adIdsAllowed ? sanitizePlainText(body.gbraid, 180) : null,
        wbraid: adIdsAllowed ? sanitizePlainText(body.wbraid, 180) : null,
        consent_status: consentStatus,
        consent_timestamp: new Date(),
        privacy_policy_version:
          sanitizePlainText(body.privacy_policy_version, 60) || "2026.1-draft",
        marketing_opt_in: Boolean(body.marketing_opt_in),
        idempotency_key: idempotencyKey,
        crm_sync_status: crmSyncStatus,
        email_notify_status: emailNotifyStatus,
      };

      let created: StoredDbaLead;
      try {
        created = await store.create(record);
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          const raceExisting = await store.findByIdempotencyKey(idempotencyKey);
          if (raceExisting) {
            return reply.status(200).send({
              ok: true,
              success: true,
              lead_id: raceExisting.lead_id,
              conversion_id: createDbaConversionId(raceExisting.lead_id),
              duplicate: true,
              data: raceExisting,
            });
          }
        }
        throw err;
      }

      return reply.status(201).send({
        ok: true,
        success: true,
        lead_id: created.lead_id,
        conversion_id: createDbaConversionId(created.lead_id),
        duplicate: false,
        data: created,
      });
    } catch (error) {
      request.log.error(error);
      return reply.status(500).send({
        ok: false,
        success: false,
        code: "INTERNAL_ERROR",
        error: "Internal Server Error",
        message: "Failed to persist DBA lead.",
      });
    }
  });
}
