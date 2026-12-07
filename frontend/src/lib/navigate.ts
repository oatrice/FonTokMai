/**
 * Full-page navigation helper.
 *
 * Kept in its own module so tests can mock navigation without touching
 * jsdom's read-only `window.location` (#372).
 */
export function navigateTo(url: string): void {
  window.location.assign(url);
}
