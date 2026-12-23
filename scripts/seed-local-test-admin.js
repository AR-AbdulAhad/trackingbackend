// Creates a dashboard login for LOCAL testing only. Refuses any database that is not on localhost.
//   DATABASE_URL=mysql://root:@localhost:3306/sl_tracking_local node scripts/seed-local-test-admin.js
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

export const LOCAL_TEST_ADMIN = { email: 'test@local.test', password: 'local-test-123' };

const url = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error('Refusing: DATABASE_URL is not a localhost database.');
  process.exit(1);
}
const prisma = new PrismaClient();
const passwordHash = await bcrypt.hash(LOCAL_TEST_ADMIN.password, 10);
await prisma.adminUser.upsert({
  where: { email: LOCAL_TEST_ADMIN.email },
  update: { passwordHash, role: 'SUPERADMIN' },
  create: { email: LOCAL_TEST_ADMIN.email, displayName: 'Local Test', passwordHash, role: 'SUPERADMIN', pageAccess: [] },
});
console.log(`Local test admin ready: ${LOCAL_TEST_ADMIN.email} (password in this file)`);
await prisma.$disconnect();
