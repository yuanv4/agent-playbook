export function assertLiveCodingReceipt(value, request) {
  if (!value || typeof value !== 'object') throw new Error('invalid live coding receipt');
  if (value.action !== request.liveCoding?.action) throw new Error('live coding action mismatch');
  if (typeof value.available !== 'boolean' || typeof value.enabled_for_session !== 'boolean' || typeof value.has_started !== 'boolean' ||
      (Object.hasOwn(value, 'compile_supported') && typeof value.compile_supported !== 'boolean')) {
    throw new Error('invalid live coding status fields');
  }
}
