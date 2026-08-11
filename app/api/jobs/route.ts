import { createClipPlan } from "@/lib/server/artifacts";
import { ensureDatabase, getD1, getMediaBucket } from "@/lib/server/db";
import {
  ApiError,
  apiErrorResponse,
  json,
  parseJson,
  requireApiUser,
} from "@/lib/server/http";
import { analyzeWithProvider } from "@/lib/server/providers";
import { getSource } from "@/lib/server/sources";
import {
  normalizeTranscriptForAi,
  splitTranscriptWindows,
} from "@/lib/transcript.mjs";
import {
  cleanupSourceArtifacts,
  isTerminalTranscriptFailure,
} from "@/lib/server/media-cleanup";
import { optionalEnv } from "@/lib/server/env";
import {
  automaticRenderUploadEnabled,
  dispatchRender,
  publicRenderState,
  type RenderColumns,
} from "@/lib/server/render";

type JobRecord = RenderColumns & {
  id: string;
  source_id: string;
  source_url: string | null;
  status: string;
  transcript_source: string | null;
  ai_provider: string | null;
  openrouter_model: string | null;
  usage_json: string | null;
  result_json: string | null;
  error_message: string | null;
  created_at: number;
  updated_at: number;
};

function publicJob(job: JobRecord) {
  return {
    id: job.id,
    sourceId: job.source_id,
    sourceUrl: job.source_url,
    status: job.status,
    transcriptSource: job.transcript_source,
    provider: job.ai_provider,
    model: job.openrouter_model,
    usage: job.usage_json ? JSON.parse(job.usage_json) : null,
    result: job.result_json ? JSON.parse(job.result_json) : null,
    error: job.error_message,
    render: publicRenderState(job),
    createdAt: job.created_at,
    updatedAt: job.updated_at,
  };
}

