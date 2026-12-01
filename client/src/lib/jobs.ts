import { apiRequest } from "./queryClient";
import { describeFailure, retryable } from "./http-errors";

export type JobStatus = "queued" | "running" | "done" | "failed";
export interface JobProgress { percent: number; stage: string; detail: string }
export interface Job<T = any> {
  id: string; kind: string; status: JobStatus; progress: JobProgress;
  result?: T; statusCode?: number; error?: string;
  createdAt: string; startedAt?: string; finishedAt?: string;
}

const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * POST to a job-backed endpoint; the server answers 202 with the job. When
 * the host in front of the app refuses the request (see HostError) it is
 * sent again, twice at most: the app never saw it. If a job is found
 * running after a refusal, the first try did get through, and that job is
 * the one to follow.
 */
export async function startJob(url: string, body?: unknown): Promise<Job> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await apiRequest("POST", url, body ?? {});
      const data = await res.json();
      if (!data?.jobId) throw new Error("The server did not start a background job");
      return { id: data.jobId, kind: data.kind, status: "queued", progress: { percent: 0, stage: "Queued", detail: "" }, createdAt: new Date().toISOString() };
    } catch (err) {
      if (!retryable(err) || attempt >= 2) throw err;
      await pause(attempt === 0 ? 2000 : 5000);
      const active = await fetch("/api/jobs/active", { credentials: "include" }).then(r => (r.ok ? r.json() : null)).catch(() => null);
      if (active?.id) return active as Job;
    }
  }
}

export async function fetchJob<T = any>(id: string): Promise<Job<T>> {
  const res = await fetch(`/api/jobs/${id}`, { credentials: "include" });
  if (res.status === 404) throw new Error(`Job ${id} not found`);
  if (!res.ok) throw describeFailure(res.status, await res.text().catch(() => ""), res.headers.get("content-type"));
  return res.json();
}

/**
 * Poll until the job finishes; resolves with the handler's result. One
 * failed poll is not a failed job: the plan is still being built on the
 * server, so a dropped connection or a refusal from the host is waited out
 * (up to ten polls in a row) before giving up.
 */
export async function waitForJob<T = any>(id: string, onProgress?: (p: JobProgress) => void, intervalMs = 1000): Promise<T> {
  let misses = 0;
  for (;;) {
    let job: Job<T>;
    try { job = await fetchJob<T>(id); misses = 0; }
    catch (err) {
      const gone = err instanceof Error && err.message.endsWith("not found");
      if (gone || ++misses >= 10) throw err;
      await pause(Math.min(5000, intervalMs * (1 + misses)));
      continue;
    }
    onProgress?.(job.progress);
    if (job.status === "done") return job.result as T;
    if (job.status === "failed") throw new Error(job.error || "The job failed");
    await pause(intervalMs);
  }
}

/** Start and wait: the drop-in for what used to be one long request. */
export async function runJob<T = any>(url: string, body?: unknown, onProgress?: (p: JobProgress) => void): Promise<T> {
  const job = await startJob(url, body);
  return waitForJob<T>(job.id, onProgress);
}
