import { isDomainMatch } from "./domain.js";
import type { NavigationMode, SessionMeta, SiteGroup } from "./types.js";

export function resolvePrivateLaunchDomains(
  targetMeta: SessionMeta,
  siteGroups: SiteGroup[]
): string[] {
  const domains = new Set<string>(targetMeta.domains || []);
  if (targetMeta.siteKey.startsWith("group:")) {
    const groupId = targetMeta.siteKey.slice("group:".length);
    const grp = siteGroups.find((g) => g.id === groupId && g.enabled);
    if (grp) {
      for (const d of grp.domains) domains.add(d);
    }
  }
  return Array.from(domains);
}

export function resolvePrivateLaunchUrl(params: {
  targetMeta: SessionMeta;
  scopeDomains: string[];
  sourceUrl?: string;
  navigationMode: NavigationMode;
}): string {
  const { targetMeta, scopeDomains, sourceUrl, navigationMode } = params;
  const exactOnly = targetMeta.scopeMode === "exact";

  if (sourceUrl && (sourceUrl.startsWith("http://") || sourceUrl.startsWith("https://"))) {
    try {
      const parsed = new URL(sourceUrl);
      const host = parsed.hostname.toLowerCase();
      const sourceMatches = scopeDomains.some((d) => isDomainMatch(host, d, exactOnly));
      if (sourceMatches) {
        if (navigationMode === "keep_url") {
          return sourceUrl;
        }
        if (navigationMode === "origin_root") {
          return `${parsed.origin}/`;
        }
        if (navigationMode === "saved_url" && targetMeta.landingUrl) {
          return targetMeta.landingUrl;
        }
        return `${parsed.origin}/`;
      }
    } catch {
      // fall through
    }
  }

  if (
    targetMeta.landingUrl &&
    (targetMeta.landingUrl.startsWith("http://") ||
      targetMeta.landingUrl.startsWith("https://"))
  ) {
    return targetMeta.landingUrl;
  }

  const fallbackDomain = scopeDomains[0] || targetMeta.domains[0] || "example.com";
  const isLocal =
    fallbackDomain.startsWith("localhost") || fallbackDomain.startsWith("127.");
  return `${isLocal ? "http" : "https"}://${fallbackDomain}/`;
}

export function isBlankNewTabUrl(url?: string): boolean {
  if (!url) return true;
  return (
    url === "about:blank" ||
    url === "chrome://newtab/" ||
    url === "chrome://newtab" ||
    url === "edge://newtab/" ||
    url === "brave://newtab/"
  );
}
