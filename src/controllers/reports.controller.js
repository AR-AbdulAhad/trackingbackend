import { uniqueOrders } from '../lib/orders.js';
import { prisma } from '../lib/prisma.js';
import { normalizeEducationType, normalizePackageType, EDUCATION_TYPES } from '../lib/constants.js';
import { getSchoolAggregationKey, normalizeSchoolName } from '../lib/schools.js';
import { buildWebsiteReport } from '../lib/websiteReport.js';

// Dates picked in the dashboard are Danish calendar days (same as the GA4 property), not UTC days.
const DK_ZONE = 'Europe/Copenhagen';
const zoneOffsetMs = (instant) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: DK_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instant)).map(p => [p.type, p.value]));
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - instant;
};
// UTC instant of 00:00 Danish time on the given YYYY-MM-DD (+ dayOffset days).
export const danishMidnight = (ymd, dayOffset = 0) => {
  const [y, m, d] = ymd.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d + dayOffset);
  const first = wall - zoneOffsetMs(wall);
  return new Date(wall - zoneOffsetMs(first));
};
const isDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

// Helper for date filtering
export const getDateFilter = (from, to) => {
  if (!from && !to) return {};
  const filter = {};
  if (from) filter.gte = isDay(from) ? danishMidnight(from) : new Date(from);
  if (to) {
    if (isDay(to)) filter.lt = danishMidnight(to, 1); // whole Danish day included
    else filter.lte = new Date(to);
  }
  return filter;
};

