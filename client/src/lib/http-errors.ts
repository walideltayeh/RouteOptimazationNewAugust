/**
 * A reply that did not come from RouteOptima: the hosting service, or a
 * network box between the browser and it, answered with a page of its own
 * (Google's front end in front of the deployment says "403 Forbidden. Your
 * client does not have permission to get URL ..."). The app never saw the
 * request, so nothing was changed and it is safe to send again.
 */
export class HostError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = "HostError"; }
}

/** The error to show for a failed reply: the app's own message, or who refused and what to do. */
export function describeFailure(status: number, text: string, contentType?: string | null): Error {
  // The app answers errors as {message}.
  try { const parsed = JSON.parse(text); if (parsed?.message) return new Error(String(parsed.message)); } catch { /* not JSON */ }
  const html = (contentType ?? "").toLowerCase().includes("html") || /^\s*</.test(text);
  if (!html && text.trim() && text.trim().length <= 300) return new Error(text.trim());
  return new HostError(status,
    status === 403 ? "The hosting service refused this request before it reached RouteOptima (403). Nothing was changed. It is usually a redeploy still switching over, or the network in between (a VPN, a company filter, a blocked country): try again in a minute, and without the VPN if it keeps happening."
    : status === 413 ? "The request was too large for the server (413)."
    : status === 429 ? "The hosting service is limiting requests right now (429). Nothing was changed; try again in a minute."
    : status >= 500 ? `The server did not answer (${status}): it may be restarting or still deploying. Try again in a minute.`
    : `The request was refused (${status}) before it reached RouteOptima.`);
}

/** Refusals worth sending again by themselves: the host said no, or was not ready. */
export const retryable = (err: unknown): boolean => err instanceof HostError && [403, 429, 502, 503].includes(err.status);
