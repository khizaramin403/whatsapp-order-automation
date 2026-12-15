import dotenv from "dotenv";

dotenv.config();

export default {
  schema: "prisma/schema.prisma",
  migrations: {
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    url: process.env.DATABASE_MIGRATE_URL || process.env.DATABASE_URL,
  },
};
