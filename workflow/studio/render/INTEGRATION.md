# Local render integration

Import `createRenderManager` from `./lib/render.mjs` and create it once per server with `{workspace}`.

All three functions are asynchronous:

- `prepare(project, options)` validates the timeline and selected files without rendering, returning the plan directly.
- `start(project, options)` snapshots the input, queues the render and returns the initial job directly. Wrap the call in the server project lock so deletion cannot race the initial copies.
- `get(projectId)` returns the latest job directly, or `null`. Restarted interrupted jobs become failed.

Suggested HTTP routes:

- `POST /api/projects/:id/render/prepare`, body options, response `{plan}`.
- `POST /api/projects/:id/render`, body options, response `{job}` with HTTP 202.
- `GET /api/projects/:id/render`, response `{job}`.
- `GET /renders/:projectId/:renderId/:filename` serves only `video.mp4`, `remotion-source.zip`, or `render-manifest.json` from `projects/:projectId/out/:renderId`. Use normal ranged media serving for MP4 and attachment serving for ZIP. Render ID format is `render-<timestamp>-<8 hex characters>`.

Options: `{subtitles: true, bgmVolume: 0.22, sfxVolume: 0.8, fit: "contain"}`. Volumes are numbers in [0,1], fit can be `contain` or `cover`.

Plan fields: projectId, sourceRevision, title, width, height, fps (30), durationInFrames, durationSeconds, options, shots, backgroundAudio, warnings, captionTiming, audioPolicy, videoPolicy.

Each shot has id, scene, from (frames), durationInFrames, durationSeconds, visual, audio or null, captions. Visual/audio contain id, name, kind, path. Latest video per shot is preferred over latest image. Latest public audio loops as BGM; latest shot audio plays once from the shot start, bounded to its end. Original video sound is muted. Captions use planned timings, not speech recognition. Short video holds the final frame. Composition uses hard cuts.

Job fields: id, projectId, sourceRevision, status (`queued`, `rendering`, `done`, `failed`), phase (`queued`, `preparing`, `bundling`, `rendering`, `packaging`, `done`, `failed`), progress (0 to 1), createdAt, updatedAt, width, height, fps, durationInFrames, durationSeconds, options, warnings, files. Failed jobs include sanitized error. Done jobs include videoUrl, sourceUrl, manifestUrl, and files [{name,url}]. URLs use the /renders route above.

One global render runs at a time; up to eight jobs can be queued. Duplicate renders for a project return 409. Invalid media/options return 400. Maximum output is ten minutes. Resolution is 720 pixels on the short edge. Paths and junctions are checked; snapshots preserve media independently of later project edits. The source ZIP contains React source, a manifest and media snapshots without credentials.

Local browser: installed Chrome/Edge, optionally overridden by WORKFLOW_BROWSER_EXECUTABLE. The repository's existing Remotion dependencies are reused. No API or browser downloads occur. REMOTION_LICENSE_KEY is used only if supplied locally.

Verification completed: seven Node tests and an actual offline one-second MP4 render at 720x1280, 30 fps. Probe duration was 1.003 seconds with AAC audio; image pixels ranged 49-253 and decoded audio RMS was 232.54. Extracted video and image frames both showed readable Chinese subtitles. Test artifacts live below tmp/render-smoke-1795360723444.
