'use strict';

// Token budget for Gemini Decisions, tracked per bucket. A bucket stands for
// one quota pool (one API key / one Google Cloud project behind it): keys
// from different projects have independent quotas and never share a bucket,
// while concurrent workers using the same key still draw from that key's
// single bucket. Requests reserve their estimated tokens BEFORE being sent;
// when a response returns, the reservation is settled against the real
// usage. A request that times out with an unknown server state keeps its
// reservation until the window expires, because the tokens may already have
// been spent server-side.

const IMAGE_TOKENS = { low: 280, medium: 560, high: 1120, ultra_high: 2240 };
const RESOLUTIONS = ['low', 'medium', 'high', 'ultra_high'];

function estimateTextTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

function createTokenBudget(options = {}) {
  const limitPerMinute = Math.max(1000, Number(options.limitPerMinute) || 45000);
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const windowMs = Math.max(1000, Number(options.windowMs) || 60000);
  const reservations = new Map();
  const calibration = new Map(); // resolution -> actual/estimated image token factor
  let sequence = 0;

  const prune = () => {
    const cutoff = now();
    for (const [id, item] of reservations) {
      if (item.expiresAt <= cutoff) reservations.delete(id);
    }
  };

  const used = bucket => [...reservations.values()]
    .filter(item => item.bucket === bucket)
    .reduce((sum, item) => sum + item.tokens, 0);

  function available(bucket = 'default') {
    prune();
    return Math.max(0, limitPerMinute - used(bucket));
  }

  function reserve(tokens, reservationOptions = {}) {
    prune();
    const bucket = reservationOptions.bucket || 'default';
    const wanted = Math.max(0, Math.round(Number(tokens) || 0));
    const room = limitPerMinute - used(bucket);
    if (wanted > room) return { ok: false, tokens: wanted, available: Math.max(0, room), bucket };
    const id = `r${++sequence}`;
    reservations.set(id, {
      tokens: wanted,
      bucket,
      expiresAt: now() + (Number(reservationOptions.windowMs) || windowMs)
    });
    return { ok: true, id, tokens: wanted, bucket, available: Math.max(0, limitPerMinute - used(bucket)) };
  }

  // Replace a reservation with the real token count from usage. Unknown ids
  // (already expired) are ignored.
  function settle(id, actualTokens) {
    const item = reservations.get(id);
    if (!item) return false;
    item.tokens = Math.max(0, Math.round(Number(actualTokens) || 0));
    return true;
  }

  function release(id) {
    return reservations.delete(id);
  }

  function imageTokens(resolution) {
    const base = IMAGE_TOKENS[resolution] ?? IMAGE_TOKENS.high;
    return Math.round(base * (calibration.get(resolution) ?? 1));
  }

  // Learn from a real response: actual image tokens vs the estimate we used.
  function calibrate(resolution, estimatedImageTokens, actualImageTokens) {
    const est = Number(estimatedImageTokens);
    const act = Number(actualImageTokens);
    if (!RESOLUTIONS.includes(resolution) || !(est > 0) || !(act >= 0)) return null;
    const factor = Math.min(4, Math.max(0.25, act / est));
    calibration.set(resolution, factor);
    return factor;
  }

  function estimateRequest(text, imageCount, resolution) {
    return estimateTextTokens(text) + Math.max(0, Number(imageCount) || 0) * imageTokens(resolution);
  }

  function snapshot(bucket) {
    prune();
    if (bucket) return { bucket, limitPerMinute, available: available(bucket) };
    const buckets = {};
    for (const item of reservations.values()) buckets[item.bucket] = available(item.bucket);
    return { limitPerMinute, buckets, activeReservations: reservations.size };
  }

  return {
    limitPerMinute,
    available,
    reserve,
    settle,
    release,
    imageTokens,
    calibrate,
    estimateRequest,
    snapshot
  };
}

module.exports = { IMAGE_TOKENS, RESOLUTIONS, estimateTextTokens, createTokenBudget };
