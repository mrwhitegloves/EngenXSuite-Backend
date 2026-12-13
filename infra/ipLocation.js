import { isIP } from 'node:net';
import { logger } from './logger.js';

// The only place that asks where an internet address is (GeoJS: free, HTTPS, no account).
// Only the address itself is sent. The answer is the place of the internet provider's network:
// right for the country, usually near for the city, and wrong behind a VPN.

const TIMEOUT_MS = 4000;

const isPrivate = (ip) =>
  /^(::1$|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|f[cd]|fe80:)/i.test(ip);

const text = (value) => (typeof value === 'string' && value ? value.slice(0, 120) : undefined);

/**
 * @param {string} address
 * @returns {Promise<{ city?: string, region?: string, country?: string, network?: string } | null>}
 *   null when it cannot be told; never throws
 */
export async function locateIp(address) {
  const ip = String(address ?? '').replace(/^::ffff:/i, '');
  if (!isIP(ip) || isPrivate(ip)) return null;
  try {
    const response = await fetch(`https://get.geojs.io/v1/ip/geo/${ip}.json`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Status ${response.status}`);
    const found = await response.json();
    if (!text(found.country)) return null;
    return {
      city: text(found.city),
      region: text(found.region),
      country: text(found.country),
      network: text(found.organization_name),
    };
  } catch (error) {
    logger.warn({ err: error }, 'The place of an address could not be looked up');
    return null;
  }
}
