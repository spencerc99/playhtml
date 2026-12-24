// ABOUTME: Cloudflare Worker entry point for the event collection API.
// ABOUTME: Routes HTTP requests to event, participant, subscribe, and feedback handlers.

import { handleIngest } from './routes/ingest';
import { handleClefLog } from './routes/clefLog';
import { handleRecent } from './routes/recent';
import { handleRestore } from './routes/restore';
import { handleSiteDelete } from './routes/siteDelete';
import { handleDailyCounts } from './routes/dailyCounts';
import { handleParticipantUpsert } from './routes/participants';
import { handleSubscribe } from './routes/subscribe';
import { handleFeedback } from './routes/feedback';
import { handlePageMeta } from './routes/pageMeta';
import { handleStream } from './routes/stream';
import {
  handleQuarantineVerdict,
  handleQuarantineStrip,
  handleQuarantineRip,
} from './routes/quarantine';
import {
  handleCommute,
  handleCommuteReview,
  suggestCommuteDestinations,
} from './routes/commute';
import { handleCommuteTrainBoard } from './routes/commuteTrains';
import {
  handleAccessRequest,
  handleAdminAccessOverview,
  handleAdminAccessRequestReview,
  handleAdminCohortFeaturesUpdate,
  handleAdminFeatureStageUpdate,
  handleAdminPeopleAdd,
  handleAdminPersonCohortsUpdate,
  handleFeatureAccessCheck,
  handleFeatureStages,
} from './routes/accessControl';
import {
  handleInternetPlaceCatalog,
  handleInternetPlaceEvidenceImport,
  handleInternetPlacePolicyDelete,
  handleInternetPlacePolicyPut,
} from './routes/internetPlaceCatalog';
import { handleInternetPlaceSuggestion } from './routes/internetPlaceSuggestion';
import {
  handleAdminInstallationReload,
  handleInstallationControl,
} from './routes/installationControl';
import { handleInternetMapFile } from './routes/internetMap';
import { handlePublishedCollages, matchPublishedCollageRoute } from './routes/publishedCollages';
import { isAllowedOrigin, forbiddenResponse } from './lib/originAllowlist';
import {
  PREFLIGHT_ALLOW_HEADERS,
  publicReadAccess,
  unauthorizedResponse,
} from './lib/publicReadAccess';
import { decodePathSegment } from './lib/requestInput';
import type { Env } from './lib/supabase';
import { handleEventsArchiveCheck } from './routes/eventsArchiveCheck';

export { LiveEventsHub } from './live/LiveEventsHub';
export { CommuteTrainDispatcherObject } from './commuteTrainDispatcherObject';

function badPathResponse(): Response {
  return new Response(JSON.stringify({ error: 'Invalid path encoding' }), {
    status: 400,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  });
}

