// ABOUTME: Supabase client factory and environment type definitions for the worker.
// ABOUTME: Creates authenticated Supabase clients from Cloudflare Worker environment bindings.

import { createClient } from '@supabase/supabase-js';

/**
 * Create Supabase client with credentials from environment
 */
export function createSupabaseClient(env: Env) {
  const supabaseUrl = env.SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SECRET_KEY;
  
  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing Supabase credentials in environment');
  }
  
  return createClient(supabaseUrl, supabaseKey, {
    auth: {
      persistSession: false,
    },
  });
}

/**
 * Environment interface for Cloudflare Worker
 * 
 * Security model:
 * - SUPABASE_SECRET_KEY: Never exposed to clients, only used server-side
 * - ADMIN_KEY: Required for admin endpoints (stats, export) to protect user data
 * 
 * The ingest endpoint is public but validated. Admin endpoints require ADMIN_KEY
 * because even though data is anonymous, we're collecting it from real users
 * and should protect access to aggregated/exported data.
 */
export interface Env {
  SUPABASE_URL: string;
  SUPABASE_SECRET_KEY: string;  // Supabase "secret" API key (full database access)
  ADMIN_KEY: string;            // Required for admin endpoints (stats, export)
  RESEND_API_KEY: string;       // Resend API key for sending welcome emails
  RESEND_SEGMENT_ID?: string;   // Optional: assign new contacts to this Resend segment
  CODA_API_TOKEN: string;       // Coda API token for extension feedback submissions
  LIVE_EVENTS_HUB: DurableObjectNamespace; // Live cursor-event stream hub
  COMMUTE_TRAIN_DISPATCHER: DurableObjectNamespace; // Synchronized train assignment
  COMMUTE_BOARD_RATE_LIMITER: RateLimit; // Public train boarding request limiter
  WWO_ADMIN_DB: D1Database;     // Feature policy, beta cohorts, and operator workflows
  AI?: Ai;                      // Advisory Internet place classifications (Clef)
  JEV_TOKEN?: string;           // Optional: TypeSafe Jev key; when set, Jev replaces Clef
  INTERNET_MAP_BUNDLES: R2Bucket; // Private internet map bundles (real browsing URLs)
  INTERNET_MAP_PASSWORD?: string; // Optional: shared password that opens map bundles only
  SHARED_COLLAGES: R2Bucket;      // Public, view-only shared collages and their pictures
  EVENTS_ARCHIVE?: R2Bucket;      // Private: collection_events older than the Postgres window (Parquet)
  COLLAGE_SHARE_RATE_LIMITER: RateLimit; // Public collage share upload limiter
  EVENT_INGEST_RATE_LIMITER: RateLimit; // Public event ingest limiter, per client IP
  COLLAGE_VIEWER_ORIGIN?: string; // Optional: where share links open, for local development
  // Gates rejecting unsigned color updates and access requests: "true" rejects
  // them, anything else accepts them as legacy requests. Meant to be turned on
  // once the signing extension build is the minimum in use.
  REQUIRE_PARTICIPANT_SIGNATURES?: string;
}
