// Verified against Kling's public API documentation on 2026-11-25.
export const klingModels = [
  { id: 'kling-3.0', name: 'Kling 3.0', maxDuration: 15, resolution: '1080p', textRoute: 'text-to-video', resolutions: ['720p', '1080p', '4k'] },
  { id: 'kling-3.0-turbo', name: 'Kling 3.0 Turbo', maxDuration: 15, resolution: '1080p', textRoute: 'text-to-video', resolutions: ['720p', '1080p'] },
  { id: 'kling-4.0', name: 'Kling 4.0', maxDuration: 30, resolution: '1080p', textRoute: 'omni-video', resolutions: ['720p', '1080p', '4k'] },
  { id: 'kling-4.0-flash', name: 'Kling 4.0 Flash', maxDuration: 20, resolution: '720p', textRoute: 'omni-video', resolutions: ['720p'] },
];