/**
 * Cloudflare Worker entry point
 * Routes requests to appropriate handlers
 */
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    
    // The assets subdomain serves shared collages' pictures and nothing else.
    if (url.hostname.startsWith('assets.')) {
      const route = matchPublishedCollageRoute(path);
      if (request.method !== 'GET' || (route?.kind !== 'image' && route?.kind !== 'cover')) {
        return new Response('Not found', { status: 404 });
      }
      return handlePublishedCollages(request, env, route, ctx);
    }

    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': PREFLIGHT_ALLOW_HEADERS,
        },
      });
    }
    
    // Route requests
    if (path === '/events' && request.method === 'POST') {
      return handleIngest(request, env, ctx);
    }

    if (path === '/stream' && request.method === 'GET') {
      if (!isAllowedOrigin(request)) return forbiddenResponse();
      return handleStream(request, env);
    }

    // Accepts an allowed origin or a participant-key signature: the
    // extension's service worker and extension pages send no Origin or
    // Referer on a GET (see publicReadAccess).
    if (path === '/events/recent' && request.method === 'GET') {
      const access = await publicReadAccess(request);
      if (access === 'forbidden') return forbiddenResponse();
      if (access === 'unauthorized') return unauthorizedResponse();
      return handleRecent(request, env);
    }

    // Signed by the participant's identity key instead of an origin check: the
    // extension's service worker sends no Origin or Referer on these requests.
    if (path === '/events/restore' && request.method === 'POST') {
      return handleRestore(request, env);
    }

    if (path === '/events/delete-site' && request.method === 'POST') {
      return handleSiteDelete(request, env);
    }

    if (path === '/commute/recent' && request.method === 'GET') {
      // This response is reduced to public destinations, domain-only scenery,
      // and aggregate counts. Extension-page GETs can omit Origin and Referer.
      return handleCommute(request, env);
    }

    if (path === '/commute/review' && request.method === 'GET') {
      if (!isAllowedOrigin(request)) return forbiddenResponse();
      return handleCommuteReview(request, env);
    }

    if (path === '/admin/events-archive/check' && request.method === 'GET') {
      return handleEventsArchiveCheck(request, env);
    }

    if (path === '/admin/internet-places' && request.method === 'GET') {
      return handleInternetPlaceCatalog(request, env);
    }

    if (
      path === '/admin/internet-places/evidence' &&
      request.method === 'POST'
    ) {
      return handleInternetPlaceEvidenceImport(request, env);
    }

    if (path === '/admin/internet-places/clef-log' && request.method === 'GET') {
      return handleClefLog(request, env);
    }

    if (path === '/admin/internet-places/policy' && request.method === 'PUT') {
      return handleInternetPlacePolicyPut(request, env);
    }

    if (
      path === '/admin/internet-places/policy' &&
      request.method === 'DELETE'
    ) {
      return handleInternetPlacePolicyDelete(request, env);
    }

    if (
      path === '/admin/internet-places/suggestion' &&
      request.method === 'POST'
    ) {
      return handleInternetPlaceSuggestion(request, env);
    }

    if (path === '/commute/trains/board' && request.method === 'POST') {
      if (!isAllowedOrigin(request)) return forbiddenResponse();
      return handleCommuteTrainBoard(request, env);
    }

    if (path === '/events/daily-counts' && request.method === 'GET') {
      if (!isAllowedOrigin(request)) return forbiddenResponse();
      return handleDailyCounts(request, env);
    }
    
    if (path === '/subscribe' && request.method === 'POST') {
      return handleSubscribe(request, env);
    }

    if (path === '/feedback' && request.method === 'POST') {
      return handleFeedback(request, env);
    }

    // Quarantine tape — public (called from content scripts on arbitrary pages)
    if (path === '/quarantine/verdict' && request.method === 'GET') {
      return handleQuarantineVerdict(request, env);
    }

    if (path === '/quarantine/strip' && request.method === 'POST') {
      return handleQuarantineStrip(request, env);
    }

    if (path === '/quarantine/rip' && request.method === 'POST') {
      return handleQuarantineRip(request, env);
    }

    if (path === '/feature-stages' && request.method === 'GET') {
      return handleFeatureStages(env);
    }

    const featureAccessMatch = path.match(/^\/feature-access\/(.+)$/);
    if (featureAccessMatch && request.method === 'GET') {
      const publicId = decodePathSegment(featureAccessMatch[1]);
      if (publicId === null) return badPathResponse();
      return handleFeatureAccessCheck(request, env, publicId);
    }

    if (path === '/access-requests' && request.method === 'POST') {
      return handleAccessRequest(request, env);
    }

    // Admin-only: map bundles carry participants' full browsing URLs.
    if (path.startsWith('/internet-map/') && request.method === 'GET') {
      return handleInternetMapFile(request, env, path);
    }

    if (path === '/admin/access-control' && request.method === 'GET') {
      return handleAdminAccessOverview(request, env);
    }

    if (path === '/admin/access-control/people' && request.method === 'POST') {
      return handleAdminPeopleAdd(request, env);
    }

    if (path === '/installation/control' && request.method === 'GET') {
      return handleInstallationControl(env);
    }

    if (path === '/admin/installation/reload' && request.method === 'POST') {
      return handleAdminInstallationReload(request, env);
    }

    const adminFeatureMatch = path.match(/^\/admin\/access-control\/features\/([^/]+)$/);
    if (adminFeatureMatch && request.method === 'PUT') {
      const featureId = decodePathSegment(adminFeatureMatch[1]);
      if (featureId === null) return badPathResponse();
      return handleAdminFeatureStageUpdate(request, env, featureId);
    }

    const adminCohortMatch = path.match(/^\/admin\/access-control\/cohorts\/([^/]+)$/);
    if (adminCohortMatch && request.method === 'PUT') {
      const cohortId = decodePathSegment(adminCohortMatch[1]);
      if (cohortId === null) return badPathResponse();
      return handleAdminCohortFeaturesUpdate(request, env, cohortId);
    }

    const adminPersonMatch = path.match(/^\/admin\/access-control\/people\/([^/]+)$/);
    if (adminPersonMatch && request.method === 'PUT') {
      const publicId = decodePathSegment(adminPersonMatch[1]);
      if (publicId === null) return badPathResponse();
      return handleAdminPersonCohortsUpdate(request, env, publicId);
    }

    const adminRequestMatch = path.match(/^\/admin\/access-control\/requests\/(\d+)$/);
    if (adminRequestMatch && request.method === 'PUT') {
      return handleAdminAccessRequestReview(
        request,
        env,
        Number(adminRequestMatch[1]),
      );
    }

    if (path === '/page-meta' && request.method === 'GET') {
      if (!isAllowedOrigin(request)) return forbiddenResponse();
      return handlePageMeta(request, env, ctx);
    }

    // Match PUT /participants/:pid
    const participantMatch = path.match(/^\/participants\/(.+)$/);
    if (participantMatch && request.method === 'PUT') {
      const pid = decodePathSegment(participantMatch[1]);
      if (pid === null) return badPathResponse();
      return handleParticipantUpsert(request, env, pid);
    }

    // Shared collages: public, view-only links made from the scraps studio.
    const publishedCollageRoute = matchPublishedCollageRoute(path);
    if (publishedCollageRoute) {
      return handlePublishedCollages(request, env, publishedCollageRoute, ctx);
    }

    // Health check
    if (path === '/health' && request.method === 'GET') {
      return new Response(JSON.stringify({ status: 'ok' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    
    // 404 for unknown routes
    return new Response('Not Found', { status: 404 });
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      suggestCommuteDestinations(env).then(
        (saved) => console.log(`[internet-places] Clef suggested ${saved} new destinations`),
        (error) => console.error('[internet-places] suggestion sweep failed:', error),
      ),
    );
  },
};
