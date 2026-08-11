"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

type AiProvider = "openrouter" | "gemini" | "codex";
type AiMode = "lite" | "quality";
type View = "build" | "jobs" | "settings";
type SourceMode = "youtube" | "upload";

type ClipMoment = {
  startSeconds: number;
  endSeconds: number;
  durationSeconds?: number;
  title: string;
  hook: string;
  socialCaption: string;
  hashtags: string[];
  rationale: string;
  confidence: number;
};

type ClipPlan = {
  summary: string;
  moments: ClipMoment[];
};

type AiUsage = {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
};

type RenderResult = {
  uploads: Array<{
    videoUrl: string | null;
    visibility: "private" | "unlisted" | "public";
    localVideoDeleted: boolean;
    artifact: string;
  }>;
  count: number;
  visibility: "private" | "unlisted" | "public";
  renderedAt: number;
};

type RenderState = {
  status: "queued" | "rendering" | "uploading" | "completed" | "failed";
  result: RenderResult | null;
  error: string | null;
  updatedAt: number | null;
};

type Job = {
  id: string;
  sourceId: string;
  sourceUrl: string | null;
  status: "queued" | "processing" | "completed" | "failed";
  provider: AiProvider | null;
  model: string | null;
  usage: AiUsage | null;
  result: ClipPlan | null;
  error: string | null;
  render: RenderState | null;
  createdAt: number;
};

type ProviderState = {
  provider: AiProvider;
  mode: AiMode;
  model: string;
  available: Record<AiProvider, boolean>;
};

type CodexAuthState = {
  installed: boolean;
  authenticated: boolean;
  version?: string;
  authStatus?: string;
  deviceLogin: {
    state: "idle" | "starting" | "waiting" | "completed" | "failed";
    verificationUrl: string | null;
    userCode: string | null;
    message: string;
    startedAt?: number;
    completedAt?: number | null;
  };
};

type WatchChannel = {
  id: string;
  channelId: string;
  title: string;
  enabled: boolean;
  lastSeenVideoId: string | null;
  lastCheckedAt: number | null;
  error: string | null;
};

type Download = {
  id: string;
  sourceId: string;
  sourceUrl: string;
  status: "queued" | "downloading" | "uploading" | "completed" | "failed";
  progressPercent: number;
  error: string | null;
  createdAt: number;
  updatedAt: number;
};

const initialProviderState: ProviderState = {
  provider: "codex",
  mode: "lite",
  model: "Codex CLI default",
  available: { openrouter: false, gemini: false, codex: false },
};

function providerName(provider: AiProvider) {
  if (provider === "codex") return "Codex CLI";
  if (provider === "gemini") return "Gemini";
  return "OpenRouter";
}

