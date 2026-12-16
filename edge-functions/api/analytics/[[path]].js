import { relay } from '../../../server/edge.mjs';
export default function onRequest(ctx) { return relay(ctx, 'analytics'); }
