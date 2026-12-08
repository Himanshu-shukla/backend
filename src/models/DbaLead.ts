import mongoose, { Document, Schema } from "mongoose";

export type DbaConsentStatus = "granted" | "denied" | "essential_only";
export type DbaSyncStatus = "PENDING" | "SYNCED" | "FAILED" | "SKIPPED";
export type DbaEmailNotifyStatus = "PENDING" | "SENT" | "FAILED" | "SKIPPED";

export interface IDbaLead extends Document {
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
  createdAt: Date;
  updatedAt: Date;
}

const DbaLeadSchema = new Schema<IDbaLead>(
  {
    lead_id: { type: String, required: true, unique: true, index: true },
    full_name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, index: true },
    phone_country_code: { type: String, required: true, trim: true },
    phone_number: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    programme_interest: { type: String, required: true, trim: true },
    institution_interest: { type: String, default: null },
    lead_source: { type: String, required: true, default: "DBA Google Ads Landing Page" },
    lead_status: { type: String, required: true, default: "New", index: true },
    landing_page_url: { type: String, default: null },
    referring_url: { type: String, default: null },
    utm_source: { type: String, default: null },
    utm_medium: { type: String, default: null },
    utm_campaign: { type: String, default: null },
    utm_term: { type: String, default: null },
    utm_content: { type: String, default: null },
    gclid: { type: String, default: null },
    gbraid: { type: String, default: null },
    wbraid: { type: String, default: null },
    consent_status: {
      type: String,
      enum: ["granted", "denied", "essential_only"],
      required: true,
      default: "essential_only",
    },
    consent_timestamp: { type: Date, required: true, default: Date.now },
    privacy_policy_version: { type: String, required: true, default: "2026.1-draft" },
    marketing_opt_in: { type: Boolean, default: false },
    idempotency_key: { type: String, required: true, unique: true, index: true },
    crm_sync_status: {
      type: String,
      enum: ["PENDING", "SYNCED", "FAILED", "SKIPPED"],
      default: "SKIPPED",
    },
    email_notify_status: {
      type: String,
      enum: ["PENDING", "SENT", "FAILED", "SKIPPED"],
      default: "SKIPPED",
    },
  },
  {
    collection: "learnifyops_dba_leads",
    timestamps: true,
  }
);

DbaLeadSchema.index({ email: 1, phone_number: 1, createdAt: -1 });

export const DbaLead =
  mongoose.models.DbaLead || mongoose.model<IDbaLead>("DbaLead", DbaLeadSchema);