export async function GET(request: Request) {
  try {
    const user = requireApiUser(request);
    await ensureDatabase();
    const result = await getD1()
      .prepare(
        `SELECT j.id, j.source_id, s.source_url, j.status,
          j.transcript_source, j.openrouter_model,
          COALESCE(j.ai_provider_v2, j.ai_provider) AS ai_provider,
          j.usage_json, j.result_json, j.error_message, j.render_status,
          j.render_result_json, j.render_error_message, j.render_updated_at,
          j.created_at, j.updated_at
         FROM analysis_jobs j
         LEFT JOIN sources s ON s.id = j.source_id AND s.owner_id = j.owner_id
         WHERE j.owner_id = ? ORDER BY j.created_at DESC LIMIT 50`,
      )
      .bind(user.id)
      .all<JobRecord>();
    return json({ jobs: result.results.map(publicJob) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  let jobId: string | null = null;
  let ownerId: string | null = null;
  try {
    const user = requireApiUser(request);
    ownerId = user.id;
    const body = await parseJson<{
      sourceId?: string;
      transcript?: string;
      transcriptSource?: "provided_transcript" | "provided_captions";
    }>(request);
    if (!body.sourceId) throw new ApiError(400, "sourceId is required.");
    const source = await getSource(user.id, body.sourceId);
    let transcript = String(body.transcript ?? "").trim();
    if (transcript.length > 500_000) {
      throw new ApiError(413, "Transcript exceeds the 500,000 character limit.");
    }
    let transcriptSource =
      body.transcriptSource === "provided_captions"
        ? "provided_captions"
        : "provided_transcript";
    if (!transcript) {
      const storedTranscript = await getD1()
        .prepare(
          "SELECT object_key FROM source_transcripts WHERE source_id = ? AND owner_id = ? LIMIT 1",
        )
        .bind(source.id, user.id)
        .first<{ object_key: string }>();
      if (storedTranscript?.object_key) {
        const object = await getMediaBucket().get(storedTranscript.object_key);
        if (object) {
          transcript = (await object.text()).trim().slice(0, 500_000);
          transcriptSource = "downloaded_captions";
        }
      }
    }
    transcript = normalizeTranscriptForAi(transcript, 500_000);
    jobId = crypto.randomUUID();
    const now = Date.now();
    const ownerKey = user.id.replace(/[^a-zA-Z0-9._-]/g, "_");
    const transcriptObjectKey = transcript
      ? `${ownerKey}/jobs/${jobId}/transcript.txt`
      : null;
    if (transcriptObjectKey) {
      await getMediaBucket().put(transcriptObjectKey, transcript, {
        httpMetadata: { contentType: "text/plain; charset=utf-8" },
        customMetadata: { jobId, sourceId: source.id },
      });
    }
    await ensureDatabase();
    await getD1()
      .prepare(
        `INSERT INTO analysis_jobs (
          id, owner_id, source_id, status, transcript_source,
          transcript_object_key, created_at, updated_at
        ) VALUES (?, ?, ?, 'processing', ?, ?, ?, ?)`,
      )
      .bind(
        jobId,
        user.id,
        source.id,
        transcriptSource,
        transcriptObjectKey,
        now,
        now,
      )
      .run();

    const transcriptWindows = splitTranscriptWindows(transcript);
    const analyses = [];
    for (const transcriptWindow of transcriptWindows.length
      ? transcriptWindows
      : [transcript]) {
      analyses.push(
        await analyzeWithProvider({
          ownerId: user.id,
          source,
          transcript: transcriptWindow,
        }),
      );
    }
    const firstAnalysis = analyses[0];
    const provider = firstAnalysis.provider;
    const model = firstAnalysis.model;
    const usage = analyses.some((item) => item.usage)
      ? analyses.reduce(
          (total, item) => ({
            inputTokens: total.inputTokens + (item.usage?.inputTokens ?? 0),
            cachedInputTokens:
              total.cachedInputTokens + (item.usage?.cachedInputTokens ?? 0),
            outputTokens: total.outputTokens + (item.usage?.outputTokens ?? 0),
            reasoningOutputTokens:
              total.reasoningOutputTokens +
              (item.usage?.reasoningOutputTokens ?? 0),
            totalTokens: total.totalTokens + (item.usage?.totalTokens ?? 0),
          }),
          {
            inputTokens: 0,
            cachedInputTokens: 0,
            outputTokens: 0,
            reasoningOutputTokens: 0,
            totalTokens: 0,
          },
        )
      : null;
    const analysis = {
      summary:
        analyses.length === 1
          ? firstAnalysis.analysis.summary
          : `Compared highlights across ${analyses.length} transcript windows. ${firstAnalysis.analysis.summary}`,
      moments: analyses
        .flatMap((item) => item.analysis.moments)
        .sort((left, right) => right.confidence - left.confidence)
        .slice(0, 8),
    };
    const plan = createClipPlan({
      jobId,
      sourceId: source.id,
      sourceTitle: source.title,
      sourceType: source.source_type,
      analysis,
    });
    const completedAt = Date.now();
    const legacyProvider = provider === "codex" ? "openrouter" : provider;
    await getD1()
      .prepare(
        `UPDATE analysis_jobs
         SET status = 'completed', ai_provider = ?, ai_provider_v2 = ?,
           openrouter_model = ?, usage_json = ?, result_json = ?,
           updated_at = ? WHERE id = ? AND owner_id = ?`,
      )
      .bind(
        legacyProvider,
        provider,
        model,
        usage ? JSON.stringify(usage) : null,
        JSON.stringify(plan),
        completedAt,
        jobId,
        user.id,
      )
      .run();
    let render = null;
    if (automaticRenderUploadEnabled()) {
      const renderQueuedAt = Date.now();
      await getD1()
        .prepare(
          `UPDATE analysis_jobs SET render_status = 'queued',
            render_result_json = NULL, render_error_message = NULL,
            render_updated_at = ? WHERE id = ? AND owner_id = ?`,
        )
        .bind(renderQueuedAt, jobId, user.id)
        .run();
      render = {
        status: "queued" as const,
        result: null,
        error: null,
        updatedAt: renderQueuedAt,
      };
      const callbackBaseUrl = (
        optionalEnv("CLIPPILOT_PUBLIC_BASE_URL") ?? new URL(request.url).origin
      ).replace(/\/$/, "");
      try {
        await dispatchRender({ jobId, callbackBaseUrl });
      } catch (dispatchError) {
        const renderError =
          dispatchError instanceof Error
            ? dispatchError.message.slice(0, 1000)
            : "Render dispatch failed.";
        const failedAt = Date.now();
        await getD1()
          .prepare(
            `UPDATE analysis_jobs SET render_status = 'failed',
              render_error_message = ?, render_updated_at = ?
             WHERE id = ? AND owner_id = ?`,
          )
          .bind(renderError, failedAt, jobId, user.id)
          .run();
        render = {
          status: "failed" as const,
          result: null,
          error: renderError,
          updatedAt: failedAt,
        };
      }
    }
    return json(
      {
        job: {
          id: jobId,
          sourceId: source.id,
          sourceUrl: source.source_url,
          status: "completed",
          transcriptSource,
          provider,
          model,
          usage,
          result: plan,
          error: null,
          render,
          createdAt: now,
          updatedAt: completedAt,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    if (jobId && ownerId) {
      const message =
        error instanceof Error ? error.message.slice(0, 1000) : "Job failed.";
      await getD1()
        .prepare(
          `UPDATE analysis_jobs SET status = 'failed', error_message = ?,
            updated_at = ? WHERE id = ? AND owner_id = ?`,
        )
        .bind(message, Date.now(), jobId, ownerId)
        .run()
        .catch(() => undefined);
      if (isTerminalTranscriptFailure(message)) {
        const failedJob = await getD1()
          .prepare(
            "SELECT source_id FROM analysis_jobs WHERE id = ? AND owner_id = ? LIMIT 1",
          )
          .bind(jobId, ownerId)
          .first<{ source_id: string }>()
          .catch(() => null);
        if (failedJob?.source_id) {
          await cleanupSourceArtifacts(failedJob.source_id, ownerId).catch(
            () => undefined,
          );
        }
      }
    }
    return apiErrorResponse(error);
  }
}
