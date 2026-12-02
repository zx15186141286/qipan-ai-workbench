# Kling API integration

The workbench uses the current official API with a single API Key, independently
of the legacy `kling-local` AK/SK connector. Secrets are saved through the existing
API configuration form to `workflow/.env.local`; they are not included in job
snapshots or exported projects.

## Setup

1. Open API configuration and select the video tab.
2. Select the Kling official API profile, enter a fresh API Key, and save.
3. Check the connection. This queries the task list without generating media.
4. In video generation, select the Kling service and a model.

Supported models: `kling-3.0`, `kling-3.0-turbo`, `kling-4.0`, and
`kling-4.0-flash`. The bundled menu reflects verified official documentation, not
an account-specific list of purchased permissions. There is no automatic model
discovery. Model permissions and billing are determined by Kling.

Text generation uses `/text-to-video/{model}` for 3.0 models and
`/omni-video/{model}` for 4.0 models. A supplied first frame uses
`/image-to-video/{model}` with PNG/JPEG Base64 input. Source-video editing and
multiple reference frames are not exposed by this adapter. Resolution defaults
to 1080p, except 4.0 Flash which supports 720p. Duration comes from the selected
shot or project and is validated before submission.

Each job records the selected model and an external task ID. Repeated requests
with the same operation ID reuse the saved job. Network failures remain uncertain
and are not automatically retried. Polling uses `/tasks?task_ids=...` and matches
the returned task ID before importing its video output.

## Sources

Verified 2026-11-25:

- https://klingai.com/document-api/api/get-started/authentication
- https://klingai.com/document-api/api/video/3-0-omni/text-to-video
- https://klingai.com/document-api/api/video/3-0-turbo/text-to-video
- https://klingai.com/document-api/api/video/4-0/video-omni
- https://klingai.com/document-api/api/video/4-0-flash/video-omni

China: `https://api-beijing.klingai.com`; Singapore:
`https://api-singapore.klingai.com`. Both use `Authorization: Bearer <API Key>`.

## Verification

`node --test workflow/studio/test/*.test.mjs` runs local unit/integration tests.
`test/kling-browser.mjs` runs isolated browser checks using `PLAYWRIGHT_MODULE`.
Neither submits paid generation requests.
