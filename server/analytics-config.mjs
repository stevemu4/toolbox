// Configure ANALYTICS_ADMIN_HASH in EdgeOne environment variables (salted scrypt$... or 64-char sha256 hex).
// Do not commit production password hashes to source control; leaving this empty fails closed with HTTP 503.
export const adminHash = '';

