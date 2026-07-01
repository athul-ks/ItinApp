import * as Sentry from '@sentry/nextjs';
import { TRPCError, initTRPC } from '@trpc/server';
import superjson from 'superjson';
import { ZodError } from 'zod';

import { getServerAuthSession } from '@itinapp/auth';
import { prisma as db } from '@itinapp/db';

// 1. Context: Updated to accept 'headers' (Standard for App Router)
// This works for both Client Requests (API Route) and Server Requests (RSC)
export const createTRPCContext = async (opts: { headers: Headers }) => {
  const session = await getServerAuthSession();
  return {
    db,
    session,
    ...opts,
  };
};

// 2. Initialization
const t = initTRPC.context<typeof createTRPCContext>().create({
  transformer: superjson,
  errorFormatter({ shape, error }) {
    return {
      ...shape,
      data: {
        ...shape.data,
        zodError: error.cause instanceof ZodError ? error.cause.flatten() : null,
      },
    };
  },
});

// 3. Auth Middleware
const enforceUserIsAuthed = t.middleware(({ ctx, next }) => {
  if (!ctx.session?.user) {
    throw new TRPCError({ code: 'UNAUTHORIZED' });
  }
  return next({
    ctx: {
      session: { ...ctx.session, user: ctx.session.user },
    },
  });
});

const errorLoggingMiddleware = t.middleware(async ({ path, type, next }) => {
  const result = await next();
  if (!result.ok) {
    console.error(`tRPC failed on ${path}: ${result.error.message}`);

    // SECURITY: Scrub error object before sending to Sentry to prevent PII leakage
    // Only copy safe properties as mandated by the UK Data Use and Access Act 2025
    const scrubbedError = new Error(result.error.message);
    scrubbedError.name = result.error.name;
    scrubbedError.stack = result.error.stack;

    Sentry.captureException(scrubbedError, {
      extra: { path, type },
    });
  }
  return result;
});

// 4. Exports
export const createTRPCRouter = t.router;
export const publicProcedure = t.procedure.use(errorLoggingMiddleware);
export const protectedProcedure = t.procedure.use(errorLoggingMiddleware).use(enforceUserIsAuthed);
export const createCallerFactory = t.createCallerFactory;
