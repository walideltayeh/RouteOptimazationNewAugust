import { describe, it, expect } from "vitest";
import { describeFailure, HostError, retryable } from "../client/src/lib/http-errors";

const GOOGLE_403 = `<html><head> <meta http-equiv="content-type" content="text/html;charset=utf-8"> <title>403 Forbidden</title> </head> <body text=#000000 bgcolor=#ffffff> <h1>Error: Forbidden</h1> <h2>Your client does not have permission to get URL <code>/api/optimize</code> from this server.</h2> <h2></h2> </body></html>`;

describe("a failed reply, in words", () => {
  it("shows the app's own message", () => {
    const e = describeFailure(403, JSON.stringify({ message: "Your account is view-only; ask an admin for planner access to make changes" }), "application/json; charset=utf-8");
    expect(e).not.toBeInstanceOf(HostError);
    expect(e.message).toBe("Your account is view-only; ask an admin for planner access to make changes");
    expect(retryable(e)).toBe(false);
  });

  it("says who refused when the host answers with a page of its own, and never shows the page", () => {
    const e = describeFailure(403, GOOGLE_403, "text/html; charset=UTF-8");
    expect(e).toBeInstanceOf(HostError);
    expect((e as HostError).status).toBe(403);
    expect(e.message).toContain("before it reached RouteOptima");
    expect(e.message).not.toContain("<");
    expect(retryable(e)).toBe(true);
    // The same page with no content type at all is still recognised.
    expect(describeFailure(403, GOOGLE_403, null)).toBeInstanceOf(HostError);
  });

  it("tells a server that is restarting from a refusal, and sends neither a timeout nor an app error again", () => {
    expect(describeFailure(503, "<html><body>Service Unavailable</body></html>", "text/html").message).toContain("restarting or still deploying");
    expect(retryable(describeFailure(503, "<html></html>", "text/html"))).toBe(true);
    // A gateway timeout may have reached the app: not repeated blindly.
    expect(retryable(describeFailure(504, "<html></html>", "text/html"))).toBe(false);
    expect(retryable(new Error("An optimization is already running"))).toBe(false);
  });

  it("keeps a short plain-text reply as it is", () => {
    expect(describeFailure(400, "No file uploaded", "text/plain").message).toBe("No file uploaded");
  });
});
