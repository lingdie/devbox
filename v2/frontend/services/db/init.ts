import { PrismaClient as CockroachPrismaClient } from 'prisma/generated/client';
import type { PrismaClient as PrismaClientType } from 'prisma/generated/client';
import { PrismaClient as PostgreSQLPrismaClient } from 'prisma/generated/postgresql-client';

const provider = (process.env.DATABASE_PROVIDER || 'cockroachdb').toLowerCase();

const createPrismaClient = (): PrismaClientType => {
  if (provider === 'postgresql') {
    return new PostgreSQLPrismaClient({
      // log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error']
    }) as unknown as PrismaClientType;
  }

  if (provider !== 'cockroachdb') {
    throw new Error(
      `Unsupported DATABASE_PROVIDER "${provider}". Supported values are cockroachdb and postgresql.`
    );
  }

  return new CockroachPrismaClient({
    // log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error']
  });
};
const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClientType | undefined;
};

export const devboxDB = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = devboxDB;
}
