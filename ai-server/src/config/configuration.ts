import { registerAs } from '@nestjs/config';
import * as z from 'zod';

// 共用预处理
const splitCors = z.preprocess((raw) => {
    if (typeof raw !== 'string')  return raw;
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
}, z.array(z.string().min(1)).optional());


const AppSchema = z.object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    // CORS_ORIGINS: splitCors.default([]),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'trace']).default('info'),
});

export type AppConfig = z.infer<typeof AppSchema>;

export default registerAs('app', () => AppSchema.parse(process.env));


// database 空间
const DatabaseSchema = z.object({
  url: z.url(),
});
export type DatabaseConfig = z.infer<typeof DatabaseSchema>;

export const databaseConfig = registerAs('database', () => {
  return DatabaseSchema.parse({
    url: process.env.DATABASE_URL,
  });
});


// redis 空间
const RedisSchema = z.object({
  url: z.url(),
});
export type RedisConfig = z.infer<typeof RedisSchema>;

export const redisConfig = registerAs('redis', () => {
  return RedisSchema.parse({
    url: process.env.REDIS_URL,
  });
});

// JWT 空间
const JwtSchema = z.object({
  secret: z.string().min(1),
  expiresIn: z.string().min(1).default('1h'),
});
export type JwtConfig = z.infer<typeof JwtSchema>;

export const jwtConfig = registerAs('jwt', () => {
  return JwtSchema.parse({
    secret: process.env.JWT_SECRET,
    expiresIn: process.env.JWT_EXPIRES_IN,
  });
});


const DBSchema = z.object({
  host: z.string().default('localhost'),
  port: z.coerce.number().int().positive().default(5432),
  database: z.string().default('mydb'),
  username: z.string().default('postgres'),
  password: z.string().default('password'),
  type: z.enum(['postgres', 'mysql', 'sqlite']).default('postgres'),
});

export type DBConfig = z.infer<typeof DBSchema>;

export const dbConfig = registerAs('db', () => {
  return DBSchema.parse({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: process.env.DB_DATABASE,
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    type: process.env.DB_TYPE,
  });
});