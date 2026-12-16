// First-party interest profile: counts what a visitor has looked at so ad audiences can tell
// "viewed Premium STX three times" apart from "only browsed studywear".
// Pure functions; the events controller stores the result on Visitor.interestProfile.

const INTEREST_EVENTS = new Set(['configurator_started', 'package_selected', 'view_item', 'add_to_cart', 'checkout_started', 'begin_checkout']);
const FUNNEL = ['browsing', 'started', 'add_to_cart', 'checkout', 'purchased'];
const FUNNEL_BY_EVENT = {
  configurator_started: 'started', configurator_step_view: 'started', configurator_progress: 'started',
  configurator_completed: 'started', view_item: 'started', package_selected: 'started',
  add_to_cart: 'add_to_cart', checkout_started: 'checkout', begin_checkout: 'checkout',
  payment_redirect: 'checkout', purchase: 'purchased', purchase_completed: 'purchased',
};
const PACKAGE_NAMES = { luksus: 'luxury', basichue: 'basic' };
export const REPEAT_VIEW_THRESHOLD = 3;

const productFor = sourceApp => (sourceApp === 'studywear_configurator' ? 'studywear' : sourceApp === 'gradcap_configurator' ? 'graduation_cap' : null);
const bump = (map = {}, key) => (key ? { ...map, [key]: (map[key] || 0) + 1 } : map);
const top = (map = {}) => Object.entries(map).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

export function updateInterestProfile(previous, { eventName, sourceApp, educationType, packageType, percentage, now = new Date() }) {
  const profile = { education: {}, package: {}, combo: {}, product: {}, funnel: 'browsing', max_progress: 0, ...(previous || {}) };
  const product = productFor(sourceApp);
  const pkg = packageType ? PACKAGE_NAMES[packageType] || packageType : null;

  if (INTEREST_EVENTS.has(eventName)) {
    profile.education = bump(profile.education, educationType);
    profile.package = bump(profile.package, pkg);
    if (educationType && pkg) profile.combo = bump(profile.combo, `${educationType}:${pkg}`);
    profile.product = bump(profile.product, product);
    profile.last_interest_at = now.toISOString();
  }
  const stage = FUNNEL_BY_EVENT[eventName];
  if (stage && FUNNEL.indexOf(stage) > FUNNEL.indexOf(profile.funnel)) profile.funnel = stage;
  if (Number.isFinite(Number(percentage))) profile.max_progress = Math.max(profile.max_progress, Math.min(100, Number(percentage)));
  return profile;
}

// Compact, non-personal summary that is safe to send to GA4, Meta and Google Ads.
export function summarizeInterest(profile) {
  if (!profile) return { intent_level: 'low' };
  const combo = top(profile.combo);
  const comboViews = combo ? profile.combo[combo] : 0;
  const products = Object.keys(profile.product || {}).filter(key => profile.product[key] > 0);
  const productInterest = products.length > 1 ? 'both' : products[0] || null;
  let intent = 'low';
  if (profile.funnel === 'purchased') intent = 'customer';
  else if (profile.funnel === 'checkout') intent = 'hot';
  else if (profile.funnel === 'add_to_cart' || comboViews >= REPEAT_VIEW_THRESHOLD || profile.max_progress >= 75) intent = 'high';
  else if (profile.funnel === 'started') intent = 'medium';
  return {
    intent_level: intent,
    funnel_stage: profile.funnel,
    ...(productInterest ? { product_interest: productInterest } : {}),
    ...(top(profile.education) ? { top_education: top(profile.education) } : {}),
    ...(top(profile.package) ? { top_package: top(profile.package) } : {}),
    ...(comboViews ? { top_combo_views: comboViews } : {}),
  };
}

// Audience names for the hourly segmentation job.
export function audienceNamesFor(visitor) {
  const names = [];
  if (visitor.educationType) names.push(`education_${visitor.educationType}`);
  if (visitor.packagePreference) names.push(`package_${visitor.packagePreference}`);
  if (visitor.productInterest) names.push(`interest_${visitor.productInterest}`);
  const profile = visitor.interestProfile;
  if (!profile) return names;
  const summary = summarizeInterest(profile);
  names.push(`intent_${summary.intent_level}`);
  if (summary.product_interest === 'studywear') names.push('studywear_only');
  for (const [combo, count] of Object.entries(profile.combo || {})) {
    if (count >= REPEAT_VIEW_THRESHOLD) names.push(`repeat_viewer_${combo.replace(':', '_').toLowerCase()}`);
  }
  if (['started', 'add_to_cart', 'checkout'].includes(profile.funnel)) names.push(`abandoned_${profile.funnel}`);
  return names;
}
