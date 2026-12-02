import { onRequest } from '../../../lib/instagram-cloud.js';
import { env } from 'cloudflare:workers';

export const dynamic = 'force-dynamic';
export const GET = (request: Request) => onRequest({ request, db: env.DB });
export const POST = (request: Request) => onRequest({ request, db: env.DB });
