import type { Page, Request } from "@playwright/test";

/**
 * Known public font CSS/CDN hosts. e2e must not depend on the network; the
 * browser fallback font is fine because this suite asserts no timings.
 * cdn.jsdelivr.net is included only for /npm/@fontsource paths (see isPublicFontStylesheet).
 */
const PUBLIC_FONT_HOSTS = [
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "fonts.bunny.net",
  "use.typekit.net",
  "p.typekit.net",
  "api.fontshare.com",
  "cdn.fontshare.com",
  "rsms.me",
  "fonts.cdnfonts.com",
  "cdn.jsdelivr.net",
] as const;

const PUBLIC_FONT_HOST_SET = new Set<string>(PUBLIC_FONT_HOSTS);

function pageOriginOf(page: Page): string {
  const current = page.url();
  if (current && current !== "about:blank") return new URL(current).origin;
  return new URL(process.env.BASE_URL ?? `http://localhost:${process.env.PORT ?? 4398}`).origin;
}

function isPublicFontStylesheet(url: URL): boolean {
  if (!PUBLIC_FONT_HOST_SET.has(url.hostname)) return false;
  // jsdelivr is a general CDN; only block Fontsource packages.
  if (url.hostname === "cdn.jsdelivr.net") {
    return url.pathname.startsWith("/npm/@fontsource");
  }
  return true;
}

/**
 * Shared predicate for route aborts and console-error filtering.
 * Blocks cross-origin font files, and cross-origin stylesheets from known public font hosts.
 */
export function isBlockedFontRequest(
  requestUrl: string,
  pageOrigin: string,
  resourceType?: string,
): boolean {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return false;
  }
  if (url.origin === pageOrigin) return false;

  if (resourceType === "font") return true;
  if (resourceType === "stylesheet") return isPublicFontStylesheet(url);

  // Console errors have no resourceType; match the same traffic by URL shape.
  if (resourceType === undefined) {
    if (isPublicFontStylesheet(url)) return true;
    return /\.(woff2?|ttf|otf|eot)(\?|$)/i.test(url.pathname);
  }
  return false;
}

function shouldAbortRequest(request: Request, pageOrigin: string): boolean {
  return isBlockedFontRequest(request.url(), pageOrigin, request.resourceType());
}

export async function blockFonts(page: Page): Promise<void> {
  await page.route("**/*", (route) => {
    if (shouldAbortRequest(route.request(), pageOriginOf(page))) {
      return route.abort();
    }
    return route.continue();
  });
}

/** Console errors and uncaught page errors. Aborted font requests are filtered by the same predicate as the route. */
export function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !isBlockedFontRequest(message.location().url, pageOriginOf(page))
    ) {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  return errors;
}

/** The island hydrates after `load`. Always wait for the API before calling it. */
export async function waitForBenchApi(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__bench !== undefined);
}