export const getAudienceOverview = async (req, res) => {
  try {
    const { from, to } = req.query;
    const dateFilter = getDateFilter(from, to);

    const whereVisitor = Object.keys(dateFilter).length > 0 ? {
      OR: [
        { firstVisitAt: dateFilter },
        { lastVisitAt: dateFilter }
      ]
    } : {};

    const visitors = await prisma.visitor.findMany({
      where: whereVisitor,
      select: {
        educationType: true, school: true, graduationYear: true, packagePreference: true,
        _count: { select: { sessions: true, events: true, orders: true, progress: true } }
      }
    });

    const byEducation = {};
    EDUCATION_TYPES.forEach(t => {
      byEducation[t] = 0;
    });
    const schoolCounts = new Map();
    let withSchool = 0;
    const byGradYear = {};
    const byPackage = { premium: 0, luksus: 0, standard: 0, basic: 0 };

    visitors.forEach(v => {
      if (v.educationType && byEducation[v.educationType] !== undefined) {
        byEducation[v.educationType]++;
      }
      // A school profile alone is not engagement: require recorded visitor data.
      const school = normalizeSchoolName(v.school);
      const hasActivity = Object.values(v._count).some(count => count > 0);
      if (school && !['unknown', 'unknown school', '-', '—'].includes(school.toLowerCase()) && hasActivity) {
        const key = getSchoolAggregationKey(school);
        const entry = schoolCounts.get(key) || { name: school, count: 0 };
        entry.count++;
        schoolCounts.set(key, entry);
        withSchool++;
      }
      if (v.graduationYear) byGradYear[v.graduationYear] = (byGradYear[v.graduationYear] || 0) + 1;
      if (v.packagePreference && byPackage[v.packagePreference] !== undefined) {
        byPackage[v.packagePreference] = (byPackage[v.packagePreference] || 0) + 1;
      }
    });

    const totals = {
      visitors: visitors.length,
      withEducation: visitors.filter(v => v.educationType).length,
      withSchool,
      withGradYear: visitors.filter(v => v.graduationYear).length,
      withPackage: visitors.filter(v => v.packagePreference).length,
    };

    const bySchool = Object.create(null);
    for (const { name, count } of schoolCounts.values()) {
      bySchool[name] = (bySchool[name] || 0) + count;
    }

    res.json({ byEducation, bySchool, byGradYear, byPackage, totals });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export const getConfiguratorFunnel = async (req, res) => {
  try {
    const { configurator, from, to } = req.query;
    if (!configurator || (configurator !== 'gradcap' && configurator !== 'studywear')) {
      return res.status(400).json({ error: 'Valid configurator param required' });
    }

    const dateFilter = getDateFilter(from, to);
    const whereClause = { configurator };
    if (Object.keys(dateFilter).length > 0) whereClause.reachedAt = dateFilter;

    const [progress, orders] = await Promise.all([
      prisma.configuratorProgress.findMany({ where: whereClause, select: { milestone: true } }),
      prisma.order.findMany({
        where: {
          configurator,
          status: 'purchased',
          ...(Object.keys(dateFilter).length > 0 ? { createdAt: dateFilter } : {})
        }
      }),
    ]);

    const funnel = { started: 0, m25: 0, m50: 0, m75: 0, m100: 0, purchased: 0 };
    progress.forEach(p => {
      if (funnel[p.milestone] !== undefined) funnel[p.milestone]++;
    });
    funnel.purchased = uniqueOrders(orders).length;

    res.json(funnel);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

const MILESTONE_WEIGHTS = {
  started: 1,
  m25: 2,
  m50: 3,
  m75: 4,
  m100: 5,
};

export const getExitPoints = async (req, res) => {
  try {
    const { configurator, from, to } = req.query;
    const dateFilter = getDateFilter(from, to);
    const whereClause = configurator ? { configurator } : {};
    if (Object.keys(dateFilter).length > 0) whereClause.reachedAt = dateFilter;

    const progress = await prisma.configuratorProgress.findMany({
      where: whereClause,
      orderBy: { reachedAt: 'asc' },
      select: { visitorId: true, milestone: true },
    });

    const furthestPerVisitor = {};
    progress.forEach(p => {
      const current = furthestPerVisitor[p.visitorId];
      const currentWeight = current ? (MILESTONE_WEIGHTS[current] || 0) : 0;
      const newWeight = MILESTONE_WEIGHTS[p.milestone] || 0;
      if (newWeight > currentWeight) {
        furthestPerVisitor[p.visitorId] = p.milestone;
      }
    });

    const exits = { started: 0, m25: 0, m50: 0, m75: 0, m100: 0 };
    Object.values(furthestPerVisitor).forEach(m => {
      if (exits[m] !== undefined) exits[m]++;
    });

    res.json(exits);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export const getJourneySummary = async (req, res) => {
  try {
    const { from, to } = req.query;
    const dateFilter = getDateFilter(from, to);
    const whereVisitor = Object.keys(dateFilter).length > 0 ? {
      OR: [
        { firstVisitAt: dateFilter },
        { lastVisitAt: dateFilter }
      ]
    } : {};

    const visitors = await prisma.visitor.findMany({
      where: whereVisitor,
      include: { orders: true, sessions: true }
    });

    let returningCount = 0;
    let purchasers = 0;
    let totalVisitsBeforePurchase = 0;
    let totalTimeDiff = 0;
    let totalReturnIntervals = 0;
    let intervalsCount = 0;

    visitors.forEach(v => {
      if (v.visitCount > 1) {
        returningCount++;
        const diffDays = (v.lastVisitAt.getTime() - v.firstVisitAt.getTime()) / (1000 * 60 * 60 * 24);
        if (diffDays > 0) {
          totalReturnIntervals += diffDays / (v.visitCount - 1);
          intervalsCount++;
        }
      }
      if (v.orders.length > 0) {
        purchasers++;
        const firstOrder = v.orders.sort((a, b) => a.createdAt - b.createdAt)[0];
        const sessionsBefore = v.sessions.filter(s => s.startedAt < firstOrder.createdAt).length || 1;
        totalVisitsBeforePurchase += sessionsBefore;
        totalTimeDiff += (firstOrder.createdAt.getTime() - v.firstVisitAt.getTime()) / (1000 * 60);
      }
    });

    res.json({
      totalVisitors: visitors.length,
      returningVisitors: returningCount,
      returnRate: visitors.length > 0 ? returningCount / visitors.length : 0,
      avgDaysBetweenVisits: intervalsCount > 0 ? (totalReturnIntervals / intervalsCount).toFixed(2) : 0,
      avgTimeToConversion: purchasers > 0 ? (totalTimeDiff / purchasers).toFixed(0) : 0,
      avgVisitsBeforePurchase: purchasers > 0 ? (totalVisitsBeforePurchase / purchasers).toFixed(1) : 0,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export const getConversionRates = async (req, res) => {
  try {
    const { from, to } = req.query;
    const dateFilter = getDateFilter(from, to);
    const whereVisitor = Object.keys(dateFilter).length > 0 ? {
      OR: [
        { firstVisitAt: dateFilter },
        { lastVisitAt: dateFilter }
      ]
    } : {};

    const visitors = await prisma.visitor.findMany({
      where: whereVisitor,
      include: { orders: true }
    });

    const stats = {
      education: {},
      package: { premium: { v: 0, o: 0 }, luksus: { v: 0, o: 0 }, standard: { v: 0, o: 0 }, basic: { v: 0, o: 0 } },
      product: { gradcap: { v: 0, o: 0 }, studywear: { v: 0, o: 0 } }
    };

    EDUCATION_TYPES.forEach(type => {
      stats.education[type] = { v: 0, o: 0 };
    });

    visitors.forEach(v => {
      const hasOrder = v.orders.some(o => o.status === 'purchased') || v.orders.length > 0;
      if (v.educationType) {
        if (!stats.education[v.educationType]) {
          stats.education[v.educationType] = { v: 0, o: 0 };
        }
        stats.education[v.educationType].v++;
        if (hasOrder) stats.education[v.educationType].o++;
      }
      if (v.packagePreference && stats.package[v.packagePreference]) {
        stats.package[v.packagePreference].v++;
        if (hasOrder) stats.package[v.packagePreference].o++;
      }
      if (v.productInterest) {
        if (v.productInterest === 'graduation_cap' || v.productInterest === 'both') {
          stats.product.gradcap.v++;
          if (v.orders.some(o => (o.configurator === 'gradcap' && o.status === 'purchased') || o.configurator === 'gradcap')) stats.product.gradcap.o++;
        }
        if (v.productInterest === 'studywear' || v.productInterest === 'both') {
          stats.product.studywear.v++;
          if (v.orders.some(o => (o.configurator === 'studywear' && o.status === 'purchased') || o.configurator === 'studywear')) stats.product.studywear.o++;
        }
      }
    });

    const calc = (v, o) => v > 0 ? o / v : 0;

    const byEducation = {};
    EDUCATION_TYPES.forEach(edu => {
      const item = stats.education[edu] || { v: 0, o: 0 };
      byEducation[edu] = calc(item.v, item.o);
    });

    res.json({
      byEducation,
      byPackage: {
        premium: calc(stats.package.premium.v, stats.package.premium.o),
        luksus: calc(stats.package.luksus.v, stats.package.luksus.o),
        standard: calc(stats.package.standard.v, stats.package.standard.o),
        basic: calc(stats.package.basic.v, stats.package.basic.o),
      },
      byProduct: {
        gradcap: calc(stats.product.gradcap.v, stats.product.gradcap.o),
        studywear: calc(stats.product.studywear.v, stats.product.studywear.o)
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export const getEntryRate = async (req, res) => {
  try {
    const { from, to } = req.query;
    const dateFilter = getDateFilter(from, to);

    const whereProgressGradcap = { configurator: 'gradcap', milestone: 'started' };
    const whereProgressStudywear = { configurator: 'studywear', milestone: 'started' };
    if (Object.keys(dateFilter).length > 0) {
      whereProgressGradcap.reachedAt = dateFilter;
      whereProgressStudywear.reachedAt = dateFilter;
    }

    const whereVisitorDate = Object.keys(dateFilter).length > 0 ? { firstVisitAt: dateFilter } : {};
    const whereSessionDate = Object.keys(dateFilter).length > 0 ? { startedAt: dateFilter } : {};

    const [gradcapStarted, studywearStarted, wpSessions, gradcapVisitors, studywearVisitors] = await Promise.all([
      prisma.configuratorProgress.count({ where: whereProgressGradcap }),
      prisma.configuratorProgress.count({ where: whereProgressStudywear }),
      prisma.session.count({
        where: {
          sourceApp: 'wordpress',
          ...whereSessionDate,
        }
      }),
      prisma.visitor.count({
        where: {
          ...whereVisitorDate,
          productInterest: { in: ['graduation_cap', 'both'] }
        }
      }),
      prisma.visitor.count({
        where: {
          ...whereVisitorDate,
          productInterest: { in: ['studywear', 'both'] }
        }
      })
    ]);

    const gradcapFromWp = wpSessions > 0 ? wpSessions : Math.max(gradcapVisitors, gradcapStarted);
    const studywearFromWp = wpSessions > 0 ? wpSessions : Math.max(studywearVisitors, studywearStarted);

    res.json({
      gradcap: {
        fromWordpress: gradcapFromWp,
        started: gradcapStarted
      },
      studywear: {
        fromWordpress: studywearFromWp,
        started: studywearStarted
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

const copenhagenDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit' });

export const getAudienceGrowth = async (req, res) => {
  try {
    const { from, to } = req.query;
    const dateFilter = getDateFilter(from, to);
    const where = Object.keys(dateFilter).length > 0 ? {
      firstVisitAt: dateFilter
    } : {};

    const visitors = await prisma.visitor.findMany({
      where,
      orderBy: { firstVisitAt: 'asc' },
      select: { firstVisitAt: true, educationType: true, packagePreference: true },
    });

    const trendMap = new Map();
    visitors.forEach(v => {
      // Bucket by the Danish calendar day, not UTC (a 00:30 visit belongs to that Danish day).
      const date = copenhagenDay.format(v.firstVisitAt);
      if (!trendMap.has(date)) {
        const initial = { date, Premium: 0, Luksus: 0, Standard: 0, Basic: 0 };
        EDUCATION_TYPES.forEach(t => {
          initial[t] = 0;
        });
        trendMap.set(date, initial);
      }
      const data = trendMap.get(date);
      if (v.educationType && data[v.educationType] !== undefined) {
        data[v.educationType]++;
      }
      if (v.packagePreference === 'premium') data.Premium++;
      if (v.packagePreference === 'luksus') data.Luksus++;
      if (v.packagePreference === 'standard') data.Standard++;
      if (v.packagePreference === 'basic') data.Basic++;
    });

    res.json({ trend: Array.from(trendMap.values()).slice(-30) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

export const getExecutiveSummary = async (req, res) => {
  try {
    const { from, to } = req.query;
    const dateFilter = getDateFilter(from, to);
    const whereVisitor = Object.keys(dateFilter).length > 0 ? {
      OR: [
        { firstVisitAt: dateFilter },
        { lastVisitAt: dateFilter }
      ]
    } : {};

    const [totalVisitors, rawOrders, visitors] = await Promise.all([
      prisma.visitor.count({ where: whereVisitor }),
      prisma.order.findMany({
        where: { status: 'purchased', ...(Object.keys(dateFilter).length > 0 ? { createdAt: dateFilter } : {}) },
      }),
      prisma.visitor.findMany({ where: whereVisitor, select: { educationType: true, packagePreference: true } }),
    ]);
    const purchasedOrders = uniqueOrders(rawOrders);
    const totalConversions = purchasedOrders.length;
    const overallConversionRate = totalVisitors > 0 ? (totalConversions / totalVisitors) * 100 : 0;
    const totalRevenue = purchasedOrders.reduce((sum, order) => sum + Number(order.value || 0), 0);

    const eduCounts = {};
    const pkgCounts = { premium: 0, luksus: 0, standard: 0, basic: 0 };
    visitors.forEach(v => {
      if (v.educationType) {
        eduCounts[v.educationType] = (eduCounts[v.educationType] || 0) + 1;
      }
      if (v.packagePreference && pkgCounts[v.packagePreference] !== undefined) {
        pkgCounts[v.packagePreference]++;
      }
    });

    const sortedEdu = Object.entries(eduCounts).sort((a, b) => b[1] - a[1]);
    const topEdu = sortedEdu.length > 0 ? sortedEdu[0][0] : 'N/A';

    const sortedPkg = Object.entries(pkgCounts).sort((a, b) => b[1] - a[1]);
    const topPkgRaw = sortedPkg.length > 0 && sortedPkg[0][1] > 0 ? sortedPkg[0][0] : 'premium';
    const topPackage = topPkgRaw.charAt(0).toUpperCase() + topPkgRaw.slice(1);

    res.json({
      totalVisitors,
      totalConversions,
      overallConversionRate,
      totalRevenue,
      topEducationType: topEdu,
      topPackage
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

// studentlife.dk website: visitors, pages, sources, actions and the website → configurator → order funnel.
export const getWebsiteOverview = async (req, res) => {
  try {
    res.json(await buildWebsiteReport(prisma, getDateFilter(req.query.from, req.query.to)));
  } catch (error) {
    console.error('[Website overview]', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};

// Visitors are shown in two sections, each person in exactly one:
// - website: was on studentlife.dk but never opened a configurator (and has no order),
// - configurator: everyone else; their studentlife.dk history is shown inside their profile.
const CONFIGURATOR_APP_LIST = ['gradcap_configurator', 'studywear_configurator'];
export const WEBSITE_ONLY_FILTER = {
  AND: [
    { events: { some: { sourceApp: 'wordpress' } } },
    { events: { none: { sourceApp: { in: CONFIGURATOR_APP_LIST } } } },
    { orders: { none: {} } },
  ],
};
const sectionFilter = section => (section === 'website' ? WEBSITE_ONLY_FILTER : section === 'configurator' ? { NOT: WEBSITE_ONLY_FILTER } : null);

// Short studentlife.dk summary for the list, from the event snapshots (no history scan).
function websiteSummary(events = []) {
  const pageView = events.find(e => e.eventName === 'page_view' && e.sourceApp === 'wordpress');
  if (!pageView) return null;
  const p = pageView.eventParams || {};
  return {
    pageViews: Number(p.page_views) || 1,
    pagesSeen: Array.isArray(p.pages_seen) ? p.pages_seen.length : 1,
    firstPage: p.first_page || null,
    lastPage: p.page_path || null,
    lastPageTitle: p.page_title || null,
    landingSource: p.landing_source || null,
    lastSeenAt: pageView.updatedAt,
    clickedConfigurator: events.some(e => e.eventName === 'configurator_entry_click'),
  };
}

export const getVisitors = async (req, res) => {
  try {
    const { search = '', educationType = '', packageType = '', purchased = '', section = '' } = req.query;
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const skip = (page - 1) * limit;

    const where = {};
    if (educationType) {
      const normalized = normalizeEducationType(educationType);
      if (normalized) {
        where.educationType = normalized;
      }
    }
    if (packageType) {
      if (packageType === 'none') where.packagePreference = null;
      else {
        const normalized = normalizePackageType(packageType);
        if (normalized) where.packagePreference = normalized;
      }
    }
    if (purchased === 'yes') where.orders = { some: { status: 'purchased' } };
    if (purchased === 'no') where.orders = { none: { status: 'purchased' } };
    const sectionWhere = sectionFilter(section);
    if (sectionWhere) where.AND = [sectionWhere];
    const term = String(search).trim();
    if (term) {
      where.OR = [
        { school: { contains: term } },
        { visitorId: { contains: term } },
        { name: { contains: term } },
        { email: { contains: term } },
      ];
    }

    const [visitors, total] = await Promise.all([
      prisma.visitor.findMany({
        where,
        skip,
        take: limit,
        orderBy: { lastVisitAt: 'desc' },
        include: {
          orders: {
            where: { status: 'purchased' },
            select: { id: true, value: true, currency: true, status: true, orderRef: true, transactionId: true, sourceOrderId: true, sourceOrderNumber: true, configurator: true, createdAt: true, updatedAt: true }
          },
          events: {
            where: {
              OR: [
                { eventName: { in: ['iframe_crash', 'iframe_stuck', 'playcanvas_crash'] } },
                { sourceApp: 'wordpress', eventName: { in: ['page_view', 'configurator_entry_click'] } },
              ],
            },
            select: { id: true, eventName: true, sourceApp: true, eventParams: true, createdAt: true, updatedAt: true }
          },
          _count: { select: { orders: true, sessions: true } }
        }
      }),
      prisma.visitor.count({ where }),
    ]);
    // Tab counts: same filters, per section.
    const { AND: _section, ...baseWhere } = where;
    const [configuratorCount, websiteCount] = await Promise.all([
      prisma.visitor.count({ where: { ...baseWhere, AND: [{ NOT: WEBSITE_ONLY_FILTER }] } }),
      prisma.visitor.count({ where: { ...baseWhere, AND: [WEBSITE_ONLY_FILTER] } }),
    ]);

    const safeVisitors = visitors.map(v => {
      const ordersList = uniqueOrders(v.orders || []);
      const crashEvents = (v.events || []).filter(e => ['iframe_crash', 'iframe_stuck', 'playcanvas_crash'].includes(e.eventName));
      const website = websiteSummary(v.events || []);
      const totalSpent = ordersList.reduce((sum, o) => sum + (Number(o.value) || 0), 0);
      return {
        ...v,
        id: Number(v.id),
        orders: ordersList.map(o => ({ ...o, id: Number(o.id) })),
        events: crashEvents.map(e => ({ ...e, id: Number(e.id) })),
        website,
        hasCrash: crashEvents.length > 0,
        crashCount: crashEvents.length,
        totalSpent,
        currency: ordersList[0]?.currency || 'DKK',
      };
    });

    res.json({
      visitors: safeVisitors,
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit)),
      sectionCounts: { configurator: configuratorCount, website: websiteCount },
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
};
