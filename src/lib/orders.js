const text = value => value === undefined || value === null || String(value).trim() === '' ? null : String(value).trim();

// Payment session IDs, business order numbers and tracker row IDs are different identities.
export function orderIdentity({ configurator, orderRef, sourceOrderId }) {
  const ref = text(orderRef);
  const sourceId = text(sourceOrderId);
  if (!ref && !sourceId) throw new Error('A stable order reference or source order ID is required');
  // The same reference must use the same key before and after source-ID enrichment.
  return `${configurator}:${ref ? `ref:${ref}` : `order:${sourceId}`}`;
}

export async function saveTrackedOrder(db, input) {
  const orderRef = text(input.orderRef);
  const sourceOrderId = text(input.sourceOrderId);
  const transactionId = orderIdentity({ ...input, orderRef, sourceOrderId });
  // Adopt an existing pre-migration record so a confirmed payment does not add a second row.
  const aliases = [{ transactionId }];
  if (orderRef) aliases.push({ orderRef }, { transactionId: orderRef });
  if (sourceOrderId) aliases.push({ sourceOrderId });
  // Older success pages recorded the payment session ID (e.g. Flatpay checkout UUID) as orderRef.
  const paymentRef = text(input.paymentRef);
  if (paymentRef) aliases.push({ orderRef: paymentRef }, { transactionId: `${input.configurator}:ref:${paymentRef}` });
  const legacy = await db.order.findFirst({ where: { configurator: input.configurator, OR: aliases }, orderBy: { id: 'asc' } });
  if (legacy && legacy.transactionId !== transactionId) {
    try { await db.order.update({ where: { id: legacy.id }, data: { transactionId } }); }
    catch (error) { if (error.code !== 'P2002') throw error; }
  }
  const details = {
    ...(orderRef ? { orderRef } : {}),
    ...(sourceOrderId ? { sourceOrderId } : {}),
    ...(text(input.sourceOrderNumber) ? { sourceOrderNumber: text(input.sourceOrderNumber) } : {}),
    ...(input.value !== undefined && input.value !== null ? { value: input.value } : {}),
    ...(input.currency ? { currency: input.currency } : {}),
    ...(input.packageType ? { packageType: input.packageType } : {}),
  };
  // The database unique transactionId serializes concurrent HTTP/websocket/webhook deliveries.
  const order = await db.order.upsert({
    where: { transactionId },
    update: input.status === 'purchased' ? { ...details, status: 'purchased' } : {},
    create: { transactionId, visitorId: input.visitorId, configurator: input.configurator, status: input.status, ...details, ...(input.createdAt ? { createdAt: input.createdAt } : {}) },
  });
  if (input.status !== 'purchased' && order.status !== 'purchased') {
    // A delayed cart event cannot downgrade a paid order or overwrite its confirmed value.
    await db.order.updateMany({ where: { id: order.id, status: { not: 'purchased' } }, data: { ...details, status: input.status } });
  }
  return { order, alreadyPurchased: legacy?.status === 'purchased' };
}

export function uniqueOrders(orders = []) {
  // Union overlapping source/transaction/reference aliases without a quadratic scan.
  const parent = orders.map((_, index) => index);
  const owners = new Map();
  const root = index => { while (parent[index] !== index) { parent[index] = parent[parent[index]]; index = parent[index]; } return index; };
  orders.forEach((order, index) => {
    const scope = order.configurator || 'unknown';
    const aliases = [
      text(order.sourceOrderId) && `${scope}:source:${order.sourceOrderId}`,
      text(order.transactionId) && `${scope}:transaction:${order.transactionId}`,
      text(order.orderRef) && `${scope}:ref:${order.orderRef}`,
    ].filter(Boolean);
    for (const key of aliases) {
      if (owners.has(key)) parent[root(index)] = root(owners.get(key));
      else owners.set(key, index);
    }
  });
  const result = new Map();
  const score = row => (row.status === 'purchased' ? 4 : 0) + (row.sourceOrderId ? 2 : 0) + (row.transactionId ? 1 : 0);
  orders.forEach((order, index) => {
    const key = root(index), current = result.get(key);
    if (!current || score(order) > score(current) || (score(order) === score(current) && new Date(order.updatedAt || order.createdAt || 0) > new Date(current.updatedAt || current.createdAt || 0))) result.set(key, order);
  });
  return [...result.values()];
}

// Attach the customer-facing order number to rows recorded under a payment session ID.
export async function attachOrderNumbers(db, items = [], { dryRun = false } = {}) {
  let matched = 0, updated = 0, unmatched = 0;
  for (const item of items) {
    const paymentRef = text(item?.paymentRef);
    const orderNumber = text(item?.orderNumber);
    if (!paymentRef || !orderNumber || paymentRef === orderNumber) { unmatched++; continue; }
    const rows = await db.order.findMany({ where: { OR: [{ orderRef: paymentRef }, { transactionId: { endsWith: `:ref:${paymentRef}` } }] }, select: { id: true, sourceOrderNumber: true } });
    if (!rows.length) { unmatched++; continue; }
    matched++;
    const pending = rows.filter(row => row.sourceOrderNumber !== orderNumber);
    if (!pending.length || dryRun) continue;
    const result = await db.order.updateMany({ where: { id: { in: pending.map(row => row.id) } }, data: {
      sourceOrderNumber: orderNumber,
      ...(text(item.orderId) ? { sourceOrderId: text(item.orderId) } : {}),
    } });
    updated += result.count;
  }
  return { matched, updated, unmatched, dryRun };
}
