import { saveTrackedOrder } from '../lib/orders.js';
import { countVisitIfNew, isServerSentEvent, PASSIVE_EVENTS } from '../lib/visits.js';
import { prisma } from '../lib/prisma.js';
import { io } from '../index.js';
import { sendMetaEvent, isMetaEvent, isValidFbp } from '../lib/metaCapi.js';
import { updateInterestProfile, summarizeInterest } from '../lib/interestProfile.js';
import { sendGA4Event } from '../lib/ga4.js';
import { trafficSource } from '../lib/siteActivity.js';
import { normalizePackageType, normalizeEducationType, DEFAULT_CONFIGURATOR_STEPS, normalizeStepName, hashValue, sanitizeBigInt } from '../lib/constants.js';
import { normalizeSchoolName } from '../lib/schools.js';

export const processTrackEvent = async (data = {}, context = {}) => {
  const { visitorId, eventName: incomingName, eventParams: rawParams, sourceApp, analyticsOwner, consent, fbp, fbc, eventSourceUrl } = data;
  const eventName = ({ begin_checkout: 'checkout_started' })[incomingName] || incomingName;
  // A public browser event must never become evidence of a paid cap order.
  if (sourceApp === 'gradcap_configurator' && ['purchase', 'purchase_completed'].includes(eventName) && !context.confirmedPayment) {
    throw new Error('Server-confirmed payment required');
  }

  if (!visitorId || !eventName || !sourceApp) {
    throw new Error('visitorId, eventName, and sourceApp are required');
  }

  // Server-sent events (confirmed purchase from the payment backend) are not customer visits.
  const serverSent = isServerSentEvent(analyticsOwner, context);
  const eventParams = rawParams && typeof rawParams === 'object' ? rawParams : {};
  // Passive events (page left) are not activity: they must not start a visit or move "last active".
  const passive = PASSIVE_EVENTS.has(eventName);

  // Preserve every event for per-design investigation; replays keep the same event_id.
  if (eventParams.event_id) {
    try {
      await prisma.eventOccurrence.create({ data: {
        eventId: String(eventParams.event_id), visitorId, eventName: incomingName, sourceApp,
        designId: eventParams.design_id || null, eventParams,
      } });
    } catch (error) {
      if (error.code !== 'P2002') throw error;
      const receipt = await prisma.eventOccurrence.findUnique({ where: { eventId: String(eventParams.event_id) } });
      if (receipt?.processed && !context.confirmedPayment) return { success: true, duplicate: true };
    }
  }

  // 0. Ensure visitor exists to prevent foreign key constraint violations
  try {
    await prisma.visitor.upsert({
      where: { visitorId },
      update: {},
      create: {
        visitorId,
        visitCount: 1,
        firstVisitAt: new Date(),
        lastVisitAt: new Date(),
        isReturning: false,
      }
    });
  } catch (upsertError) {
    if (upsertError.code !== 'P2002') {
      throw upsertError;
    }
  }

  // Visits are counted from 30-minute inactivity gaps in the customer's own browser activity.
  if (!serverSent && !passive) await countVisitIfNew(prisma, visitorId).catch(err => console.warn('[Events] visit count failed:', err.message));

  // Prepare enriched event parameters
  let finalEventParams = eventParams || {};

  // Accurately accumulate visited pages and compute skipped pages + percentage
  if (eventName === 'configurator_step_view') {
    const existingStepEvent = await prisma.event.findUnique({
      where: {
        visitorId_eventName: { visitorId, eventName: 'configurator_step_view' },
      },
    });

    const previousParams = existingStepEvent?.eventParams || {};
    const oldParams = eventParams.design_id && previousParams.design_id !== eventParams.design_id ? {} : previousParams;
    const oldVisited = Array.isArray(oldParams.visited_steps) ? oldParams.visited_steps : [];
    const newVisited = Array.isArray(eventParams?.visited_steps) ? eventParams.visited_steps : [];
    const currentStep = eventParams?.step_name ? [eventParams.step_name] : [];

    // Merge visited steps while preserving visit order and uniqueness
    const mergedVisited = [];
    const seen = new Set();
    [...oldVisited, ...newVisited, ...currentStep].forEach((step) => {
      if (!step) return;
      const normalized = normalizeStepName(step);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        mergedVisited.push(normalized);
      }
    });

    const allSteps = Array.isArray(eventParams?.all_steps) && eventParams.all_steps.length > 0
      ? eventParams.all_steps.map(normalizeStepName)
      : DEFAULT_CONFIGURATOR_STEPS;

    const totalSteps = Number(eventParams?.total_steps || oldParams.total_steps || allSteps.length);

    // Skipped steps = all steps that user has not visited yet
    const skipped = allSteps.filter((s) => !seen.has(normalizeStepName(s)));

    // 11% per page visited (1 page = 11%, 2 pages = 22%, 9 pages = 100%)
    const calculatedPct = Math.min(100, Math.round((mergedVisited.length / totalSteps) * 100));

    // Strip frontend-only percentage fields — backend is single source of truth
    const { step_percentage: _sp, activity_percentage: _ap, skipped_steps: _ss, ...cleanEventParams } = eventParams || {};

    finalEventParams = {
      ...oldParams,
      ...cleanEventParams,
      visited_steps: mergedVisited,
      skipped_steps: skipped,
      visited_count: mergedVisited.length,
      skipped_count: skipped.length,
      total_steps: totalSteps,
      percentage: calculatedPct,
      all_steps: allSteps,
    };
  } else if (eventName === 'page_view' && sourceApp === 'wordpress') {
    // studentlife.dk: the snapshot keeps the latest page plus running totals for the visitor list.
    const previous = (await prisma.event.findUnique({ where: { visitorId_eventName: { visitorId, eventName } } }))?.eventParams || {};
    const pagesSeen = Array.isArray(previous.pages_seen) ? previous.pages_seen : [];
    finalEventParams = {
      ...eventParams,
      page_views: (Number(previous.page_views) || 0) + 1,
      pages_seen: pagesSeen.includes(eventParams.page_path) || !eventParams.page_path ? pagesSeen : [...pagesSeen, eventParams.page_path].slice(-50),
      first_page: previous.first_page || eventParams.page_path || null,
      first_seen_at: previous.first_seen_at || new Date().toISOString(),
      landing_source: previous.landing_source || trafficSource(eventParams),
    };
  } else if (['configurator_completed', 'checkout_started', 'purchase_completed', 'purchase', 'add_to_cart'].includes(eventName)) {
    // Carry forward visited/skipped step breakdown to checkout & order events
    const stepEvent = await prisma.event.findUnique({
      where: {
        visitorId_eventName: { visitorId, eventName: 'configurator_step_view' },
      },
    });
    if (stepEvent?.eventParams) {
      const sp = stepEvent.eventParams;
      finalEventParams = {
        visited_steps: sp.visited_steps || [],
        skipped_steps: sp.skipped_steps || [],
        visited_count: sp.visited_count || 0,
        skipped_count: sp.skipped_count || 0,
        percentage: sp.percentage || 0,
        total_steps: sp.total_steps || 9,
        ...finalEventParams,
        checked_out: true,
      };
    }
  }

  // 1. Upsert into Event table (one event object per eventName, updated continuously)
  await prisma.event.upsert({
    where: {
      visitorId_eventName: {
        visitorId,
        eventName,
      },
    },
    update: {
      sourceApp,
      eventParams: finalEventParams,
    },
    create: {
      visitorId,
      eventName,
      sourceApp,
      eventParams: finalEventParams,
    },
  });

  // Sync visitor attributes if provided in eventParams
  const pkg = normalizePackageType(eventParams?.cap_package || eventParams?.package || eventParams?.packageType || eventParams?.packageName || eventParams?.pakke || eventParams?.packagePreference);
  const edu = normalizeEducationType(eventParams?.education_type || eventParams?.educationType || eventParams?.program);
  
  const visitorUpdate = {};
  if (pkg) visitorUpdate.packagePreference = pkg;
  if (edu) visitorUpdate.educationType = edu;

  const rawEmail = eventParams?.email || eventParams?.customerEmail;
  if (rawEmail && typeof rawEmail === 'string' && rawEmail.trim()) {
    const cleanEmail = rawEmail.trim().toLowerCase();
    visitorUpdate.email = cleanEmail;
    visitorUpdate.emailHash = hashValue(cleanEmail);
  }

  const rawPhone = eventParams?.phone || eventParams?.customerPhone || eventParams?.fullPhone;
  if (rawPhone && typeof rawPhone === 'string' && rawPhone.trim()) {
    const cleanPhone = rawPhone.trim();
    visitorUpdate.phone = cleanPhone;
    visitorUpdate.phoneHash = hashValue(cleanPhone);
  }

  const rawSchool = eventParams?.school || eventParams?.schoolName || eventParams?.Skolenavn;
  if (rawSchool && typeof rawSchool === 'string' && rawSchool.trim()) {
    visitorUpdate.school = normalizeSchoolName(rawSchool);
  }

  const rawName = eventParams?.name || eventParams?.customerName ||
    (eventParams?.firstName || eventParams?.lastName 
      ? `${eventParams.firstName || ''} ${eventParams.lastName || ''}`.trim() 
      : null);
  if (rawName && typeof rawName === 'string' && rawName.trim()) {
    visitorUpdate.name = rawName.trim();
  }

  if (eventParams?.graduationYear) {
    const gy = parseInt(eventParams.graduationYear, 10);
    if (!isNaN(gy)) visitorUpdate.graduationYear = gy;
  }

  // First-party interest profile: what this visitor keeps looking at, and how far they got.
  const currentVisitor = await prisma.visitor.findUnique({ where: { visitorId } }).catch(() => null);
  const interestProfile = updateInterestProfile(currentVisitor?.interestProfile, {
    eventName, sourceApp, educationType: edu, packageType: pkg,
    percentage: eventName === 'configurator_step_view' ? finalEventParams.percentage : undefined,
  });
  const interest = summarizeInterest(interestProfile);
  visitorUpdate.interestProfile = interestProfile;
  visitorUpdate.intentLevel = interest.intent_level;
  if (interest.product_interest) visitorUpdate.productInterest = interest.product_interest;

  // Browser identifiers let later server-side events (confirmed purchase) match the same person in Meta.
  if (!serverSent) {
    if (isValidFbp(fbp)) visitorUpdate.fbp = fbp;
    if (typeof fbc === 'string' && /^fb\.\d\.\d+\..{1,200}$/.test(fbc)) visitorUpdate.fbc = fbc;
    if (context.userAgent) visitorUpdate.lastUserAgent = String(context.userAgent).slice(0, 512);
    if (context.clientIp) visitorUpdate.lastIp = String(context.clientIp).split(',')[0].trim().slice(0, 64);
  }

  // Always bump lastVisitAt so "Last Active" and list ordering follow live activity.
  {
    try {
      const updatedVisitor = await prisma.visitor.update({
        where: { visitorId },
        data: {
          ...visitorUpdate,
          ...(serverSent || passive ? {} : { lastVisitAt: new Date() }),
        }
      });
      if (updatedVisitor) {
        if (visitorUpdate.email || visitorUpdate.phone || visitorUpdate.name || visitorUpdate.school || visitorUpdate.educationType || visitorUpdate.packagePreference) io.emit('visitor:identified', sanitizeBigInt(updatedVisitor));
        io.emit('visitor:updated', sanitizeBigInt(updatedVisitor));
      }
    } catch (err) {
      console.warn(`[Events] Failed to sync visitor info for ${visitorId}:`, err.message);
    }
  }

  // Determine configurator based on sourceApp
  let configurator = null;
  if (sourceApp === 'gradcap_configurator') configurator = 'gradcap';
  if (sourceApp === 'studywear_configurator') configurator = 'studywear';

  // 2. Handle configurator progress / start / step views / completion
  const progressEvents = ['configurator_started', 'configurator_progress', 'configurator_step_view', 'configurator_completed'];
  if (configurator && progressEvents.includes(eventName)) {
    const milestonesToUpsert = new Set();
    milestonesToUpsert.add('started');

    let pct = 0;
    if (eventName === 'configurator_completed') {
      pct = 100;
    } else if (eventName === 'configurator_progress') {
      const m = String(eventParams?.milestone || eventParams?.step || eventParams?.progress || '').toLowerCase();
      if (m === '25' || m === 'm25') pct = 25;
      else if (m === '50' || m === 'm50') pct = 50;
      else if (m === '75' || m === 'm75') pct = 75;
      else if (m === '100' || m === 'm100') pct = 100;
      else if (eventParams?.percentage) pct = Number(eventParams.percentage);
    } else if (eventName === 'configurator_step_view') {
      pct = finalEventParams?.percentage || 0;
    }

    if (pct >= 25) milestonesToUpsert.add('m25');
    if (pct >= 50) milestonesToUpsert.add('m50');
    if (pct >= 75) milestonesToUpsert.add('m75');
    if (pct >= 95) milestonesToUpsert.add('m100');

    for (const milestone of milestonesToUpsert) {
      await prisma.configuratorProgress.upsert({
        where: {
          visitorId_configurator_milestone: {
            visitorId,
            configurator,
            milestone,
          }
        },
        update: {},
        create: {
          visitorId,
          configurator,
          milestone,
          reachedAt: new Date()
        }
      }).catch(() => {});
    }
  }

  // 3. Handle commerce events (add_to_cart, checkout_started, purchase_completed, purchase)
  const commerceEvents = ['add_to_cart', 'checkout_started', 'purchase_completed', 'purchase'];
  let isAlreadyPurchased = false;

  if (commerceEvents.includes(eventName) && configurator) {
    const statusMap = {
      'add_to_cart': 'cart',
      'checkout_started': 'checkout_started',
      'purchase_completed': 'purchased',
      'purchase': 'purchased'
    };

    const targetStatus = statusMap[eventName];
    const orderRef = eventParams?.order_ref || eventParams?.transaction_id || null;

    // Cart events without an order identity are funnel events, not persisted orders.
    if (orderRef || (context.confirmedPayment && eventParams.order_id)) {
      const result = await saveTrackedOrder(prisma, {
        visitorId, configurator, status: targetStatus, orderRef,
        sourceOrderId: context.confirmedPayment ? eventParams.order_id : undefined,
        sourceOrderNumber: context.confirmedPayment ? eventParams.order_number : undefined,
        paymentRef: context.confirmedPayment ? eventParams.payment_ref : undefined,
        value: eventParams.value, currency: eventParams.currency,
        packageType: normalizePackageType(eventParams.cap_package || eventParams.package),
      });
      isAlreadyPurchased = result.alreadyPurchased;
    }


    // GA4 is owned by the browser (gtag) and by the payment backend (Measurement Protocol purchase),
    // so the server only forwards to GA4 for other, server-originated callers.
    if (!isAlreadyPurchased && analyticsOwner !== 'browser' && analyticsOwner !== 'payment_backend' && consent?.analytics_storage === 'granted') {
      sendGA4Event(eventName, visitorId, eventParams).catch(console.error);
    }
  }

  // Meta Conversions API: mirrors the browser Pixel with the same event_id (Meta deduplicates),
  // and is the only Meta source for the server-confirmed purchase. Marketing consent only.
  if (isMetaEvent(eventName) && !isAlreadyPurchased && consent?.ad_storage === 'granted') {
    const visitorForMeta = { ...(currentVisitor || {}), ...visitorUpdate };
    sendMetaEvent({
      eventName, eventId: eventParams.event_id, visitorId, params: { ...eventParams, education_type: edu || eventParams.education_type, cap_package: eventParams.cap_package },
      visitor: visitorForMeta, interest, clientIp: serverSent ? undefined : context.clientIp, userAgent: serverSent ? undefined : context.userAgent,
      eventSourceUrl: typeof eventSourceUrl === 'string' ? eventSourceUrl.slice(0, 1000) : undefined, fbp, fbc,
    }).catch(console.error);
  }

  // Emit real-time socket events to connected dashboard clients
  try {
    io.emit('event:tracked', {
      visitorId,
      eventName,
      eventParams: finalEventParams,
      sourceApp,
      timestamp: new Date().toISOString(),
    });

    if ((eventName === 'purchase_completed' || eventName === 'purchase') && !isAlreadyPurchased) {
      io.emit('notification', {
        type: 'new_conversion',
        message: `Order completed for ${eventParams?.package || 'cap'} (${eventParams?.value || ''} DKK)`,
        visitorId,
        timestamp: new Date().toISOString(),
      });
    } else if (eventName === 'configurator_started') {
      io.emit('notification', {
        type: 'configurator_started',
        message: `Visitor started configurator (${sourceApp})`,
        visitorId,
        timestamp: new Date().toISOString(),
      });
    } else if (eventName === 'iframe_crash' || eventName === 'iframe_stuck' || eventName === 'playcanvas_crash') {
      const errType = finalEventParams?.error_type === 'stuck' ? 'Stuck' : 'Crash';
      const appName = sourceApp || finalEventParams?.source_app || 'gradcap_configurator';
      const prog = finalEventParams?.program ? ` (${finalEventParams.program})` : '';
      io.emit('notification', {
        type: 'iframe_crash',
        message: `3D Iframe ${errType} in ${appName}${prog}`,
        visitorId,
        errorDetails: finalEventParams,
        timestamp: new Date().toISOString(),
      });
    }
  } catch (emitErr) {
    console.warn('Failed to emit real-time event on io:', emitErr.message);
  }

  if (eventParams.event_id) await prisma.eventOccurrence.update({ where: { eventId: String(eventParams.event_id) }, data: { processed: true } });
  return { success: true, finalEventParams, interest };
};

export const trackEvent = async (req, res) => {
  try {
    const clientIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress;
    const userAgent = req.headers['user-agent'];
    // Page-leave beacons arrive as text/plain (no CORS preflight), so parse them here.
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'Invalid JSON body' }); }
    }
    const result = await processTrackEvent(body, { clientIp, userAgent });
    res.status(200).json(result);
  } catch (error) {
    if (error.message?.includes('required')) {
      return res.status(400).json({ error: error.message });
    }
    console.error('Error in /track:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};