function formatTime(seconds: number) {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, "0")}`;
}

function formatTokens(value: number) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value);
}

async function responseJson(response: Response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? `Request failed (${response.status}).`);
  }
  return payload;
}

function LoginPanel({ onSignedIn }: { onSignedIn: () => void }) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await responseJson(
        await fetch("/api/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username, password }),
        }),
      );
      onSignedIn();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login-shell">
      <section className="login-brand">
        <div className="brand-lockup"><span className="brand-icon">CP</span>ClipPilot</div>
        <div>
          <span className="overline">Private clip workspace</span>
          <h1>One source in.<br />Ready-to-cut moments out.</h1>
          <p>
            Your personal dashboard for finding highlights, writing captions,
            and preparing vertical clips.
          </p>
        </div>
        <div className="login-flow" aria-label="ClipPilot workflow">
          <span>Source</span><i /> <span>Analyze</span><i /> <span>Clip plan</span>
        </div>
      </section>
      <section className="login-card-wrap">
        <form className="login-card" onSubmit={signIn}>
          <span className="overline">Owner access</span>
          <h2>Welcome back</h2>
          <p>This workspace is limited to one account.</p>
          <label>
            Username
            <input
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              required
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary-button" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <small>Protected by an encrypted, HTTP-only session.</small>
        </form>
      </section>
    </main>
  );
}

export default function Home() {
  const [auth, setAuth] = useState<"checking" | "signed-out" | "signed-in">("checking");
  const [view, setView] = useState<View>("build");
  const [provider, setProvider] = useState<ProviderState>(initialProviderState);
  const [capabilities, setCapabilities] = useState({
    ytDlpDownload: false,
    mediaUploads: false,
    codexCliAnalysis: false,
    automaticRenderUpload: false,
    watchlistAutopilot: false,
  });
  const [jobs, setJobs] = useState<Job[]>([]);
  const [downloads, setDownloads] = useState<Download[]>([]);
  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  const [sourceMode, setSourceMode] = useState<SourceMode>("youtube");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [transcript, setTranscript] = useState("");
  const [stage, setStage] = useState<"idle" | "downloading" | "analyzing" | "rendering" | "uploading" | "complete" | "error">("idle");
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("");
  const [toast, setToast] = useState("");
  const [codexAuth, setCodexAuth] = useState<CodexAuthState | null>(null);
  const [codexAuthBusy, setCodexAuthBusy] = useState(false);
  const [watchlist, setWatchlist] = useState<WatchChannel[]>([]);
  const [channelInput, setChannelInput] = useState("");
  const [watchlistBusy, setWatchlistBusy] = useState(false);

  const loadDashboard = useCallback(async () => {
    const [providerPayload, systemPayload, jobsPayload, downloadsPayload, codexAuthPayload, watchlistPayload] = await Promise.all([
      fetch("/api/settings/provider").then(responseJson),
      fetch("/api/system/status").then(responseJson),
      fetch("/api/jobs").then(responseJson),
      fetch("/api/downloads").then(responseJson),
      fetch("/api/codex/auth").then(responseJson).catch(() => null),
      fetch("/api/watchlist").then(responseJson),
    ]);
    setProvider(providerPayload);
    setCapabilities(systemPayload.capabilities);
    setJobs(jobsPayload.jobs ?? []);
    setDownloads(downloadsPayload.downloads ?? []);
    setCodexAuth(codexAuthPayload);
    setWatchlist(watchlistPayload.channels ?? []);
  }, []);

  useEffect(() => {
    const state = codexAuth?.deviceLogin.state;
    if (state !== "starting" && state !== "waiting") return;
    const timer = window.setTimeout(() => {
      fetch("/api/codex/auth")
        .then(responseJson)
        .then(setCodexAuth)
        .catch(() => undefined);
    }, 2_000);
    return () => window.clearTimeout(timer);
  }, [codexAuth]);

  useEffect(() => {
    fetch("/api/auth/session")
      .then(responseJson)
      .then((payload) => {
        const next = payload.authenticated ? "signed-in" : "signed-out";
        setAuth(next);
        if (next === "signed-in") void loadDashboard();
      })
      .catch(() => setAuth("signed-out"));
  }, [loadDashboard]);

  const finishSignIn = () => {
    setAuth("signed-in");
    void loadDashboard();
  };

  const signOut = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    setAuth("signed-out");
    setJobs([]);
    setDownloads([]);
    setSelectedJob(null);
  };

  const refreshJobs = async (highlightId?: string) => {
    const payload = await responseJson(await fetch("/api/jobs"));
    const nextJobs = (payload.jobs ?? []) as Job[];
    setJobs(nextJobs);
    if (highlightId) {
      setSelectedJob(nextJobs.find((job) => job.id === highlightId) ?? null);
    }
  };

  const refreshActivity = useCallback(async () => {
    const [jobsPayload, downloadsPayload] = await Promise.all([
      fetch("/api/jobs").then(responseJson),
      fetch("/api/downloads").then(responseJson),
    ]);
    setJobs(jobsPayload.jobs ?? []);
    setDownloads(downloadsPayload.downloads ?? []);
  }, []);

  const hasActiveWork =
    downloads.some((item) => ["queued", "downloading", "uploading"].includes(item.status)) ||
    jobs.some((item) =>
      ["queued", "processing"].includes(item.status) ||
      ["queued", "rendering", "uploading"].includes(item.render?.status ?? ""),
    );

  useEffect(() => {
    if (auth !== "signed-in" || !hasActiveWork) return;
    const timer = window.setInterval(() => {
      void refreshActivity().catch(() => undefined);
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [auth, hasActiveWork, refreshActivity]);

  const pollRender = async (job: Job) => {
    let current = job.render;
    for (;;) {
      if (current?.status === "failed") {
        throw new Error(current.error ?? "Rendering or YouTube upload failed.");
      }
      if (current?.status === "completed") {
        const count = current.result?.count ?? current.result?.uploads.length ?? 0;
        setSelectedJob({ ...job, render: current });
        setStage("complete");
        setMessage(`${count} public Short${count === 1 ? "" : "s"} uploaded. Local rendered video deleted.`);
        await refreshJobs(job.id);
        return;
      }
      const uploading = current?.status === "uploading";
      setStage(uploading ? "uploading" : "rendering");
      setMessage(
        uploading
          ? "Uploading the finished Short publicly to YouTube…"
          : "Rendering the strongest moment with speech-synced captions…",
      );
      await new Promise((resolve) => window.setTimeout(resolve, 2_000));
      const payload = await responseJson(
        await fetch(`/api/jobs/${job.id}/render`),
      );
      current = payload.render as RenderState | null;
      setSelectedJob({ ...job, render: current });
    }
  };

  const createAnalysisJob = async (sourceId: string, useProvidedTranscript = true) => {
    setStage("analyzing");
    setMessage(`${providerName(provider.provider)} is selecting complete moments…`);
    const payload = await responseJson(
      await fetch("/api/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sourceId,
          transcript: useProvidedTranscript ? transcript.trim() || undefined : undefined,
          transcriptSource: "provided_transcript",
        }),
      }),
    );
    const completed = payload.job as Job;
    setSelectedJob(completed);
    await refreshJobs(completed.id);
    if (completed.render) {
      await pollRender(completed);
    } else {
      setStage("complete");
      setMessage(`${completed.result?.moments.length ?? 0} clip moments ready.`);
    }
  };

  const waitForAutomaticAnalysis = async (sourceId: string) => {
    setStage("analyzing");
    setMessage("Download saved. Waiting for AI analysis to finish...");
    for (;;) {
      const payload = await responseJson(await fetch("/api/jobs"));
      const nextJobs = (payload.jobs ?? []) as Job[];
      setJobs(nextJobs);
      const job = nextJobs.find((item) => item.sourceId === sourceId);
      if (!job) {
        await new Promise((resolve) => window.setTimeout(resolve, 2_000));
        continue;
      }
      setSelectedJob(job);
      if (job.status === "failed") throw new Error(job.error ?? "AI analysis failed.");
      if (job.status !== "completed") {
        await new Promise((resolve) => window.setTimeout(resolve, 2_000));
        continue;
      }
      if (job.render) await pollRender(job);
      else {
        setStage("complete");
        setMessage(`${job.result?.moments.length ?? 0} clip moments ready.`);
      }
      return;
    }
  };

  const retryRender = async () => {
    if (!selectedJob) return;
    try {
      const payload = await responseJson(
        await fetch(`/api/jobs/${selectedJob.id}/render`, { method: "POST" }),
      );
      const next = { ...selectedJob, render: payload.render as RenderState };
      setSelectedJob(next);
      await pollRender(next);
    } catch (reason) {
      setStage("error");
      setMessage(reason instanceof Error ? reason.message : "Render retry failed.");
    }
  };

  const pollDownload = async (downloadId: string) => {
    for (;;) {
      await new Promise((resolve) => window.setTimeout(resolve, 1_500));
      const payload = await responseJson(await fetch(`/api/downloads/${downloadId}`));
      setProgress(payload.download.progressPercent ?? 0);
      setDownloads((current) => [
        payload.download,
        ...current.filter((item) => item.id !== payload.download.id),
      ]);
      const downloadProgress = payload.download.progressPercent ?? 0;
      setMessage(
        payload.download.status === "uploading"
          ? "Saving source and captions..."
          : downloadProgress > 0
            ? `Downloading selected section... ${downloadProgress}%`
            : "Preparing the selected 30-minute section...",
      );
      if (payload.download.status === "completed") {
        await waitForAutomaticAnalysis(payload.download.sourceId);
        return;
      }
      if (payload.download.status === "failed") {
        throw new Error(payload.download.error ?? "The source download failed.");
      }
    }
  };

  const buildClips = async (event: FormEvent) => {
    event.preventDefault();
    setStage("idle");
    setMessage("");
    setSelectedJob(null);
    try {
      if (sourceMode === "youtube") {
        if (!/^https?:\/\//i.test(youtubeUrl.trim())) {
          throw new Error("Paste a valid YouTube video URL.");
        }
        setStage("downloading");
        setProgress(0);
        setMessage("Starting the private downloader…");
        const payload = await responseJson(
          await fetch("/api/downloads", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ youtubeUrl: youtubeUrl.trim(), title: "YouTube source" }),
          }),
        );
        if (payload.retryAnalysis) {
          await createAnalysisJob(payload.download.sourceId, false);
        } else {
          await pollDownload(payload.download.id);
        }
      } else {
        if (!file) throw new Error("Choose a video or audio file.");
        if (provider.provider === "codex" && transcript.trim().length < 80) {
          throw new Error("Codex CLI needs at least 80 characters of transcript or captions.");
        }
        setStage("downloading");
        setMessage("Uploading source…");
        const form = new FormData();
        form.set("file", file);
        form.set("title", file.name);
        const payload = await responseJson(
          await fetch("/api/sources/upload", { method: "POST", body: form }),
        );
        await createAnalysisJob(payload.source.id);
      }
    } catch (reason) {
      setStage("error");
      setMessage(reason instanceof Error ? reason.message : "Clip job failed.");
    }
  };

  const retryDownload = async (download: Download) => {
    setToast("Retrying failed source...");
    try {
      const payload = await responseJson(
        await fetch("/api/downloads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            youtubeUrl: download.sourceUrl,
            title: "Retried YouTube source",
          }),
        }),
      );
      if (payload.retryAnalysis) {
        await createAnalysisJob(payload.download.sourceId, false);
      } else {
        setDownloads((current) => [
          payload.download,
          ...current.filter((item) => item.id !== payload.download.id),
        ]);
        setToast("Retry started. Progress is visible in Jobs.");
      }
    } catch (reason) {
      setToast(reason instanceof Error ? reason.message : "Retry failed.");
    }
    window.setTimeout(() => setToast(""), 4_000);
  };

  const updateProvider = async (update: { provider?: AiProvider; mode?: AiMode }) => {
    try {
      const payload = await responseJson(
        await fetch("/api/settings/provider", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(update),
        }),
      );
      setProvider(payload);
      setToast(payload.message);
    } catch (reason) {
      setToast(reason instanceof Error ? reason.message : "Setting update failed.");
    }
    window.setTimeout(() => setToast(""), 4_000);
  };

  const startCodexAccountSwitch = async () => {
    setCodexAuthBusy(true);
    try {
      const payload = await responseJson(
        await fetch("/api/codex/auth", { method: "POST" }),
      );
      setCodexAuth(payload);
    } catch (reason) {
      setToast(reason instanceof Error ? reason.message : "Could not start Codex sign-in.");
      window.setTimeout(() => setToast(""), 4_000);
    } finally {
      setCodexAuthBusy(false);
    }
  };

  const addWatchChannel = async (event: FormEvent) => {
    event.preventDefault();
    setWatchlistBusy(true);
    try {
      const payload = await responseJson(
        await fetch("/api/watchlist", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ channel: channelInput.trim() }),
        }),
      );
      setWatchlist((current) => [payload.channel, ...current]);
      setChannelInput("");
      setToast(`${payload.channel.title} is now monitored for future uploads.`);
    } catch (reason) {
      setToast(reason instanceof Error ? reason.message : "Could not add channel.");
    } finally {
      setWatchlistBusy(false);
      window.setTimeout(() => setToast(""), 4_000);
    }
  };

  const setWatchChannelEnabled = async (channel: WatchChannel, enabled: boolean) => {
    setWatchlistBusy(true);
    try {
      const payload = await responseJson(
        await fetch("/api/watchlist", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: channel.id, enabled }),
        }),
      );
      setWatchlist((current) => current.map((item) => item.id === channel.id ? payload.channel : item));
    } catch (reason) {
      setToast(reason instanceof Error ? reason.message : "Could not update channel.");
      window.setTimeout(() => setToast(""), 4_000);
    } finally {
      setWatchlistBusy(false);
    }
  };

  const removeWatchChannel = async (channel: WatchChannel) => {
    setWatchlistBusy(true);
    try {
      await responseJson(await fetch(`/api/watchlist?id=${encodeURIComponent(channel.id)}`, { method: "DELETE" }));
      setWatchlist((current) => current.filter((item) => item.id !== channel.id));
    } catch (reason) {
      setToast(reason instanceof Error ? reason.message : "Could not remove channel.");
      window.setTimeout(() => setToast(""), 4_000);
    } finally {
      setWatchlistBusy(false);
    }
  };

  if (auth === "checking") {
    return <main className="loading-screen"><span className="brand-icon">CP</span><p>Opening ClipPilot…</p></main>;
  }
  if (auth === "signed-out") return <LoginPanel onSignedIn={finishSignIn} />;

  const providerReady = provider.available[provider.provider];
  const busy = ["downloading", "analyzing", "rendering", "uploading"].includes(stage);
  const activeDownload = downloads.find((item) =>
    ["queued", "downloading", "uploading"].includes(item.status),
  );
  const visibleDownloads = downloads
    .filter((item) => item.status !== "completed")
    .slice(0, 10);

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand-lockup"><span className="brand-icon">CP</span>ClipPilot</div>
        <nav aria-label="Primary navigation">
          {(["build", "jobs", "settings"] as View[]).map((item) => (
            <button key={item} className={view === item ? "active" : ""} onClick={() => setView(item)}>
              <span>{item === "build" ? "+" : item === "jobs" ? "▦" : "◌"}</span>
              {item === "build" ? "Build clips" : item === "jobs" ? "Jobs" : "Settings"}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="mini-status">
            <i className={providerReady ? "online" : ""} />
            <div><strong>{providerName(provider.provider)}</strong><small>{providerReady ? "Ready" : "Needs attention"}</small></div>
          </div>
          <button className="signout-button" onClick={signOut}>Sign out</button>
        </div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div><span className="overline">Personal workspace</span><strong>ClipPilot Studio</strong></div>
          <div className="topbar-status"><span className={providerReady ? "ready-dot" : ""} />{providerName(provider.provider)} · {provider.mode}</div>
        </header>

        {view === "build" && (
          <div className="page build-page">
            <div className="page-heading">
              <div><span className="overline">New clip job</span><h1>Turn one source into the moments worth keeping.</h1></div>
              <p>Add one source. ClipPilot downloads it, finds the strongest complete moment, renders a vertical Short, publishes it publicly, and removes the rendered VPS copy.</p>
            </div>

            <div className="build-grid">
              <form className="surface source-card" onSubmit={buildClips}>
                <div className="card-heading"><div><span className="step-number">01</span><h2>Add source</h2></div><span className="quiet-chip">Private</span></div>
                <div className="tabs" role="tablist">
                  <button type="button" role="tab" aria-selected={sourceMode === "youtube"} className={sourceMode === "youtube" ? "active" : ""} onClick={() => setSourceMode("youtube")}>YouTube link</button>
                  <button type="button" role="tab" aria-selected={sourceMode === "upload"} className={sourceMode === "upload" ? "active" : ""} onClick={() => setSourceMode("upload")}>Upload file</button>
                </div>
                {sourceMode === "youtube" ? (
                  <label>Video URL<input type="url" value={youtubeUrl} onChange={(event) => setYoutubeUrl(event.target.value)} placeholder="https://youtu.be/…" /></label>
                ) : (
                  <label className="file-field">Video or audio<input type="file" accept="video/mp4,video/quicktime,video/webm,audio/mpeg,audio/wav" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /><span>{file?.name ?? "Choose MP4, MOV, WebM, MP3, or WAV"}</span></label>
                )}
                <label>
                  Transcript or captions <small>{sourceMode === "youtube" ? "Optional if captions can be downloaded" : provider.provider === "gemini" ? "Optional with Gemini" : "Required for this provider"}</small>
                  <textarea rows={7} value={transcript} onChange={(event) => setTranscript(event.target.value)} placeholder="Paste transcript text here when needed…" />
                </label>
                <button className="primary-button" disabled={busy || !capabilities.automaticRenderUpload || (sourceMode === "youtube" ? !capabilities.ytDlpDownload : !capabilities.mediaUploads)}>
                  {busy ? "Working…" : "Build & publish"}<span>→</span>
                </button>
                {!capabilities.automaticRenderUpload && <p className="form-error">Automatic renderer/upload worker is offline.</p>}
                {stage === "idle" && activeDownload && (
                  <div className="job-progress downloading" role="status">
                    <div><span>●</span><p>{activeDownload.progressPercent > 0 ? `Downloading selected section... ${activeDownload.progressPercent}%` : "Preparing the selected 30-minute section..."}</p></div>
                    <div className={`progress-track ${activeDownload.progressPercent > 0 ? "" : "indeterminate"}`}><i style={{ width: `${Math.max(4, activeDownload.progressPercent)}%` }} /></div>
                    <small>Tracked on the server. You can refresh or close this page.</small>
                  </div>
                )}
                {stage !== "idle" && (
                  <div className={`job-progress ${stage}`} role="status">
                    <div><span>{stage === "complete" ? "✓" : stage === "error" ? "!" : "●"}</span><p>{message}</p></div>
                    {stage === "downloading" && <div className={`progress-track ${progress === 0 ? "indeterminate" : ""}`}><i style={{ width: `${Math.max(4, progress)}%` }} /></div>}
                  </div>
                )}
              </form>

              <section className="surface result-card">
                <div className="card-heading"><div><span className="step-number">02</span><h2>Clip moments</h2></div>{selectedJob && <span className="quiet-chip">{selectedJob.result?.moments.length ?? 0} ready</span>}</div>
                {!selectedJob?.result ? (
                  selectedJob?.status === "failed" ? (
                    <div className="empty-state failed-state"><span>!</span><h3>AI analysis failed</h3><p>{selectedJob.error ?? "This source can be analyzed again."}</p><button className="secondary-button" disabled={busy} onClick={() => createAnalysisJob(selectedJob.sourceId, false)}>Retry AI analysis</button></div>
                  ) : (
                    <div className="empty-state"><span>✦</span><h3>Your strongest moments appear here</h3><p>Each result includes timestamps, a hook, post caption, hashtags, and subtitle files.</p></div>
                  )
                ) : (
                  <div className="result-content">
                    <p className="plan-summary">{selectedJob.result.summary}</p>
                    {selectedJob.usage && (
                      <div className="usage-strip" aria-label="AI usage for this video">
                        <div><strong>{formatTokens(selectedJob.usage.totalTokens)}</strong><span>total tokens</span></div>
                        <div><strong>{formatTokens(selectedJob.usage.inputTokens)}</strong><span>input</span></div>
                        <div><strong>{formatTokens(selectedJob.usage.outputTokens)}</strong><span>output</span></div>
                        {selectedJob.usage.cachedInputTokens > 0 && <div><strong>{formatTokens(selectedJob.usage.cachedInputTokens)}</strong><span>cached</span></div>}
                      </div>
                    )}
                    <div className="moment-list">
                      {selectedJob.result.moments.map((moment, index) => (
                        <article className="moment" key={`${moment.startSeconds}-${index}`}>
                          <div className="moment-index">{String(index + 1).padStart(2, "0")}</div>
                          <div className="moment-main"><h3>{moment.title}</h3><p>{moment.hook}</p><div className="moment-meta"><span>{formatTime(moment.startSeconds)}–{formatTime(moment.endSeconds)}</span><span>{Math.round(moment.confidence * 100)}% confidence</span></div></div>
                          <div className="moment-actions"><a href={`/api/jobs/${selectedJob.id}/artifacts?format=srt&moment=${index}`}>SRT</a><a href={`/api/jobs/${selectedJob.id}/artifacts?format=vtt&moment=${index}`}>VTT</a></div>
                        </article>
                      ))}
                    </div>
                    <a className="secondary-button" href={`/api/jobs/${selectedJob.id}/artifacts?format=plan`}>Download full clip plan</a>
                    {selectedJob.render?.status === "completed" && (
                      <div className="publish-result">
                        <span className="overline">Published on YouTube</span>
                        {selectedJob.render.result?.uploads.map((upload, index) =>
                          upload.videoUrl ? (
                            <a key={`${upload.videoUrl}-${index}`} href={upload.videoUrl} target="_blank" rel="noreferrer">
                              Open public Short {index + 1} ↗
                            </a>
                          ) : (
                            <strong key={index}>Public Short {index + 1} uploaded</strong>
                          ),
                        )}
                        <small>Rendered MP4 removed from the VPS after YouTube confirmed the upload.</small>
                      </div>
                    )}
                    {selectedJob.render?.status === "failed" && (
                      <div className="publish-result failed">
                        <span className="overline">Publish failed</span>
                        <p>{selectedJob.render.error}</p>
                        <button className="secondary-button" disabled={busy} onClick={retryRender}>Retry render & upload</button>
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}

        {view === "jobs" && (
          <div className="page">
            <div className="page-heading"><div><span className="overline">Activity</span><h1>Everything happening now.</h1></div><p>Downloads stay visible after refresh. Failed sources can be retried here.</p></div>
            {visibleDownloads.length > 0 && (
              <section className="surface download-activity">
                <div className="activity-heading"><span className="overline">Source downloads</span><b>{visibleDownloads.length} active or failed</b></div>
                {visibleDownloads.map((download) => (
                  <div className={`download-row ${download.status}`} key={download.id}>
                    <span className={`job-state ${download.status}`} />
                    <div className="download-main"><strong>{download.sourceUrl}</strong><small>{download.error ?? (download.progressPercent > 0 ? `Selected section downloading · ${download.progressPercent}%` : "Preparing source metadata and section...")}</small><div className={`progress-track ${download.status !== "failed" && download.progressPercent === 0 ? "indeterminate" : ""}`}><i style={{ width: `${download.status === "failed" ? 100 : Math.max(4, download.progressPercent)}%` }} /></div></div>
                    <span className="download-status">{download.status}</span>
                    {download.status === "failed" && <button className="secondary-button" onClick={() => retryDownload(download)}>Retry</button>}
                  </div>
                ))}
              </section>
            )}
            <section className="surface jobs-card">
              {jobs.length === 0 ? <div className="empty-state compact"><h3>No jobs yet</h3><p>Your first completed analysis will show up here.</p></div> : jobs.map((job) => (
                <div className="job-row" key={job.id}>
                  <span className={`job-state ${job.render?.status ?? job.status}`} />
                  <div className="job-info">
                    <button className="job-title" onClick={() => { setSelectedJob(job); setView("build"); }}>{job.result?.moments[0]?.title ?? `Clip job ${job.id.slice(0, 8)}`}</button>
                    <small>{new Date(job.createdAt).toLocaleString()}</small>
                    {job.sourceUrl ? <a className="job-source-link" href={job.sourceUrl} target="_blank" rel="noreferrer" title={job.sourceUrl}>Source video · {job.sourceUrl}</a> : <small className="job-source-empty">Uploaded source</small>}
                  </div>
                  <span className="job-provider">{job.provider ? providerName(job.provider) : "Pending"}</span>
                  <span className="job-result">{job.render?.status === "completed" ? `${job.render.result?.count ?? 0} public` : job.render?.status ?? (job.usage ? `${formatTokens(job.usage.totalTokens)} tokens` : `${job.result?.moments.length ?? 0} moments`)}</span>
                  <button className="job-open" aria-label="Open job details" onClick={() => { setSelectedJob(job); setView("build"); }}>→</button>
                </div>
              ))}
            </section>
          </div>
        )}

        {view === "settings" && (
          <div className="page settings-page">
            <div className="page-heading"><div><span className="overline">AI settings</span><h1>Choose what analyzes new jobs.</h1></div><p>Your choice is saved for this workspace. Secrets never reach the browser.</p></div>
            <section className="surface settings-card">
              <div className="setting-block"><span className="overline">Provider</span><div className="provider-grid">
                {(["codex", "gemini", "openrouter"] as AiProvider[]).map((item) => (
                  <button key={item} className={provider.provider === item ? "active" : ""} onClick={() => updateProvider({ provider: item })}>
                    <span className={`provider-badge ${item}`}>{item === "codex" ? "CX" : item === "gemini" ? "G" : "OR"}</span>
                    <div><strong>{providerName(item)}</strong><small>{provider.available[item] ? item === "codex" ? "Ready with ChatGPT subscription" : "API key configured" : item === "codex" ? "Start the local CLI service" : "API key not configured"}</small></div>
                    <i>{provider.provider === item ? "✓" : ""}</i>
                  </button>
                ))}
              </div></div>
              <div className="setting-block mode-setting"><div><span className="overline">Model mode</span><h2>{provider.mode === "lite" ? "Lite" : "Quality"}</h2><p>{provider.model}</p></div><div className="mode-toggle"><button className={provider.mode === "lite" ? "active" : ""} onClick={() => updateProvider({ mode: "lite" })}>Lite</button><button className={provider.mode === "quality" ? "active" : ""} onClick={() => updateProvider({ mode: "quality" })}>Quality</button></div></div>
              <div className="setting-block codex-account">
                <div>
                  <span className="overline">Codex account</span>
                  <h2>{codexAuth?.authenticated ? "Signed in with ChatGPT" : "Not signed in"}</h2>
                  <p>{codexAuth?.deviceLogin.message ?? "The VPS Codex session is managed through official device sign-in."}</p>
                </div>
                <button className="secondary-button" disabled={codexAuthBusy || !capabilities.codexCliAnalysis} onClick={startCodexAccountSwitch}>
                  {codexAuthBusy ? "Starting…" : "Change Codex account"}
                </button>
                {(codexAuth?.deviceLogin.verificationUrl || codexAuth?.deviceLogin.userCode) && (
                  <div className="device-login" role="status">
                    <span>One-time sign-in</span>
                    {codexAuth.deviceLogin.userCode && <strong>{codexAuth.deviceLogin.userCode}</strong>}
                    {codexAuth.deviceLogin.verificationUrl && <a className="secondary-button" href={codexAuth.deviceLogin.verificationUrl} target="_blank" rel="noreferrer">Open verification page</a>}
                    <small>No password or session token is sent through ClipPilot.</small>
                  </div>
                )}
              </div>
              <div className="setting-block watchlist-setting">
                <div>
                  <span className="overline">Channel AutoPilot</span>
                  <h2>Clip new uploads automatically</h2>
                  <p>Every added channel starts enabled. Long regular uploads use one stable random 30-minute interior section. Livestreams use exactly 1:00–1:30, publish one strongest clip, then stop tracking that stream.</p>
                </div>
                <form className="watchlist-form" onSubmit={addWatchChannel}>
                  <label htmlFor="channel-input">Channel</label>
                  <div>
                    <input id="channel-input" value={channelInput} onChange={(event) => setChannelInput(event.target.value)} placeholder="UC channel ID or @handle" required />
                    <button className="secondary-button" disabled={watchlistBusy || !channelInput.trim()}>Add channel</button>
                  </div>
                  <small>UC channel IDs work without an API key. Live range capture requires YouTube DVR/live-from-start availability.</small>
                </form>
                <div className="watchlist-list">
                  {watchlist.length === 0 ? (
                    <p className="watchlist-empty">No channels added yet.</p>
                  ) : watchlist.map((channel) => (
                    <div className="watchlist-row" key={channel.id}>
                      <div><strong>{channel.title}</strong><small>{channel.channelId}{channel.error ? ` · ${channel.error}` : channel.lastCheckedAt ? ` · Checked ${new Date(channel.lastCheckedAt).toLocaleString()}` : " · Waiting for first check"}</small></div>
                      <button className={`channel-toggle ${channel.enabled ? "enabled" : ""}`} type="button" disabled={watchlistBusy} aria-pressed={channel.enabled} onClick={() => setWatchChannelEnabled(channel, !channel.enabled)}>{channel.enabled ? "On" : "Off"}</button>
                      <button className="channel-remove" type="button" disabled={watchlistBusy} onClick={() => removeWatchChannel(channel)}>Remove</button>
                    </div>
                  ))}
                </div>
              </div>
              <div className="setting-block service-list"><span className="overline">Services</span><div><span><i className={capabilities.watchlistAutopilot ? "online" : ""} />Channel monitor</span><b>{capabilities.watchlistAutopilot ? "Automatic" : "Offline"}</b></div><div><span><i className={capabilities.ytDlpDownload ? "online" : ""} />Downloader</span><b>{capabilities.ytDlpDownload ? "Configured" : "Offline"}</b></div><div><span><i className={capabilities.automaticRenderUpload ? "online" : ""} />Renderer & public upload</span><b>{capabilities.automaticRenderUpload ? "Automatic" : "Offline"}</b></div><div><span><i className={capabilities.mediaUploads ? "online" : ""} />Private media storage</span><b>{capabilities.mediaUploads ? "Ready" : "Offline"}</b></div><div><span><i className={provider.available.codex ? "online" : ""} />Codex CLI</span><b>{provider.available.codex ? "Signed in" : "Offline"}</b></div></div>
            </section>
          </div>
        )}
      </section>
      {toast && <div className="toast" role="status">{toast}</div>}
    </main>
  );
}
