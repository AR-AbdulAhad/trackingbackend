// Prisma's upsert on MySQL is "find, then insert": two requests for the same visitor and event
// arriving together (e.g. 25% and 50% scroll) can both insert, and the second fails on the unique
// key. The row exists by then, so update it instead.
export async function saveEventSnapshot(db, visitorId, eventName, data) {
  const where = { visitorId_eventName: { visitorId, eventName } };
  try {
    await db.event.upsert({ where, update: data, create: { visitorId, eventName, ...data } });
  } catch (error) {
    if (error.code !== 'P2002') throw error;
    await db.event.update({ where, data });
  }
}
